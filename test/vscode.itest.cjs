// Runs inside an isolated VS Code started by test/vscode.run.mjs (--extensionTestsPath).
// Drives the real extension through its commands and writes the results to JBRW_ITEST_OUT.
const vscode = require('vscode');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Top-level debug sessions as they start and end (child sessions belong to their parent). */
const started = [];
const ended = new Set();

/** Waits until `test()` holds, polling; returns its last value. */
async function until(test, ms = 20000) {
  const end = Date.now() + ms;
  let v = test();
  while (!v && Date.now() < end) {
    await sleep(200);
    v = test();
  }
  return v;
}

const sessionOf = (name, after = 0) => started.slice(after).find((s) => s.configuration.name === name);
const running = () => started.filter((s) => !ended.has(s.id));

exports.run = async () => {
  const ws = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const checks = [];
  const check = (label, ok, detail) => checks.push({ label, ok: !!ok, detail });
  vscode.debug.onDidStartDebugSession((s) => { if (!s.parentSession) started.push(s); });
  vscode.debug.onDidTerminateDebugSession((s) => ended.add(s.id));

  let inspected;
  try {
    await vscode.extensions.getExtension('DrFormat.jb-run-widget').activate();
    await sleep(1500);
    const commands = await vscode.commands.getCommands(true);
    check('the commands are registered', ['run', 'debug', 'stop', 'rerun', 'select', 'editConfigurations'].every((c) => commands.includes(`jbRunWidget.${c}`)));

    // Run: no debugger, and the session ends by itself with the program.
    let n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'Node: quick');
    let s = await until(() => sessionOf('Node: quick', n));
    check('Run starts a Node.js configuration (by name)', s);
    check('…without the debugger (noDebug)', s?.configuration.noDebug === true, s?.configuration);
    check('…and its session ends with the program', await until(() => s && ended.has(s.id)));

    // npm in the integrated terminal: the session also ends when the script does.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'npm: quick');
    s = await until(() => sessionOf('npm: quick', n));
    check('Run starts an npm configuration', s, started.map((x) => x.configuration.name));
    check('…and its session ends with the script', await until(() => s && ended.has(s.id), 30000));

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
    await vscode.commands.executeCommand('jbRunWidget.stop');
    check('Stop ends it', await until(() => again && ended.has(again.id)));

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
    }

    // A name that isn't there starts nothing.
    n = started.length;
    await vscode.commands.executeCommand('jbRunWidget.run', 'No such configuration');
    await sleep(1500);
    check('Run with an unknown name starts nothing', started.length === n);
    check('nothing is left running', (await until(() => running().length === 0, 10000)), running().map((x) => x.configuration.name));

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
