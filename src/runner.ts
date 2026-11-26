// Starting, stopping and rerunning configurations, and knowing which of them are running.
// A compound whose members wait for each other (src/shared/compound.ts) is started here member by
// member; any other compound VS Code starts itself, all at once.
import * as net from 'node:net';
import * as vscode from 'vscode';
import type { Consoles } from './consoles';
import { disk } from './files';
import { compoundMembers, endedBeforeReady, inTurn, type Member, outputHas, type Wait, waitingFor, waves } from './shared/compound';
import { canRun } from './shared/types';
import { validateConfiguration } from './shared/validate';
import { type ConfigStore, configKey, type RunConfig } from './store';

export type Mode = 'run' | 'debug';

/** What to start: a launch.json configuration by name, a temporary one (⌃⇧R) by itself. */
const target = (c: RunConfig): string | vscode.DebugConfiguration => (c.temporary ? (c.config as vscode.DebugConfiguration) : c.name);

/** The end of the output kept while waiting for a text: what came before it can't hold the start of a match. */
const OUTPUT_TAIL = 4096;

interface Tracked {
  session: vscode.DebugSession;
  mode: Mode;
  /** When it started: the Stop list follows that order. */
  at: number;
}

/** Something running, for the Stop list (⌘F2): a session, or a compound still starting its first members. */
export interface Running {
  name: string;
  /** The key of its configuration, or of the compound it runs in. */
  key: string;
  mode: Mode;
  session?: vscode.DebugSession;
}

/** A compound started member by member, and its members while they run. */
interface Chain {
  compound: RunConfig;
  mode: Mode;
  /** Still starting members: some wait for others. */
  starting: boolean;
  cancelled: boolean;
  /** Stopping all of it already (Stop, or `stopAll` after one member was stopped). */
  stopping: boolean;
  watches: Watch[];
  /** What waits for a member: woken by its output, its end, or a cancel. */
  wake: Set<() => void>;
}

/** A member of a chain: its session, whether it printed what the next ones wait for, how it ended. */
interface Watch {
  chain: Chain;
  member: RunConfig;
  session?: vscode.DebugSession;
  /** The text the next ones wait for, until it is seen. */
  wanted?: string;
  seen: boolean;
  /** The end of the output so far (while `wanted`). */
  text: string;
  exitCode?: number;
  /** Sessions of its tree whose program ended by itself. */
  selfEnded: Set<string>;
  /** Stopped from outside (a Stop button), not ended by itself: `stopAll` then stops the others too. */
  stoppedByUser: boolean;
  ended: boolean;
}

type Readiness = 'ready' | 'ended' | 'cancelled';

export class Runner implements vscode.Disposable {
  /** Top-level sessions by configuration key. */
  private readonly sessions = new Map<string, Tracked[]>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  /** Compound launches waiting for their member sessions: member name → compound key. */
  private readonly pendingCompound = new Map<string, { key: string; until: number }>();
  private readonly chains = new Set<Chain>();
  /** The Run and Debug windows, told about each start (set by extension.ts). */
  consoles?: Consoles;
  /** Opens the configuration in the dialog (Edit Configuration of an error; set by extension.ts). */
  edit?: (c: RunConfig) => Promise<void>;

  constructor(private readonly store: ConfigStore) {
    this.disposables.push(
      vscode.debug.onDidStartDebugSession((s) => this.started(s)),
      vscode.debug.onDidTerminateDebugSession((s) => this.terminated(s)),
      vscode.debug.registerDebugAdapterTrackerFactory('*', { createDebugAdapterTracker: (s) => this.tracker(s) }),
    );
    for (const s of vscode.debug.activeDebugSession ? [vscode.debug.activeDebugSession] : []) this.started(s);
  }

  isRunning(c: RunConfig | undefined): boolean {
    return !!c && ((this.sessions.get(c.key)?.length ?? 0) > 0 || !!this.chainOf(c.key));
  }

  modeOf(c: RunConfig | undefined): Mode | undefined {
    return c ? this.sessions.get(c.key)?.[0]?.mode ?? this.chainOf(c.key)?.mode : undefined;
  }

  get anyRunning(): boolean {
    return [...this.sessions.values()].some((l) => l.length > 0) || [...this.chains].some((ch) => ch.starting && !ch.cancelled);
  }

  runningKeys(): string[] {
    const keys = [...this.sessions].filter(([, l]) => l.length).map(([k]) => k);
    for (const ch of this.chains) if (ch.starting && !ch.cancelled && !keys.includes(ch.compound.key)) keys.push(ch.compound.key);
    return keys;
  }

  /** What runs, in the order it started: each session (an instance, a member of a compound) on its own. */
  running(): Running[] {
    const sessions = [...this.sessions].flatMap(([key, list]) => list.map((t) => ({ key, t })));
    sessions.sort((a, b) => a.t.at - b.t.at);
    const out: Running[] = sessions.map(({ key, t }) => ({ name: t.session.configuration.name ?? t.session.name, key, mode: t.mode, session: t.session }));
    for (const ch of this.chains) {
      if (ch.starting && !ch.cancelled && !this.sessions.get(ch.compound.key)?.length) out.push({ name: ch.compound.name, key: ch.compound.key, mode: ch.mode });
    }
    return out;
  }

  /** Stops one of what runs (a compound still starting: all of it). */
  async stopRunning(r: Running): Promise<void> {
    if (r.session) await vscode.debug.stopDebugging(r.session);
    else {
      const c = this.store.find(r.key);
      if (c) await this.stop(c);
    }
  }

  /** `tab`: the tab of the Run or Debug window to show it in (its Rerun). */
  async start(c: RunConfig, mode: Mode, tab?: string): Promise<boolean> {
    // Attaching to a process means debugging it: Run does the same as Debug there.
    if (!canRun(c.config, c.section)) mode = 'debug';
    // A file that isn't there: say so, as JetBrains does, instead of a debugger failing to start.
    const problem = this.problem(c);
    if (problem) {
      const edit = problem.edit && this.edit ? ['Edit Configuration'] : [];
      if ((await vscode.window.showErrorMessage(`Can't run '${c.name}': ${problem.error}`, ...edit)) === 'Edit Configuration') await this.edit?.(problem.edit!);
      return false;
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
    return this.launch(c, mode, tab);
  }

  async stop(c: RunConfig): Promise<void> {
    for (const ch of this.chains) {
      if (ch.compound.key !== c.key) continue;
      ch.stopping = true;
      this.cancel(ch);
    }
    const tracked = this.sessions.get(c.key) ?? [];
    if (!tracked.length) return;
    const gone = Promise.all(tracked.map((t) => this.whenTerminated(t.session)));
    await Promise.all(tracked.map((t) => vscode.debug.stopDebugging(t.session)));
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
  }

  async stopAll(): Promise<void> {
    for (const ch of this.chains) {
      ch.stopping = true;
      this.cancel(ch);
    }
    await vscode.debug.stopDebugging();
  }

  /** Stop and start again in the same mode (debug when it was running under the debugger). */
  async rerun(c: RunConfig): Promise<void> {
    const mode = this.modeOf(c) ?? 'run';
    await this.stop(c);
    await this.launch(c, mode);
  }

  /** What keeps a configuration from running (a compound: any of its configurations), and what to edit for it. */
  private problem(c: RunConfig): { error: string; edit?: RunConfig } | undefined {
    if (c.section === 'configurations') {
      const { error } = validateConfiguration(c.kind, c.config, c.folderPath, disk);
      return error ? { error, edit: c.temporary ? undefined : c } : undefined;
    }
    for (const m of compoundMembers(c.config)) {
      const member = this.memberOf(c, m);
      if (!member) return { error: `no configuration named '${m.name}'`, edit: c.readOnly ? undefined : c };
      const { error } = validateConfiguration(member.kind, member.config, member.folderPath, disk);
      if (error) return { error: `'${member.name}': ${error}`, edit: member.readOnly ? undefined : member };
    }
    return undefined;
  }

  /** The configuration a member of a compound names: in the folder it names, in the compound's own, or the only one so named. */
  private memberOf(c: RunConfig, m: Member): RunConfig | undefined {
    const named = this.store.configs.filter((x) => x.section === 'configurations' && !x.temporary && x.name === m.name);
    if (m.folder) return named.find((x) => x.folder?.name === m.folder);
    return named.find((x) => x.folderPath === c.folderPath) ?? (named.length === 1 ? named[0] : undefined);
  }

  /** Starts it, no questions asked. */
  private async launch(c: RunConfig, mode: Mode, tab?: string): Promise<boolean> {
    if (c.section === 'compounds') {
      const members = compoundMembers(c.config);
      if (inTurn(members)) return this.startInTurn(c, mode, members);
      for (const m of members) this.pendingCompound.set(m.name, { key: c.key, until: Date.now() + 10_000 });
    }
    this.consoles?.expect(c, mode, tab);
    const ok = await vscode.debug.startDebugging(c.folder, target(c), { noDebug: mode === 'run' });
    if (!ok) {
      this.consoles?.forget(c);
      void vscode.window.showErrorMessage(`Could not start '${c.name}'. See the Debug Console or Output for details.`);
    }
    return ok;
  }

  // ---------------------------------------------------------------- a compound, member by member

  /** Resolves once its first members have started (or failed to); the rest follows in the background. */
  private startInTurn(c: RunConfig, mode: Mode, members: Member[]): Promise<boolean> {
    const chain: Chain = { compound: c, mode, starting: true, cancelled: false, stopping: false, watches: [], wake: new Set() };
    this.chains.add(chain);
    this.emitter.fire();
    return new Promise<boolean>((started) => {
      void this.runChain(chain, members, started)
        .catch((e) => void vscode.window.showErrorMessage(`Could not start '${c.name}': ${e?.message ?? e}`))
        .finally(() => {
          chain.starting = false;
          started(false); // (no effect once it has started)
          this.forgetChains();
          this.emitter.fire();
        });
    });
  }

  private async runChain(chain: Chain, members: Member[], started: (ok: boolean) => void): Promise<void> {
    const c = chain.compound;
    const rest = "The configurations after it weren't started.";
    // The compound's own task first, as VS Code runs it.
    const task = typeof c.config.preLaunchTask === 'string' ? c.config.preLaunchTask : '';
    if (task) {
      const error = await runTask(c.folder, task);
      if (chain.cancelled) return;
      if (error) {
        void vscode.window.showErrorMessage(`Can't run '${c.name}': ${error}`);
        return;
      }
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: c.name }, async (progress) => {
      const groups = waves(members);
      for (const [n, group] of groups.entries()) {
        if (chain.cancelled) return;
        if (n) progress.report({ message: `starting ${group.map((m) => m.name).join(', ')}` });
        const watches = await Promise.all(group.map((m) => this.startMember(chain, m)));
        if (chain.cancelled) return;
        const failed = group.findIndex((_, k) => !watches[k]);
        if (failed >= 0) {
          void vscode.window.showErrorMessage(`${c.name}: could not start '${group[failed].name}'. ${rest}`);
          return;
        }
        started(true);
        const last = group[group.length - 1];
        if (n === groups.length - 1 || !last.wait) return;
        progress.report({ message: waitingFor(last) });
        const watch = watches[watches.length - 1]!;
        const readiness = await this.ready(watch, last.wait);
        if (readiness === 'cancelled') return;
        if (readiness === 'ended') {
          // Stopped on purpose: no need to say why the rest didn't start.
          if (!watch.stoppedByUser) void vscode.window.showErrorMessage(`${c.name}: ${endedBeforeReady(last, watch.exitCode)}. ${rest}`);
          return;
        }
      }
    });
  }

  private async startMember(chain: Chain, m: Member): Promise<Watch | undefined> {
    const member = this.memberOf(chain.compound, m);
    if (!member || chain.cancelled) return undefined;
    const mode = canRun(member.config, member.section) ? chain.mode : 'debug';
    const wanted = m.wait && 'output' in m.wait ? m.wait.output : undefined;
    const watch: Watch = { chain, member, wanted, seen: false, text: '', selfEnded: new Set(), stoppedByUser: false, ended: false };
    chain.watches.push(watch);
    this.pendingCompound.set(member.name, { key: chain.compound.key, until: Date.now() + 10_000 });
    // Text to wait for has to come through the debugger, even with the windows turned off.
    this.consoles?.expect(member, mode, undefined, !!m.wait && 'output' in m.wait);
    const ok = await vscode.debug.startDebugging(member.folder, member.name, { noDebug: mode === 'run' });
    if (!ok) {
      this.consoles?.forget(member);
      chain.watches = chain.watches.filter((w) => w !== watch);
      return undefined;
    }
    // Its session went unseen: nothing to watch (and it mustn't take a later session of that name).
    if (!watch.session) watch.ended = true;
    // Stopped while it was starting.
    else if (chain.cancelled) void vscode.debug.stopDebugging(watch.session);
    return watch;
  }

  /** Waits until the member is ready for the ones after it, has ended first, or the start is called off. */
  private ready(w: Watch, wait: Wait): Promise<Readiness> {
    const chain = w.chain;
    return new Promise((resolve) => {
      let finished = false;
      let timer: NodeJS.Timeout | undefined;
      const done = (r: Readiness) => {
        if (finished) return;
        finished = true;
        chain.wake.delete(check);
        if (timer) clearInterval(timer);
        // Its output isn't needed any more.
        w.wanted = undefined;
        w.text = '';
        resolve(r);
      };
      const check = () => {
        if (chain.cancelled) return done('cancelled');
        if ('output' in wait && w.seen) return done('ready');
        if (w.ended) done('exit' in wait && !w.stoppedByUser && (w.exitCode ?? 0) === 0 ? 'ready' : 'ended');
      };
      chain.wake.add(check);
      if ('port' in wait) {
        let probing = false;
        const probe = async () => {
          if (probing || finished) return;
          probing = true;
          const open = await portOpen(wait.port);
          probing = false;
          if (open && !chain.cancelled && !w.ended) done('ready');
        };
        timer = setInterval(() => void probe(), 500);
        void probe();
      }
      check();
    });
  }

  private cancel(chain: Chain): void {
    if (chain.cancelled) return;
    chain.cancelled = true;
    this.wake(chain);
    this.emitter.fire();
  }

  private wake(chain: Chain): void {
    for (const f of [...chain.wake]) f();
  }

  /** The chain still starting this compound. */
  private chainOf(key: string): Chain | undefined {
    return [...this.chains].find((ch) => ch.compound.key === key && ch.starting && !ch.cancelled);
  }

  /** Chains done starting whose members have all ended. */
  private forgetChains(): void {
    for (const ch of this.chains) if (!ch.starting && ch.watches.every((w) => w.ended)) this.chains.delete(ch);
  }

  /** The member a (top-level) session of a chain is: the one being started under that name. */
  private claim(root: vscode.DebugSession): Watch | undefined {
    let free: Watch | undefined;
    const name = root.configuration.name ?? root.name;
    const folderPath = root.workspaceFolder?.uri.fsPath;
    for (const ch of this.chains) {
      for (const w of ch.watches) {
        if (w.session?.id === root.id) return w;
        if (!free && !w.session && !w.ended && w.member.name === name && (folderPath === undefined || w.member.folderPath === folderPath)) free = w;
      }
    }
    if (free) free.session = root;
    return free;
  }

  /** Watches the output and the end of the members of chains (their child sessions too). */
  private tracker(session: vscode.DebugSession): vscode.DebugAdapterTracker | undefined {
    if (!this.chains.size) return undefined;
    const w = this.claim(rootOf(session));
    if (!w) return undefined;
    // Once the chain has started everything, only `stopAll` needs to know how its members end.
    const needed = () => w.chain.starting || w.chain.compound.config.stopAll === true;
    return {
      onWillReceiveMessage: (m: { type?: string; command?: string; arguments?: { restart?: unknown } }) => {
        // VS Code asks the debugger to end a session that hasn't ended by itself: someone stopped it.
        if (m?.type === 'request' && (m.command === 'terminate' || m.command === 'disconnect') && !m.arguments?.restart && !w.selfEnded.has(session.id) && needed()) {
          w.stoppedByUser = true;
        }
      },
      onDidSendMessage: (m: { type?: string; event?: string; body?: Record<string, unknown> }) => {
        if (m?.type !== 'event' || !needed()) return;
        const body = m.body ?? {};
        if (m.event === 'output') {
          if (w.wanted === undefined || typeof body.output !== 'string' || body.category === 'telemetry') return;
          // The new output with the end of the old: a text cut between two messages is found too.
          const text = w.text + body.output;
          if (outputHas(text, w.wanted)) {
            w.seen = true;
            this.wake(w.chain);
          }
          w.text = text.slice(-(OUTPUT_TAIL + w.wanted.length));
        } else if (m.event === 'exited') {
          if (typeof body.exitCode === 'number') w.exitCode = body.exitCode;
          w.selfEnded.add(session.id);
        } else if (m.event === 'terminated') {
          w.selfEnded.add(session.id);
        }
      },
    };
  }

  // ---------------------------------------------------------------- sessions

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
    const key = this.claim(s)?.chain.compound.key ?? this.keyOf(s);
    if (!key) return;
    const list = this.sessions.get(key) ?? [];
    if (list.some((t) => t.session.id === s.id)) return;
    list.push({ session: s, mode: s.configuration.noDebug ? 'run' : 'debug', at: Date.now() });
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
    for (const ch of this.chains) {
      for (const w of ch.watches) {
        if (w.session?.id !== s.id) continue;
        w.ended = true;
        this.wake(ch);
        // "Stop all of them when one is stopped", as VS Code does for the compounds it starts.
        if (w.stoppedByUser && ch.compound.config.stopAll === true && !ch.stopping) void this.stop(ch.compound);
      }
    }
    this.forgetChains();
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
    for (const ch of this.chains) this.cancel(ch);
    for (const d of this.disposables) d.dispose();
  }
}

function rootOf(s: vscode.DebugSession): vscode.DebugSession {
  while (s.parentSession) s = s.parentSession;
  return s;
}

/** Whether something on this machine accepts connections on the port (IPv4 or IPv6). */
function portOpen(port: number): Promise<boolean> {
  const at = (host: string) => new Promise<boolean>((resolve) => {
    const socket = net.connect({ port, host });
    const end = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
    socket.setTimeout(1000, () => end(false));
  });
  return Promise.all([at('127.0.0.1'), at('::1')]).then((r) => r.includes(true));
}

/**
 * Runs a task of tasks.json (or a detected one, "npm: build") and waits for it to end; the error, if
 * it failed. A background task only starts: when it is ready VS Code knows from its problem matcher,
 * which extensions don't see.
 */
async function runTask(folder: vscode.WorkspaceFolder | undefined, label: string): Promise<string | undefined> {
  let tasks: vscode.Task[] = [];
  try {
    tasks = await vscode.tasks.fetchTasks();
  } catch {
    /* a task provider failed: what the others have is enough */
  }
  const named = tasks.filter((t) => t.name === label || `${t.source}: ${t.name}` === label);
  const task = named.find((t) => typeof t.scope === 'object' && t.scope.uri.toString() === folder?.uri.toString()) ?? named[0];
  if (!task) return `could not find the task '${label}'`;
  const execution = await vscode.tasks.executeTask(task);
  if (task.isBackground) return undefined;
  return new Promise((resolve) => {
    let done = false;
    const finish = (error?: string) => {
      if (done) return;
      done = true;
      for (const d of subs) d.dispose();
      resolve(error);
    };
    const subs = [
      vscode.tasks.onDidEndTaskProcess((e) => {
        if (e.execution === execution) finish(e.exitCode ? `the task '${label}' ended with exit code ${e.exitCode}` : undefined);
      }),
      // A task without a process of its own (a custom execution): its end is all there is.
      vscode.tasks.onDidEndTask((e) => {
        if (e.execution === execution) setTimeout(() => finish(), 200);
      }),
    ];
  });
}
