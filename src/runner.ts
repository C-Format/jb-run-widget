// Starting, stopping and rerunning configurations, and knowing which of them are running.
import * as vscode from 'vscode';
import type { Consoles } from './consoles';
import { disk } from './files';
import { canRun } from './shared/types';
import { validateConfiguration } from './shared/validate';
import { type ConfigStore, configKey, type RunConfig } from './store';

export type Mode = 'run' | 'debug';

/** What to start: a launch.json configuration by name, a temporary one (⌃⇧R) by itself. */
const target = (c: RunConfig): string | vscode.DebugConfiguration => (c.temporary ? (c.config as vscode.DebugConfiguration) : c.name);

interface Tracked {
  session: vscode.DebugSession;
  mode: Mode;
}

export class Runner implements vscode.Disposable {
  /** Top-level sessions by configuration key. */
  private readonly sessions = new Map<string, Tracked[]>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  /** Compound launches waiting for their member sessions: member name → compound key. */
  private readonly pendingCompound = new Map<string, { key: string; until: number }>();
  /** The Run and Debug windows, told about each start (set by extension.ts). */
  consoles?: Consoles;
  /** Opens the configuration in the dialog (Edit Configuration of an error; set by extension.ts). */
  edit?: (c: RunConfig) => Promise<void>;

  constructor(private readonly store: ConfigStore) {
    this.disposables.push(
      vscode.debug.onDidStartDebugSession((s) => this.started(s)),
      vscode.debug.onDidTerminateDebugSession((s) => this.terminated(s)),
    );
    for (const s of vscode.debug.activeDebugSession ? [vscode.debug.activeDebugSession] : []) this.started(s);
  }

  isRunning(c: RunConfig | undefined): boolean {
    return !!c && (this.sessions.get(c.key)?.length ?? 0) > 0;
  }

  modeOf(c: RunConfig | undefined): Mode | undefined {
    return c ? this.sessions.get(c.key)?.[0]?.mode : undefined;
  }

  get anyRunning(): boolean {
    return [...this.sessions.values()].some((l) => l.length > 0);
  }

  runningKeys(): string[] {
    return [...this.sessions].filter(([, l]) => l.length).map(([k]) => k);
  }

  /** `tab`: the tab of the Run or Debug window to show it in (its Rerun). */
  async start(c: RunConfig, mode: Mode, tab?: string): Promise<boolean> {
    // Attaching to a process means debugging it: Run does the same as Debug there.
    if (!canRun(c.config, c.section)) mode = 'debug';
    // A file that isn't there: say so, as JetBrains does, instead of a debugger failing to start.
    if (c.section === 'configurations') {
      const { error } = validateConfiguration(c.kind, c.config, c.folderPath, disk);
      if (error) {
        const edit = c.temporary || !this.edit ? [] : ['Edit Configuration'];
        if ((await vscode.window.showErrorMessage(`Can't run '${c.name}': ${error}`, ...edit)) === 'Edit Configuration') await this.edit?.(c);
        return false;
      }
    }
    if (this.isRunning(c) && !this.store.allowMultiple(c.key)) {
      const choice = await vscode.window.showWarningMessage(
        `'${c.name}' is already running`,
        { modal: true, detail: 'Stop it and start again? Allow multiple instances in Edit Configurations to keep both.' },
        'Stop and Rerun',
      );
      if (choice !== 'Stop and Rerun') return false;
      await this.stop(c);
    }
    if (c.section === 'compounds') {
      const members = Array.isArray(c.config.configurations) ? c.config.configurations : [];
      for (const m of members) {
        const name = typeof m === 'string' ? m : (m as { name?: string })?.name;
        if (name) this.pendingCompound.set(name, { key: c.key, until: Date.now() + 10_000 });
      }
    }
    this.consoles?.expect(c, mode, tab);
    const ok = await vscode.debug.startDebugging(c.folder, target(c), { noDebug: mode === 'run' });
    if (!ok) {
      this.consoles?.forget(c);
      void vscode.window.showErrorMessage(`Could not start '${c.name}'. See the Debug Console or Output for details.`);
    }
    return ok;
  }

  async stop(c: RunConfig): Promise<void> {
    const tracked = this.sessions.get(c.key) ?? [];
    if (!tracked.length) return;
    const gone = Promise.all(tracked.map((t) => this.whenTerminated(t.session)));
    await Promise.all(tracked.map((t) => vscode.debug.stopDebugging(t.session)));
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
  }

  async stopAll(): Promise<void> {
    await vscode.debug.stopDebugging();
  }

  /** Stop and start again in the same mode (debug when it was running under the debugger). */
  async rerun(c: RunConfig): Promise<void> {
    const mode = this.modeOf(c) ?? 'run';
    await this.stop(c);
    this.consoles?.expect(c, mode);
    if (!(await vscode.debug.startDebugging(c.folder, target(c), { noDebug: mode === 'run' }))) this.consoles?.forget(c);
  }

  private keyOf(s: vscode.DebugSession): string | undefined {
    const name = s.configuration.name ?? s.name;
    const pending = this.pendingCompound.get(name);
    if (pending && pending.until > Date.now()) return pending.key;
    const folderPath = s.workspaceFolder?.uri.fsPath ?? '';
    const key = configKey(folderPath, 'configurations', name);
    if (this.store.find(key)) return key;
    // Started from a .code-workspace configuration, or the folder isn't reported.
    return this.store.configs.find((c) => c.section === 'configurations' && c.name === name)?.key;
  }

  private started(s: vscode.DebugSession): void {
    if (s.parentSession) return; // child sessions (subprocesses, workers) belong to their parent
    const key = this.keyOf(s);
    if (!key) return;
    const list = this.sessions.get(key) ?? [];
    if (list.some((t) => t.session.id === s.id)) return;
    list.push({ session: s, mode: s.configuration.noDebug ? 'run' : 'debug' });
    this.sessions.set(key, list);
    this.emitter.fire();
  }

  private terminated(s: vscode.DebugSession): void {
    for (const [key, list] of this.sessions) {
      const rest = list.filter((t) => t.session.id !== s.id);
      if (rest.length !== list.length) {
        if (rest.length) this.sessions.set(key, rest);
        else this.sessions.delete(key);
        this.emitter.fire();
      }
    }
    for (const [name, p] of this.pendingCompound) if (p.until < Date.now()) this.pendingCompound.delete(name);
  }

  private whenTerminated(session: vscode.DebugSession): Promise<void> {
    return new Promise((resolve) => {
      const d = vscode.debug.onDidTerminateDebugSession((s) => {
        if (s.id === session.id) {
          d.dispose();
          resolve();
        }
      });
    });
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
