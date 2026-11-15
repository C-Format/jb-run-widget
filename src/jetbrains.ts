// Moves the run configurations of JetBrains IDEs (.idea, .run) into launch.json by itself, silently:
// when a folder is opened and when those files change. Each one once: one removed or renamed here
// doesn't come back, and later changes made in the IDE aren't carried over. Configurations without a
// counterpart here are skipped. The jbRunWidget.importFromJetBrains setting turns it off.
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Change } from './launchFile';
import { signature } from './shared/detect';
import { argList, type LaunchConfig, norm } from './shared/forms';
import { convertJb, jbConfigurations, type JbContext, jbKey } from './shared/jetbrains';
import { type ConfigStore, launchUri } from './store';

/** JetBrains configurations already brought over, by folder: they are not brought over again. */
const IMPORTED = 'jbRunWidget.importedFromJetBrains';
const PATTERN = '{.idea/workspace.xml,.idea/runConfigurations/*.xml,.run/*.run.xml}';

export class JetBrainsImport implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private watchers: vscode.Disposable[] = [];
  private timer?: NodeJS.Timeout;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly store: ConfigStore, private readonly memento: vscode.Memento) {
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.watch();
        this.schedule();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('jbRunWidget.importFromJetBrains')) this.schedule();
      }),
    );
    this.watch();
  }

  /** Soon, once: the IDE rewrites workspace.xml often. */
  schedule(ms = 1500): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), ms);
  }

  /** One import at a time; resolves when this one is done. */
  run(): Promise<void> {
    this.queue = this.queue.then(() => this.importAll()).catch((e) => console.warn('[jb-run-widget] JetBrains import:', e));
    return this.queue;
  }

  private watch(): void {
    for (const w of this.watchers) w.dispose();
    this.watchers = [];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, PATTERN));
      this.watchers.push(w, w.onDidCreate(() => this.schedule()), w.onDidChange(() => this.schedule()));
    }
  }

  private async importAll(): Promise<void> {
    if (!vscode.workspace.getConfiguration('jbRunWidget').get<boolean>('importFromJetBrains', true)) return;
    const done = { ...this.memento.get<Record<string, string[]>>(IMPORTED, {}) };
    let changed = false;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const texts = await readJetBrainsFiles(folder.uri.fsPath);
      if (!texts.length) continue;
      const found = jbConfigurations(texts);
      if (!found.length) continue;
      await this.store.reload();
      const fsPath = folder.uri.fsPath;
      // A broken launch.json, or one with unsaved edits (they would be saved with ours): next time.
      if (this.store.brokenFolders.includes(fsPath)) continue;
      if (vscode.workspace.textDocuments.some((d) => d.uri.toString() === launchUri(folder).toString() && d.isDirty)) continue;
      const root = norm(fsPath);
      const ctx: JbContext = {
        folder: root,
        home: norm(os.homedir()),
        read: (p) => readSmall(p),
        exists: (p) => fsSync.existsSync(p),
        pathSep: process.platform === 'win32' ? ';' : ':',
      };
      const imported = new Set(done[fsPath] ?? []);
      const existing = this.store.configs.filter((c) => c.folderPath === fsPath && !c.readOnly);
      /** JetBrains configuration → the name of the launch.json entry that stands for it (for compounds). */
      const names = new Map<string, string>();
      const changes: Change[] = [];
      const converted = found.map((c) => ({ key: jbKey(c), imp: convertJb(c, ctx) })).filter((x) => x.imp);
      for (const { key, imp } of converted.filter((x) => x.imp!.section === 'configurations')) {
        const signed = signature(imp!.kind, imp!.config, root);
        // Already here: the same name, or the same thing run the same way (written by hand, or imported
        // before and renamed). The same app on another port is another configuration.
        const same = existing.find((e) => e.section === 'configurations' && (e.name === imp!.name
          || (signed && e.kind === imp!.kind && signature(e.kind, e.config, root) === signed && argsOf(e.config) === argsOf(imp!.config))));
        if (same) {
          names.set(key, same.name);
          imported.add(key);
          continue;
        }
        if (imported.has(key)) continue; // imported once and removed since: it stays removed
        changes.push({ section: 'configurations', config: imp!.config });
        names.set(key, imp!.name);
        imported.add(key);
      }
      for (const { key, imp } of converted.filter((x) => x.imp!.section === 'compounds')) {
        if (imported.has(key) || existing.some((e) => e.section === 'compounds' && e.name === imp!.name)) {
          imported.add(key);
          continue;
        }
        const members = (imp!.members ?? []).map((m) => names.get(m)).filter((n): n is string => !!n);
        if (!members.length) continue; // none of its members could come over (yet)
        changes.push({ section: 'compounds', config: { ...imp!.config, configurations: members } });
        imported.add(key);
      }
      if (changes.length) await this.store.save(new Map([[fsPath, changes]]));
      if (imported.size !== (done[fsPath]?.length ?? 0)) {
        done[fsPath] = [...imported];
        changed = true;
      }
    }
    if (changed) await this.memento.update(IMPORTED, done);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const d of [...this.watchers, ...this.disposables]) d.dispose();
  }
}

/** How a configuration is started: its arguments, runtime arguments and Cargo command. */
function argsOf(c: LaunchConfig): string {
  const cargo = Array.isArray(c.cargo) ? c.cargo : (c.cargo as { args?: unknown } | undefined)?.args;
  return JSON.stringify([argList(c.args), argList(c.runtimeArgs), argList(cargo)]);
}

/** The files JetBrains IDEs keep run configurations in: the workspace's, then the shared ones. */
async function readJetBrainsFiles(folder: string): Promise<string[]> {
  const files = [path.join(folder, '.idea', 'workspace.xml')];
  for (const dir of [path.join(folder, '.idea', 'runConfigurations'), path.join(folder, '.run')]) {
    try {
      for (const f of (await fs.readdir(dir)).sort()) if (f.endsWith('.xml')) files.push(path.join(dir, f));
    } catch {
      /* no such folder */
    }
  }
  const texts: string[] = [];
  for (const f of files) {
    try {
      texts.push(await fs.readFile(f, 'utf8'));
    } catch {
      /* no such file */
    }
  }
  return texts;
}

function readSmall(p: string): string | undefined {
  try {
    return fsSync.statSync(p).size <= 512 * 1024 ? fsSync.readFileSync(p, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}
