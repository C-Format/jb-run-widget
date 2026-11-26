// Runs inside an isolated VS Code started by test/vscode.run.mjs (--extensionTestsPath).
// Drives the real extension through its commands and writes the results to JBRW_ITEST_OUT.
const vscode = require('vscode');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Top-level debug sessions as they start and end (child sessions belong to their parent), with the times. */
const started = [];
const ended = new Set();
const startedAt = new Map();
const endedAt = new Map();

/** Waits until `test()` holds, polling; returns its last value. */
async function until(test, ms = 20000) {
  const end = Date.now() + ms;
  let v = await test();
  while (!v && Date.now() < end) {
    await sleep(200);
    v = await test();
  }
  return v;
}

const sessionOf = (name, after = 0) => started.slice(after).find((s) => s.configuration.name === name);
const running = () => started.filter((s) => !ended.has(s.id));

exports.run = async () => {
  const ws = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const checks = [];
  const check = (label, ok, detail) => checks.push({ label, ok: !!ok, detail });
  vscode.debug.onDidStartDebugSession((s) => {
    if (s.parentSession) return;
    started.push(s);
    startedAt.set(s.id, Date.now());
  });
  vscode.debug.onDidTerminateDebugSession((s) => {
    ended.add(s.id);
    endedAt.set(s.id, Date.now());
  });

  let inspected;
  try {
    await vscode.extensions.getExtension('DrFormat.jb-run-widget').activate();
    await sleep(1500);
    const commands = await vscode.commands.getCommands(true);
    check('the commands are registered', ['run', 'debug', 'stop', 'rerun', 'select', 'editConfigurations'].every((c) => commands.includes(`jbRunWidget.${c}`)));

    // JetBrains configurations (.idea/workspace.xml, see vscode.run.mjs) came over by themselves.
    const launchFile = path.join(ws, '.vscode', 'launch.json');
    const launch = () => JSON.parse(fs.readFileSync(launchFile, 'utf8'));
    const names = () => launch().configurations.map((c) => c.name);
    await until(() => names().includes('FastAPI Run (from JB)'), 15000);
    check('JetBrains configurations come into launch.json by themselves',
      ['FastAPI Run (from JB)', 'npm dev (from JB)'].every((n) => names().includes(n)), names());
    const fastapi = launch().configurations.find((c) => c.name === 'FastAPI Run (from JB)');
    check('…FastAPI with its app, folder and venv', fastapi?.module === 'uvicorn' && fastapi.args?.[0] === 'app.main:app'
      && fastapi.cwd === '${workspaceFolder}/backend' && fastapi.python === '${workspaceFolder}/backend/.venv/bin/python', fastapi);
    check('…without Docker, and without what launch.json has already (npm: quick)',
      !names().some((n) => /Docker|quick \(from JB\)/.test(n)), names());
    check('…in the folder it has in the IDE (presentation.group)', fastapi?.presentation?.group === 'Backends', fastapi?.presentation);
    const compound = (launch().compounds ?? []).find((c) => c.name === 'Compound All (from JB)');
    check('…the compound with the members that came over', JSON.stringify(compound?.configurations) === JSON.stringify(['FastAPI Run (from JB)', 'npm dev (from JB)']), launch().compounds);
    // Removed here, it stays removed; a new one made in the IDE comes over.
    const removed = launch();
    removed.configurations = removed.configurations.filter((c) => c.name !== 'npm dev (from JB)');
    fs.writeFileSync(launchFile, JSON.stringify(removed, null, 2));
    fs.writeFileSync(path.join(ws, '.idea', 'workspace.xml'), require('node:fs').readFileSync(path.join(ws, '.idea', 'workspace.xml'), 'utf8')
      .replace('</component>', '  <configuration name="Admin" type="Python.FastAPI"><option name="file" value="$PROJECT_DIR$/backend/app/admin.py" /></configuration>\n  </component>'));
    const admin = await until(() => names().includes('FastAPI Admin (from JB)'), 15000);
    check('a configuration added in the IDE later comes over too', admin, names());
    check('…and the removed one doesn\'t come back', !names().includes('npm dev (from JB)'), names());

    // Run: no debugger, and the session ends by itself with the program.
    let n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Node: quick');
    let s = await until(() => sessionOf('Node: quick', n));
    check('Run starts a Node.js configuration (by name)', s);
    check('…without the debugger (noDebug)', s?.configuration.noDebug === true, s?.configuration);
    check('…and its session ends with the program', await until(() => s && ended.has(s.id)));
    // Its output is in the Run window, once, and the tab says the program finished.
    const windows = () => vscode.commands.executeCommand('jbRunWidget._windows');
    const tabNamed = async (title, mode) => (await windows()).find((t) => t.title === title && t.mode === mode);
    const times = (text, what) => (text ?? '').split(what).length - 1;
    let tab = await until(async () => {
      const t = await tabNamed('Node: quick', 'run');
      return t && !t.running ? t : undefined;
    }, 10000);
    tab = await tab;
    check('Run window: a tab with the output of the program, once', tab && times(tab.text, 'quick done') === 1, tab);
    check('…and "Process finished" when it ends', /Process finished( with exit code 0)?\n$/.test(tab?.text ?? ''), tab?.text);
    // The first line is the command, as JetBrains IDEs start the console.
    const firstLine = (t) => (t?.text ?? '').split('\n')[0];
    check('…its first line is the command: node from PATH and the program',
      /^\S*node(\.exe)? /.test(firstLine(tab)) && firstLine(tab).endsWith(` ${path.join(ws, 'quick.js')}`), firstLine(tab));
    // The widget: the icon of the type in the status bar from the extension's font, in the list in color.
    const widget = await vscode.commands.executeCommand('jbRunWidget._widget');
    const item = (label) => widget.items.find((i) => i.label === label);
    check('Status bar: the configuration with the Node.js icon of the extension\'s font', widget.selector === '$(jbrw-node) Node: quick $(chevron-down)', widget.selector);
    check('…the list with the colored icons of the types, codicons for the rest',
      item('Node: quick')?.icon === 'resources/types/node.svg' && item('FastAPI Run (from JB)')?.icon === 'resources/types/fastapi.svg'
      && item('Attach')?.icon === 'resources/types/nodeattach.svg' && item('By port')?.icon === '$(layers)' && item('Edit Configurations…')?.icon === '$(gear)', widget.items);
    // Folders of the dialog: under their names, after the configurations outside folders.
    const labels = widget.items.map((i) => (i.separator ? `— ${i.label}` : i.label));
    const servers = labels.indexOf('— Servers');
    check('…the configurations of a folder under its name', servers > labels.indexOf('Node: quick')
      && labels.slice(servers + 1, servers + 3).join() === 'Order: server,Order: client' && labels.indexOf('— Backends') > servers, labels);
    check('…Current File after the configurations, then Edit Configurations…', labels.slice(-3).join() === 'Current File,— ,Edit Configurations…', labels.slice(-4));

    // npm in the integrated terminal: the session also ends when the script does.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'npm: quick');
    s = await until(() => sessionOf('npm: quick', n));
    check('Run starts an npm configuration', s, started.map((x) => x.configuration.name));
    check('…and its session ends with the script', await until(() => s && ended.has(s.id), 30000));
    tab = await tabNamed('npm: quick', 'run');
    check('Run window: the npm script\'s output, once, though launch.json says the terminal', tab && times(tab.text, 'quick done') === 1, tab);
    check('…its first line: npm run quick', /^\S*npm(\.cmd)? run quick$/.test(firstLine(tab)), firstLine(tab));

    // Debug, Rerun, Stop.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.debug', 'Node: long');
    s = await until(() => sessionOf('Node: long', n));
    check('Debug starts a configuration under the debugger', s && !s.configuration.noDebug, s?.configuration);
    await sleep(1500);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.rerun');
    const again = await until(() => sessionOf('Node: long', n));
    check('Rerun stops it and starts it again', again && ended.has(s?.id) && !again.configuration.noDebug);
    await sleep(1500);
    const debugTabs = (await windows()).filter((t) => t.mode === 'debug' && t.title.startsWith('Node: long'));
    check('Debug window: one tab, reused by Rerun, running, with the program\'s output',
      debugTabs.length === 1 && debugTabs[0].running && times(debugTabs[0].text, 'long started') === 1, debugTabs);
    check('…the command first there too', firstLine(debugTabs[0]).endsWith(` ${path.join(ws, 'long.js')}`), firstLine(debugTabs[0]));
    await vscode.commands.executeCommand('jbRunWidget.stop');
    check('Stop ends it', await until(() => again && ended.has(again.id)));
    tab = await until(async () => {
      const t = await tabNamed('Node: long', 'debug');
      return t && !t.running ? t : undefined;
    }, 10000);
    check('…and its tab says so', !!(await tab), await tabNamed('Node: long', 'debug'));

    // View Breakpoints and Mute Breakpoints of the Debug window: VS Code's commands; Mute shows as pressed
    // while VS Code's breakpoints are deactivated, as the debugger hears of it.
    check('View Breakpoints and Mute Breakpoints have their VS Code commands',
      ['workbench.debug.action.focusBreakpointsView', 'workbench.debug.viewlet.action.toggleBreakpointsActivatedAction'].every((c) => commands.includes(c)));
    const bp = new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(path.join(ws, 'order', 'client.js')), new vscode.Position(0, 0)));
    vscode.debug.addBreakpoints([bp]);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.debug', 'Node: long');
    s = await until(() => sessionOf('Node: long', n));
    await sleep(2000);
    const muted = () => vscode.commands.executeCommand('jbRunWidget._muted');
    const toggleBreakpoints = () => vscode.commands.executeCommand('workbench.debug.viewlet.action.toggleBreakpointsActivatedAction');
    const mutedBefore = await muted();
    await toggleBreakpoints();
    const mutedOn = await until(() => muted(), 5000);
    await toggleBreakpoints();
    const mutedOff = await until(async () => !(await muted()), 5000);
    check('Mute Breakpoints follows VS Code\'s Toggle Activate Breakpoints', mutedBefore === false && mutedOn === true && mutedOff === true, { mutedBefore, mutedOn, mutedOff });
    await vscode.commands.executeCommand('jbRunWidget.stop');
    await until(() => s && ended.has(s.id), 10000);
    vscode.debug.removeBreakpoints([bp]);

    // At a breakpoint the Debug window comes forward, on the tab that stopped (the Run window was put in front
    // after the start, which shows the Debug window too).
    const stopHere = new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(path.join(ws, 'later.js')), new vscode.Position(2, 0)));
    vscode.debug.addBreakpoints([stopHere]);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.debug', 'Node: later');
    s = await until(() => sessionOf('Node: later', n));
    await sleep(1000);
    await vscode.commands.executeCommand('jbRunWidget.runWindow.focus');
    await sleep(300);
    const shownBefore = await vscode.commands.executeCommand('jbRunWidget._windowsShown');
    const paused = await until(async () => (await windows()).find((t) => t.mode === 'debug' && t.title === 'Node: later' && t.paused && t.active), 15000);
    await sleep(300);
    const shownAfter = await vscode.commands.executeCommand('jbRunWidget._windowsShown');
    check('At a breakpoint the Debug window comes forward, on the tab that stopped', !shownBefore.debug && shownAfter.debug && !!paused, { shownBefore, shownAfter, paused: !!paused });
    await vscode.commands.executeCommand('jbRunWidget.stop');
    await until(() => s && ended.has(s.id), 10000);
    vscode.debug.removeBreakpoints([stopHere]);

    // Pin Tab: the next start of the configuration goes to a tab of its own, the pinned one keeps its output.
    const act = (title, message) => vscode.commands.executeCommand('jbRunWidget._windowAct', { mode: 'run', title, message });
    await act('Node: quick', { type: 'pin', pinned: true });
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Node: quick');
    s = await until(() => sessionOf('Node: quick', n));
    await until(() => s && ended.has(s.id));
    const quickTabs = await until(async () => {
      const list = (await windows()).filter((t) => t.mode === 'run' && t.title.startsWith('Node: quick'));
      return list.length === 2 && !list[1].running ? list : undefined;
    }, 10000);
    check('Pin Tab: the next start goes to a tab of its own', quickTabs && quickTabs[0].pinned && quickTabs[1].title === 'Node: quick (1)'
      && times(quickTabs[0].text, 'quick done') === 1, (await windows()).map((t) => [t.title, t.pinned]));
    // Close Other Tabs (from the new one): the pinned one stays.
    await act('Node: quick (1)', { type: 'closeOthers' });
    const runTabs = (await windows()).filter((t) => t.mode === 'run').map((t) => t.title);
    check('…Close Other Tabs leaves it', runTabs.join() === 'Node: quick,Node: quick (1)', runTabs);
    await act('Node: quick', { type: 'pin', pinned: false });

    // An attach configuration: Run debugs it.
    inspected = cp.spawn(process.execPath.includes('Code') ? 'node' : process.execPath, ['--inspect=9339', path.join(ws, 'long.js')], { stdio: 'ignore' });
    await sleep(1500);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Attach');
    s = await until(() => sessionOf('Attach', n));
    check('Run on Attach to Node.js attaches with the debugger', s && !s.configuration.noDebug, s?.configuration);
    await sleep(1000);
    await vscode.commands.executeCommand('jbRunWidget.stop');
    check('…and Stop detaches', await until(() => s && ended.has(s.id)));

    if (process.env.JBRW_ITEST_PYTHON) {
      n = started.length;
      await vscode.commands.executeCommand('jbRunWidget.run', 'Python: quick');
      s = await until(() => sessionOf('Python: quick', n), 30000);
      check('Run starts a Python configuration through debugpy', s && s.configuration.noDebug === true, s?.configuration);
      check('…and its session ends with the script', await until(() => s && ended.has(s.id), 30000));
      const py = await until(async () => {
        const t = await tabNamed('Python: quick', 'run');
        return t && !t.running ? t : undefined;
      }, 10000);
      const pyTab = await py;
      check('Run window: the Python script\'s output, and its exit code', pyTab && times(pyTab.text, 'python done') === 1 && /exit code 0/.test(pyTab.text), pyTab);
      const pyConfig = launch().configurations.find((c) => c.name === 'Python: quick');
      check('…its first line: the interpreter and the script', firstLine(pyTab) === `${pyConfig?.python} ${path.join(ws, 'quick.py')}`, firstLine(pyTab));
    }

    // ⌃⇧R on a file launch.json has no configuration for: a temporary one, run, its output in the Run window.
    const open = async (file, line) => {
      const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(ws, file)));
      editor.selection = new vscode.Selection(line, 0, line, 0);
      return editor;
    };
    await open('tools/hello.js', 0);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.runContext');
    s = await until(() => sessionOf('hello.js', n));
    check('⌃⇧R runs the file at hand as a temporary configuration', s && s.configuration.noDebug === true, started.slice(n).map((x) => x.configuration.name));
    check('…its session ends with the program', await until(() => s && ended.has(s.id)));
    const helloTab = await until(async () => {
      const t = await tabNamed('hello.js', 'run');
      return t && !t.running ? t : undefined;
    }, 10000);
    check('…with its output in the Run window', helloTab && times(helloTab.text, 'hello from a temporary configuration') === 1, helloTab);
    check('…and not in launch.json', !launch().configurations.some((c) => c.name === 'hello.js'));
    await vscode.commands.executeCommand('jbRunWidget.saveTemporary');
    check('Save Temporary Configuration puts it into launch.json',
      await until(() => launch().configurations.some((c) => c.name === 'hello.js' && c.program === '${workspaceFolder}/tools/hello.js')), names());

    // ⌃⇧R on a file launch.json has a configuration for: that configuration.
    await open('quick.js', 0);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.runContext');
    s = await until(() => started.slice(n)[0]);
    check('⌃⇧R uses the configuration of launch.json that runs the same file', s?.configuration.name === 'Node: quick', s?.configuration.name);
    await until(() => s && ended.has(s.id));

    // Current File, as in the list of JetBrains' widget: Run and Debug run the file of the editor.
    await vscode.commands.executeCommand('jbRunWidget._select', 'currentFile');
    await open('tools/entry.py', 1);
    await sleep(800);
    let w = await vscode.commands.executeCommand('jbRunWidget._widget');
    check('Current File in the status bar', w.selector === '$(file) Current File $(chevron-down)' && !w.run.off, w);
    check('…the list says what it runs', w.items.find((i) => i.label === 'Current File')?.description === 'current · entry', w.items.slice(-3));
    if (process.env.JBRW_ITEST_PYTHON) {
      n = started.length;
      await vscode.commands.executeCommand('jbRunWidget.debug');
      s = await until(() => sessionOf('entry', n), 30000);
      check('Debug with Current File debugs the file of the editor (the whole of it)', s && !s.configuration.noDebug, started.slice(n).map((x) => x.configuration.name));
      if (s) await until(() => ended.has(s.id), 30000);
    }
    await open('tools/hello.js', 0);
    await sleep(800);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run');
    s = await until(() => started.slice(n)[0]);
    check('Run with Current File runs the file of the editor (launch.json\'s configuration for it)', s?.configuration.name === 'hello.js' && s.configuration.noDebug === true, s?.configuration.name);
    await until(() => s && ended.has(s.id));
    w = await vscode.commands.executeCommand('jbRunWidget._widget');
    check('…Current File stays selected', w.selector === '$(file) Current File $(chevron-down)', w.selector);
    await open('notes.md', 0);
    await sleep(800);
    w = await vscode.commands.executeCommand('jbRunWidget._widget');
    check('…on a file with nothing to run, Run and Debug are off', w.run.off && w.debug.off, w);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run');
    await sleep(1000);
    check('…and start nothing', started.length === n, started.slice(n).map((x) => x.configuration.name));
    await vscode.commands.executeCommand('notifications.clearAll');

    // ⌘F2 with several running: a list of them, then Stop All; with one running it stops at once.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Node: long');
    await vscode.commands.executeCommand('jbRunWidget.run', 'Order: server');
    const one = await until(() => sessionOf('Node: long', n));
    const two = await until(() => sessionOf('Order: server', n));
    await sleep(1000);
    void vscode.commands.executeCommand('jbRunWidget.stopChoose');
    await sleep(1000);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    check('⌘F2 with two running: its list stops the one picked (the first: Node: long)', (await until(() => one && ended.has(one.id), 10000)) && two && !ended.has(two.id));
    void vscode.commands.executeCommand('jbRunWidget.stopChoose');
    check('…with one running, ⌘F2 stops it', await until(() => two && ended.has(two.id), 10000));
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Node: long');
    await vscode.commands.executeCommand('jbRunWidget.run', 'Order: server');
    const three = await until(() => sessionOf('Node: long', n));
    const four = await until(() => sessionOf('Order: server', n));
    await sleep(1000);
    void vscode.commands.executeCommand('jbRunWidget.stopChoose');
    await sleep(1000);
    void vscode.commands.executeCommand('jbRunWidget.stopChoose');
    check('…⌘F2 again while the list is open stops all', await until(() => three && four && ended.has(three.id) && ended.has(four.id), 10000));

    // "▷ Run | Debug" above `if __name__ == "__main__":`.
    // (The command needs the document loaded.)
    const entry = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(ws, 'tools/entry.py')));
    const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', entry.uri);
    const ours = (lenses ?? []).filter((l) => l.command?.command?.startsWith('jbRunWidget.'));
    check('"▷ Run \'entry\' | Debug" above if __name__ == "__main__"',
      ours.length === 2 && ours[0].range.start.line === 4 && /Run 'entry'/.test(ours[0].command.title), ours.map((l) => [l.range.start.line, l.command.title]));

    // A configuration whose file isn't there doesn't start (it says why instead).
    n = started.length;
    void vscode.commands.executeCommand('jbRunWidget.run', 'Broken');
    await sleep(2000);
    check('a configuration with a missing file doesn\'t start the debugger', started.length === n, started.slice(n).map((x) => x.configuration.name));
    await vscode.commands.executeCommand('notifications.clearAll');

    // Compounds whose configurations wait for each other (see vscode.run.mjs): the server opens port 9471
    // and prints "server ready" 1.5 s after it starts; the client starts after it.
    const namesAfter = (after) => started.slice(after).map((x) => x.configuration.name);
    const gap = (a, b) => (a && b ? startedAt.get(b.id) - startedAt.get(a.id) : undefined);
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'By port');
    let server = await until(() => sessionOf('Order: server', n));
    let client = await until(() => sessionOf('Order: client', n), 20000);
    check('Compound in turn: the next one starts when the port of the one before is open', gap(server, client) >= 1200, [gap(server, client), namesAfter(n)]);
    const clientTab = await until(async () => {
      const t = await tabNamed('Order: client', 'run');
      return t?.text.includes('client started') ? t : undefined;
    }, 10000);
    check('…its output in the Run window', !!(await clientTab), await windows());
    await vscode.commands.executeCommand('jbRunWidget.stop');
    check('…Stop on the compound stops them', await until(() => server && ended.has(server.id), 10000));

    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'By output');
    server = await until(() => sessionOf('Order: server', n));
    client = await until(() => sessionOf('Order: client', n), 20000);
    check('…when the output of the one before has the text', gap(server, client) >= 1200, [gap(server, client), namesAfter(n)]);
    await vscode.commands.executeCommand('jbRunWidget.stop');
    await until(() => server && ended.has(server.id), 10000);

    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'After exit');
    const first = await until(() => sessionOf('Node: quick', n));
    client = await until(() => sessionOf('Order: client', n), 20000);
    check('…when the one before has finished', first && client && endedAt.get(first.id) <= startedAt.get(client.id), [first && endedAt.get(first.id), client && startedAt.get(client.id)]);
    await until(() => client && ended.has(client.id));

    // The one before ended without opening its port: the rest isn't started.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Never ready');
    const quitter = await until(() => sessionOf('Node: quick', n));
    await until(() => quitter && ended.has(quitter.id));
    await sleep(2500);
    check('…and not when the one before ended without being ready', quitter && !sessionOf('Order: client', n), namesAfter(n));
    await vscode.commands.executeCommand('notifications.clearAll');

    // Stop while it waits: what started stops, the rest never starts.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Waiting');
    const waiting = await until(() => sessionOf('Node: long', n));
    await sleep(1500);
    await vscode.commands.executeCommand('jbRunWidget.stop');
    await until(() => waiting && ended.has(waiting.id), 10000);
    await sleep(1500);
    check('Stop while a compound waits: it stops, the rest never starts', waiting && ended.has(waiting.id) && !sessionOf('Order: client', n), namesAfter(n));

    // "Stop all of them when one is stopped", as VS Code does for the compounds it starts itself.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Stop all');
    server = await until(() => sessionOf('Order: server', n));
    const second = await until(() => sessionOf('Node: long', n), 20000);
    await sleep(1000);
    if (server && second) await vscode.debug.stopDebugging(server);
    check('…stopping one of them stops the others (stopAll)', second && (await until(() => ended.has(second.id), 10000)), namesAfter(n));

    // A compound with a configuration that can't run doesn't start (it says why).
    n = started.length;
    void vscode.commands.executeCommand('jbRunWidget.run', 'With broken');
    await sleep(2000);
    check('a compound with a configuration that can\'t run doesn\'t start', started.length === n, namesAfter(n));
    await vscode.commands.executeCommand('notifications.clearAll');

    // A name that isn't there starts nothing.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'No such configuration');
    await sleep(1500);
    check('Run with an unknown name starts nothing', started.length === n);
    check('nothing is left running', (await until(() => running().length === 0, 10000)), running().map((x) => x.configuration.name));

    // The order of launch.json (Sort Configurations, dragging in the dialog): only the entries move.
    const before = names();
    const moved = [...before.filter((x) => x !== 'Broken'), 'Broken'];
    await vscode.commands.executeCommand('jbRunWidget._reorder', ws, 'configurations', moved);
    check('A new order of the configurations goes into launch.json', names().join() === moved.join()
      && launch().configurations.find((c) => c.name === 'Order: server')?.presentation?.group === 'Servers', names());

    // The dialog: a modal editor.
    await vscode.commands.executeCommand('jbRunWidget.editConfigurations');
    await sleep(2500);
    const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs.filter((t) => t.label === 'Run/Debug Configurations').map(() => g.viewColumn));
    check('Edit Configurations… opens the dialog', tabs().length === 1, vscode.window.tabGroups.all.map((g) => g.tabs.map((t) => t.label)));
    await vscode.commands.executeCommand('workbench.action.closeModalEditor');
    await sleep(800);
    check('…as a modal window (closeModalEditor closes it)', tabs().length === 0, tabs());

    // Find Configurations in Project…: the dialog opens on what can be run.
    const found = await vscode.commands.executeCommand('jbRunWidget.findConfigurations');
    await sleep(2000);
    const candidates = (found ?? []).flatMap((f) => f.candidates);
    const named = (name) => candidates.find((c) => c.name === name);
    check('Find Configurations in Project… opens the dialog', tabs().length === 1, tabs());
    check('…and finds the front, the backend, the Rust core and the Go service',
      ['web: dev', 'backend', 'Run core', 'go build server'].every(named), candidates.map((c) => c.name));
    check('…not the build script, dependencies or files of the virtual environment',
      candidates.length === 4, candidates.map((c) => `${c.name} ${c.where}`));
    check('…the backend runs in its folder with its venv',
      named('backend')?.config.cwd === '${workspaceFolder}/backend' && named('backend')?.config.python === '${workspaceFolder}/backend/.venv/bin/python',
      named('backend')?.config);
    await vscode.commands.executeCommand('workbench.action.closeModalEditor');
    await sleep(800);
  } catch (e) {
    check('no exceptions', false, String(e?.stack ?? e));
  } finally {
    inspected?.kill();
  }
  fs.writeFileSync(process.env.JBRW_ITEST_OUT, JSON.stringify(checks, null, 2));
};
