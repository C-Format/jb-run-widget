// The Run and Debug windows, as in JetBrains IDEs: a tab per configuration started from the widget with
// its output, Rerun and Stop, and in the Debug window resume, pause and steps. The output comes from the
// debugger: for these starts the console is set to the debugger's own (captureOutput); launch.json
// stays as it is, and starts from elsewhere (F5) go where the configuration says.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { commandLine } from './shared/commandLine';
import { compoundMembers } from './shared/compound';
import type { Chunk, ConsoleMode, FromConsole, StepAction, TabInfo, ToConsole } from './shared/consoleProtocol';
import { type LaunchConfig, PYTHON_TYPES } from './shared/forms';
import { type Kind, kindOf } from './shared/types';
import { type ConfigStore, configKey, type RunConfig } from './store';

export const WINDOW_VIEWS: Record<ConsoleMode, string> = { run: 'jbRunWidget.runWindow', debug: 'jbRunWidget.debugWindow' };
/** Marks the configuration of a session whose output goes to a window. */
const MARK = '__jbRunWidget';
/** Output kept per tab; the oldest goes first, as in JetBrains' cyclic buffer. */
const MAX_CHARS = 2_000_000;
/** Whether breakpoints are muted, as far as the extension knows: VS Code keeps it per workspace and doesn't tell. */
const MUTED_KEY = 'jbRunWidget.breakpointsMuted';

interface Mark {
  mode: ConsoleMode;
  /** The tab to show it in (Rerun of that tab). */
  tab?: string;
}

interface Tab {
  id: string;
  mode: ConsoleMode;
  key: string;
  name: string;
  title: string;
  kind: Kind;
  type: string;
  folderPath: string;
  cwd?: string;
  session?: vscode.DebugSession;
  /** The session with the program's threads: js-debug runs the program in a child session. */
  threads?: vscode.DebugSession;
  threadId?: number;
  running: boolean;
  paused: boolean;
  /** Its output is kept: the next start of the configuration goes to another tab. */
  pinned: boolean;
  exitCode?: number;
  chunks: Chunk[];
  size: number;
}

interface Expected {
  folder: string;
  name: string;
  mode: ConsoleMode;
  tab?: string;
  until: number;
  /** Shown in a window; without it the output only comes through the debugger (a compound waits for text in it). */
  window: boolean;
}

export class Consoles implements vscode.Disposable {
  private tabs: Tab[] = [];
  private active: Partial<Record<ConsoleMode, string>> = {};
  private views: Partial<Record<ConsoleMode, vscode.WebviewView>> = {};
  private ready = new Set<ConsoleMode>();
  private expected: Expected[] = [];
  private outbox = new Map<string, Chunk[]>();
  private flushTimer?: NodeJS.Timeout;
  private seq = 0;
  private revealed = 0;
  private readonly disposables: vscode.Disposable[] = [];
  /** Starts a configuration again in a tab (Runner.start); set by extension.ts. */
  restart?: (c: RunConfig, mode: ConsoleMode, tab: string) => Promise<unknown>;
  /** Modify Run Configuration… of the ⋮ menu: the dialog on it; set by extension.ts. */
  edit?: (c: RunConfig) => Promise<unknown>;
  /** Save Configuration of the ⋮ menu: a temporary one into launch.json; set by extension.ts. */
  save?: (c: RunConfig) => Promise<unknown>;

  constructor(private readonly ctx: vscode.ExtensionContext, private readonly store: ConfigStore) {
    for (const mode of ['run', 'debug'] as const) {
      this.disposables.push(vscode.window.registerWebviewViewProvider(WINDOW_VIEWS[mode],
        { resolveWebviewView: (view) => this.resolve(mode, view) }, { webviewOptions: { retainContextWhenHidden: true } }));
    }
    this.disposables.push(
      vscode.debug.registerDebugConfigurationProvider('*', { resolveDebugConfiguration: (folder, config) => this.resolveConfiguration(folder, config) }),
      vscode.debug.registerDebugAdapterTrackerFactory('*', { createDebugAdapterTracker: (s) => this.tracker(s) }),
      vscode.debug.onDidTerminateDebugSession((s) => this.ended(s)),
      // A temporary configuration saved, one renamed or removed: what the ⋮ menu offers for the tabs.
      store.onDidChange(() => {
        this.sendTabs('run');
        this.sendTabs('debug');
      }),
    );
  }

  get enabled(): boolean {
    return vscode.workspace.getConfiguration('jbRunWidget').get<boolean>('outputWindows', true);
  }

  /**
   * The next start of this configuration (of the members of a compound) shows its output in a window.
   * `capture`: its output comes through the debugger even with the windows turned off.
   */
  expect(c: RunConfig, mode: ConsoleMode, tab?: string, capture = false): void {
    if (!this.enabled && !capture) return;
    const now = Date.now();
    this.expected = this.expected.filter((e) => e.until > now);
    const names = c.section === 'compounds' ? compoundMembers(c.config).map((m) => m.name) : [c.name];
    for (const name of names) {
      this.expected.push({ folder: c.folderPath, name, mode, tab: names.length === 1 ? tab : undefined, until: now + 30_000, window: this.enabled });
    }
  }

  /** That start didn't happen. */
  forget(c: RunConfig): void {
    const names = new Set(c.section === 'compounds' ? compoundMembers(c.config).map((m) => m.name) : [c.name]);
    this.expected = this.expected.filter((e) => !names.has(e.name));
  }

  /** For tests: what the windows show, and which tab each has in front. */
  snapshot(): { title: string; mode: ConsoleMode; running: boolean; paused: boolean; pinned: boolean; active: boolean; exitCode?: number; text: string }[] {
    return this.tabs.map((t) => ({
      title: t.title, mode: t.mode, running: t.running, paused: t.paused, pinned: t.pinned, active: this.active[t.mode] === t.id,
      exitCode: t.exitCode, text: t.chunks.map((c) => c.text).join(''),
    }));
  }

  /** For tests: what the buttons and menus of a window do, as if clicked there. */
  async act(mode: ConsoleMode, m: FromConsole): Promise<void> {
    await this.onMessage(mode, m);
  }

  /** For tests: the id of a tab by its title. */
  tabId(mode: ConsoleMode, title: string): string | undefined {
    return this.tabs.find((t) => t.mode === mode && t.title === title)?.id;
  }

  /** For tests: which windows are on screen. */
  shown(): Record<ConsoleMode, boolean> {
    return { run: !!this.views.run?.visible, debug: !!this.views.debug?.visible };
  }

  private resolveConfiguration(folder: vscode.WorkspaceFolder | undefined, config: vscode.DebugConfiguration): vscode.DebugConfiguration {
    const now = Date.now();
    const candidates = this.expected.filter((e) => e.name === config.name && e.until > now);
    const e = candidates.find((x) => x.folder === (folder?.uri.fsPath ?? '')) ?? candidates[0];
    if (!e) return config;
    this.expected.splice(this.expected.indexOf(e), 1);
    captureOutput(config, e.window);
    if (e.window) config[MARK] = { mode: e.mode, tab: e.tab } satisfies Mark;
    return config;
  }

  private tracker(session: vscode.DebugSession): vscode.DebugAdapterTracker | undefined {
    const root = rootOf(session);
    const mark = root.configuration[MARK] as Mark | undefined;
    if (!mark) return undefined;
    const tab = session === root ? this.attach(root, mark) : this.tabs.find((t) => t.session === root);
    if (!tab) return undefined;
    return { onDidSendMessage: (m) => this.message(tab, session, m), onWillReceiveMessage: (m) => this.request(m) };
  }

  /**
   * Whether breakpoints are muted, from the breakpoints VS Code sends to the debugger: none for a file that
   * has some means muted. Looked at a moment later, as the extension host hears of a breakpoint added or
   * removed after the debugger does.
   */
  private request(m: { type?: string; command?: string; arguments?: { source?: { path?: unknown }; breakpoints?: unknown } }): void {
    if (m?.type !== 'request' || m.command !== 'setBreakpoints') return;
    const file = m.arguments?.source?.path;
    if (typeof file !== 'string') return;
    const sent = Array.isArray(m.arguments?.breakpoints) ? m.arguments.breakpoints.length : 0;
    setTimeout(() => {
      const has = vscode.debug.breakpoints.some((b) => b.enabled && b instanceof vscode.SourceBreakpoint && samePath(b.location.uri.fsPath, file));
      if (has) this.setMuted(sent === 0);
    }, 500);
  }

  /** Breakpoints muted, as far as the extension can tell. */
  get muted(): boolean {
    return this.ctx.workspaceState.get<boolean>(MUTED_KEY, false);
  }

  private setMuted(muted: boolean): void {
    if (muted === this.muted) return;
    void this.ctx.workspaceState.update(MUTED_KEY, muted);
    this.post('debug', { type: 'muted', muted });
  }

  /** The tab of a new session: the one Rerun was pressed in, a finished one of the same configuration, or a new one. */
  private attach(root: vscode.DebugSession, mark: Mark): Tab {
    const name = String(root.configuration.name ?? root.name);
    const folderPath = root.workspaceFolder?.uri.fsPath ?? '';
    const key = configKey(folderPath, 'configurations', name);
    const mode = mark.mode;
    // A pinned tab keeps its output: never taken over, not even by its own Rerun.
    const free = (t: Tab) => !t.running && !t.pinned;
    let tab = this.tabs.find((t) => t.id === mark.tab && free(t)) ?? this.tabs.find((t) => t.key === key && t.mode === mode && free(t));
    if (tab) {
      tab.chunks = [];
      tab.size = 0;
      this.outbox.delete(tab.id);
      this.post(mode, { type: 'clear', id: tab.id });
    } else {
      const others = this.tabs.filter((t) => t.mode === mode && t.name === name).length;
      tab = {
        id: `t${++this.seq}`, mode, key, name, title: others ? `${name} (${others})` : name, kind: 'other', type: '',
        folderPath, running: true, paused: false, pinned: false, chunks: [], size: 0,
      };
      this.tabs.push(tab);
    }
    const config = this.store.find(key)?.config ?? (root.configuration as LaunchConfig);
    Object.assign(tab, {
      session: root, threads: undefined, threadId: undefined, running: true, paused: false, exitCode: undefined, folderPath,
      kind: kindOf(config), type: String(config.type ?? ''), cwd: typeof root.configuration.cwd === 'string' ? root.configuration.cwd : undefined,
    });
    // The command first, as JetBrains IDEs start the console.
    const resolved = root.configuration as LaunchConfig;
    const command = commandLine(resolved, { which: (name) => which(name, resolved.env), delimiter: path.delimiter });
    if (command) this.write(tab, { text: `${command}\n`, cat: 'info' });
    this.active[mode] = tab.id;
    this.sendTabs(mode);
    this.reveal(mode);
    return tab;
  }

  private message(tab: Tab, session: vscode.DebugSession, m: { type?: string; event?: string; body?: Record<string, unknown> }): void {
    if (m?.type !== 'event') return;
    const body = m.body ?? {};
    if (session !== tab.session) tab.threads = session;
    switch (m.event) {
      case 'output': {
        const category = String(body.category ?? 'console');
        if (category === 'telemetry' || typeof body.output !== 'string') return;
        this.write(tab, { text: body.output, cat: category === 'stderr' ? 'err' : category === 'stdout' ? 'out' : 'info' });
        break;
      }
      case 'exited':
        if (typeof body.exitCode === 'number') tab.exitCode = body.exitCode;
        break;
      case 'stopped':
        tab.paused = true;
        tab.threads = session;
        if (typeof body.threadId === 'number') tab.threadId = body.threadId;
        // As JetBrains brings the Debug window forward at a breakpoint, on the tab that stopped.
        this.active[tab.mode] = tab.id;
        this.sendTabs(tab.mode);
        this.reveal(tab.mode, true);
        break;
      case 'continued':
        tab.paused = false;
        this.sendTabs(tab.mode);
        break;
    }
  }

  private write(tab: Tab, chunk: Chunk): void {
    if (!chunk.text) return;
    const last = tab.chunks[tab.chunks.length - 1];
    if (last?.cat === chunk.cat) last.text += chunk.text;
    else tab.chunks.push({ ...chunk });
    tab.size += chunk.text.length;
    while (tab.size > MAX_CHARS && tab.chunks.length > 1) tab.size -= tab.chunks.shift()!.text.length;
    const queued = this.outbox.get(tab.id) ?? [];
    queued.push(chunk);
    this.outbox.set(tab.id, queued);
    this.flushTimer ??= setTimeout(() => this.flush(), 50);
  }

  private flush(): void {
    this.flushTimer = undefined;
    for (const [id, chunks] of this.outbox) {
      const tab = this.tabs.find((t) => t.id === id);
      if (tab) this.post(tab.mode, { type: 'append', id, chunks });
    }
    this.outbox.clear();
  }

  private ended(session: vscode.DebugSession): void {
    const tab = this.tabs.find((t) => t.session === session && t.running);
    if (!tab) return;
    tab.running = false;
    tab.paused = false;
    const before = tab.chunks[tab.chunks.length - 1]?.text.endsWith('\n') === false ? '\n' : '';
    this.write(tab, { text: `${before}\nProcess finished${tab.exitCode === undefined ? '' : ` with exit code ${tab.exitCode}`}\n`, cat: 'info' });
    this.sendTabs(tab.mode);
  }

  /**
   * Shows the window when something starts in it, as JetBrains does, keeping the focus where it is (in
   * the editor at the breakpoint, after a stop: `always`).
   */
  private reveal(mode: ConsoleMode, always = false): void {
    // A compound starts several at once: one reveal is enough.
    if (!always && Date.now() - this.revealed < 1000) return;
    this.revealed = Date.now();
    const view = this.views[mode];
    if (view) {
      view.show(true);
      return;
    }
    const editor = vscode.window.activeTextEditor;
    void vscode.commands.executeCommand(`${WINDOW_VIEWS[mode]}.focus`).then(() => {
      if (editor) void vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    });
  }

  // ---------------------------------------------------------------- the webviews

  private resolve(mode: ConsoleMode, view: vscode.WebviewView): void {
    this.views[mode] = view;
    this.ready.delete(mode);
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media, mode);
    view.webview.onDidReceiveMessage((m: FromConsole) => void this.onMessage(mode, m).catch((e) => void vscode.window.showErrorMessage(String(e?.message ?? e))));
    view.onDidDispose(() => {
      if (this.views[mode] === view) delete this.views[mode];
      this.ready.delete(mode);
    });
  }

  private post(mode: ConsoleMode, m: ToConsole): void {
    if (this.ready.has(mode)) void this.views[mode]?.webview.postMessage(m);
  }

  private info(t: Tab): TabInfo {
    const c = this.store.find(t.key);
    return {
      id: t.id, title: t.title, kind: t.kind, type: t.type, running: t.running, paused: t.paused, pinned: t.pinned,
      config: !c || c.readOnly ? 'none' : c.temporary ? 'temporary' : 'saved',
    };
  }

  private sendTabs(mode: ConsoleMode): void {
    this.post(mode, { type: 'tabs', tabs: this.tabs.filter((t) => t.mode === mode).map((t) => this.info(t)), active: this.active[mode] });
  }

  private async onMessage(mode: ConsoleMode, m: FromConsole): Promise<void> {
    if (m.type === 'ready') {
      this.ready.add(mode);
      const tabs = this.tabs.filter((t) => t.mode === mode);
      this.post(mode, {
        type: 'init', mode, tabs: tabs.map((t) => this.info(t)), active: this.active[mode],
        content: Object.fromEntries(tabs.map((t) => [t.id, t.chunks])), muted: this.muted,
      });
      return;
    }
    if (m.type === 'openUrl') {
      await vscode.env.openExternal(vscode.Uri.parse(m.url));
      return;
    }
    if (m.type === 'variables') {
      await vscode.commands.executeCommand('workbench.view.debug');
      return;
    }
    // JetBrains' Breakpoints dialog is VS Code's Breakpoints view.
    if (m.type === 'viewBreakpoints') {
      await vscode.commands.executeCommand('workbench.debug.action.focusBreakpointsView');
      return;
    }
    if (m.type === 'muteBreakpoints') {
      await vscode.commands.executeCommand('workbench.debug.viewlet.action.toggleBreakpointsActivatedAction');
      this.setMuted(!this.muted);
      return;
    }
    // Close Other Tabs, Close All Tabs: the pinned ones stay.
    if (m.type === 'closeOthers') {
      await this.close(mode, this.tabs.filter((t) => t.mode === mode && t.id !== m.id && !t.pinned));
      return;
    }
    const tab = this.tabs.find((t) => t.id === m.id);
    if (!tab) return;
    switch (m.type) {
      case 'select':
        this.active[mode] = tab.id;
        break;
      case 'stop':
        if (tab.session && tab.running) await vscode.debug.stopDebugging(tab.session);
        break;
      case 'rerun':
        await this.rerun(tab);
        break;
      case 'step':
        await this.step(tab, m.action);
        break;
      case 'clear':
        tab.chunks = [];
        tab.size = 0;
        break;
      case 'close':
        await this.close(mode, [tab]);
        break;
      case 'pin':
        tab.pinned = m.pinned;
        this.sendTabs(mode);
        break;
      case 'edit': {
        const c = this.store.find(tab.key);
        if (c && !c.temporary) await this.edit?.(c);
        break;
      }
      case 'save': {
        const c = this.store.find(tab.key);
        if (c?.temporary) await this.save?.(c);
        break;
      }
      case 'open':
        await this.open(tab, m.path, m.line, m.col);
        break;
    }
  }

  /** Closes tabs; those still running are stopped first, once that is confirmed. */
  private async close(mode: ConsoleMode, tabs: Tab[]): Promise<void> {
    if (!tabs.length) return;
    const running = tabs.filter((t) => t.running);
    if (running.length) {
      const what = running.length === 1 ? `'${running[0].title}' is running` : `${running.length} of them are running: ${running.map((t) => `'${t.title}'`).join(', ')}`;
      const choice = await vscode.window.showWarningMessage(what, { modal: true, detail: running.length === 1 ? 'Stop it?' : 'Stop them?' }, 'Stop');
      if (choice !== 'Stop') return;
      await Promise.all(running.map((t) => (t.session ? stopAndWait(t.session) : undefined)));
    }
    this.tabs = this.tabs.filter((t) => !tabs.includes(t));
    if (!this.tabs.some((t) => t.id === this.active[mode])) this.active[mode] = this.tabs.filter((t) => t.mode === mode).pop()?.id;
    this.sendTabs(mode);
  }

  private async rerun(tab: Tab): Promise<void> {
    const c = this.store.find(tab.key);
    if (!c) {
      void vscode.window.showWarningMessage(`'${tab.name}' isn't in launch.json any more`);
      return;
    }
    if (tab.running && tab.session) await stopAndWait(tab.session);
    await this.restart?.(c, tab.mode, tab.id);
  }

  private async step(tab: Tab, action: StepAction): Promise<void> {
    const session = tab.threads ?? tab.session;
    if (!session || !tab.running) return;
    let threadId = tab.threadId;
    if (threadId === undefined || action === 'pause') {
      const reply = await session.customRequest('threads');
      threadId = (reply?.threads as { id: number }[] | undefined)?.[0]?.id ?? threadId;
    }
    if (threadId === undefined) return;
    await session.customRequest(action, { threadId });
  }

  /** A file named in the output: relative to the program's working directory or to the folder. */
  private async open(tab: Tab, file: string, line?: number, col?: number): Promise<void> {
    const name = file.replace(/^~(?=[\\/])/, os.homedir());
    const candidates = path.isAbsolute(name) ? [name] : [tab.cwd, tab.folderPath].filter((d): d is string => !!d).map((d) => path.join(d, name));
    const found = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!found) return;
    const at = new vscode.Position(Math.max(0, (line ?? 1) - 1), Math.max(0, (col ?? 1) - 1));
    await vscode.window.showTextDocument(vscode.Uri.file(found), { selection: new vscode.Range(at, at), preview: true });
  }

  private html(webview: vscode.Webview, media: vscode.Uri, mode: ConsoleMode): string {
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'console.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'console.css'));
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = [`default-src 'none'`, `img-src ${webview.cspSource} data:`, `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`, `script-src 'nonce-${nonce}'`].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head>
<body data-mode="${mode}"><div id="app"></div><script nonce="${nonce}" src="${js}"></script></body>
</html>`;
  }

  dispose(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const d of this.disposables) d.dispose();
  }
}

/**
 * The console of the debugger itself for a start shown in a window: its output then comes as debugger
 * messages. Only for this start; launch.json isn't touched. Without a window (`window` false) the output
 * is in the Debug Console.
 */
export function captureOutput(c: vscode.DebugConfiguration, window = true): void {
  const type = String(c.type);
  const launch = c.request !== 'attach';
  if (PYTHON_TYPES.includes(type) && launch) {
    c.console = 'internalConsole';
    // Without a terminal Python buffers its output: lines would come in batches.
    c.env = { ...(c.env && typeof c.env === 'object' ? c.env : {}), PYTHONUNBUFFERED: '1' };
  } else if ((type === 'node' || type === 'pwa-node') && launch) {
    c.console = 'internalConsole';
    // Everything the program writes, not only console.log through the debugger.
    c.outputCapture = 'std';
  } else if (type === 'lldb' && launch) {
    c.terminal = 'console';
  } else if ((type === 'go' || type === 'java') && launch) {
    c.console = 'internalConsole';
  }
  // The window shows the output: the Debug Console doesn't need to open.
  if (window) c.internalConsoleOptions = 'neverOpen';
}

/** The full path of a program on PATH (the configuration's own PATH, if it sets one), as the debugger finds it. */
function which(name: string, env: unknown): string | undefined {
  if (name.includes('/') || name.includes('\\')) return undefined;
  const own = env && typeof env === 'object' ? (env as Record<string, unknown>).PATH : undefined;
  const dirs = (typeof own === 'string' ? own : process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const windows = process.platform === 'win32';
  const exts = windows && !path.extname(name) ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!windows) fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
  }
  return undefined;
}

function samePath(a: string, b: string): boolean {
  const n = (p: string) => (process.platform === 'linux' ? path.normalize(p) : path.normalize(p).toLowerCase());
  return n(a) === n(b);
}

function rootOf(s: vscode.DebugSession): vscode.DebugSession {
  while (s.parentSession) s = s.parentSession;
  return s;
}

function stopAndWait(session: vscode.DebugSession): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      sub.dispose();
      clearTimeout(timer);
      resolve();
    };
    const sub = vscode.debug.onDidTerminateDebugSession((s) => {
      if (s.id === session.id) done();
    });
    const timer = setTimeout(done, 5000);
    void vscode.debug.stopDebugging(session);
  });
}
