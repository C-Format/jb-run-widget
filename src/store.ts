// All launch configurations of the workspace: .vscode/launch.json of every folder (editable) and the
// "launch" section of a .code-workspace file (read only). Keeps the selected one.
import * as vscode from 'vscode';
import { applyChanges, type Change, deepEqual, EMPTY_LAUNCH, minimalEdit, type Order, readLaunch } from './launchFile';
import { type LaunchConfig, uniqueName } from './shared/forms';
import { type Kind, kindOf } from './shared/types';
import type { Section } from './shared/protocol';

export interface RunConfig {
  /** `${folderPath}::${section}::${name}`, stable while the name stays the same. */
  key: string;
  folder?: vscode.WorkspaceFolder;
  folderPath: string;
  section: Section;
  index: number;
  name: string;
  kind: Kind;
  config: LaunchConfig;
  readOnly: boolean;
  /** Made by ⌃⇧R for the file at hand, as JetBrains does: not in launch.json, gone when the window closes. */
  temporary?: boolean;
}

/** Temporary configurations kept, as JetBrains' default limit. */
const TEMPORARY_LIMIT = 5;

const SELECTED = 'jbRunWidget.selected';
const MULTIPLE = 'jbRunWidget.allowMultiple';
/** The selection that runs the file of the editor (Current File of JetBrains' widget), not a configuration. */
export const CURRENT_FILE = '::currentFile';

export function configKey(folderPath: string, section: Section, name: string): string {
  return `${folderPath}::${section}::${name}`;
}

export class ConfigStore implements vscode.Disposable {
  private list: RunConfig[] = [];
  private temporary: RunConfig[] = [];
  private broken: string[] = [];
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  private watchers: vscode.Disposable[] = [];
  private timer?: NodeJS.Timeout;

  constructor(private readonly state: vscode.Memento) {
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.watch();
        this.schedule();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('launch')) this.schedule();
      }),
      vscode.workspace.onDidSaveTextDocument((d) => {
        if (d.uri.path.endsWith('/.vscode/launch.json')) this.schedule();
      }),
    );
    this.watch();
  }

  /** The configurations of launch.json, then the temporary ones. */
  get configs(): readonly RunConfig[] {
    return [...this.list, ...this.temporary];
  }

  /**
   * A temporary configuration for ⌃⇧R: the same one again if it is there (it becomes the latest),
   * else a new one; the oldest goes beyond the limit.
   */
  addTemporary(folder: vscode.WorkspaceFolder | undefined, config: LaunchConfig, kind: Kind): RunConfig {
    const folderPath = folder?.uri.fsPath ?? '';
    const same = this.findTemporary(folder, config);
    if (same) {
      this.temporary = [...this.temporary.filter((t) => t !== same), same];
      this.emitter.fire();
      return same;
    }
    const name = uniqueName(String(config.name || 'Unnamed'), this.configs.filter((c) => c.folderPath === folderPath).map((c) => c.name));
    const c: RunConfig = {
      key: configKey(folderPath, 'configurations', name), folder, folderPath, section: 'configurations', index: -1,
      name, kind, config: { ...config, name }, readOnly: false, temporary: true,
    };
    this.temporary.push(c);
    if (this.temporary.length > TEMPORARY_LIMIT) this.temporary.shift();
    this.emitter.fire();
    return c;
  }

  /** The temporary configuration that runs the same as `config` (whatever it is named). */
  findTemporary(folder: vscode.WorkspaceFolder | undefined, config: LaunchConfig): RunConfig | undefined {
    const folderPath = folder?.uri.fsPath ?? '';
    const bare = (c: LaunchConfig) => ({ ...c, name: undefined });
    return this.temporary.find((t) => t.folderPath === folderPath && deepEqual(bare(t.config), bare(config)));
  }

  /** Puts a temporary configuration into launch.json of its folder (the first folder's for a file outside them). */
  async saveTemporary(c: RunConfig): Promise<RunConfig | undefined> {
    const folder = c.folder ?? vscode.workspace.workspaceFolders?.[0];
    if (!c.temporary || !folder) return undefined;
    this.temporary = this.temporary.filter((t) => t !== c);
    await this.save(new Map([[folder.uri.fsPath, [{ section: 'configurations', config: c.config }]]]));
    return this.find(configKey(folder.uri.fsPath, 'configurations', c.name));
  }

  /** Folders whose launch.json has syntax errors. */
  get brokenFolders(): readonly string[] {
    return this.broken;
  }

  /** The selected configuration; none while Current File is selected. */
  get selected(): RunConfig | undefined {
    const key = this.state.get<string>(SELECTED);
    if (key === CURRENT_FILE) return undefined;
    return this.configs.find((c) => c.key === key) ?? this.list.find((c) => !hidden(c)) ?? this.list[0];
  }

  /** Current File is selected: Run and Debug run the file of the editor. */
  get currentFile(): boolean {
    return this.state.get<string>(SELECTED) === CURRENT_FILE;
  }

  /** A configuration, or CURRENT_FILE. */
  async select(c: RunConfig | string): Promise<void> {
    await this.state.update(SELECTED, typeof c === 'string' ? c : c.key);
    this.emitter.fire();
  }

  allowMultiple(key: string): boolean {
    return !!this.state.get<Record<string, boolean>>(MULTIPLE, {})[key];
  }

  async setAllowMultiple(values: Record<string, boolean>): Promise<void> {
    const all = { ...this.state.get<Record<string, boolean>>(MULTIPLE, {}) };
    for (const [key, on] of Object.entries(values)) {
      if (on) all[key] = true;
      else delete all[key];
    }
    await this.state.update(MULTIPLE, all);
  }

  find(key: string): RunConfig | undefined {
    return this.configs.find((c) => c.key === key);
  }

  private watch(): void {
    for (const w of this.watchers) w.dispose();
    this.watchers = [];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '.vscode/launch.json'));
      this.watchers.push(w, w.onDidChange(() => this.schedule()), w.onDidCreate(() => this.schedule()), w.onDidDelete(() => this.schedule()));
    }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.reload(), 150);
  }

  async reload(): Promise<void> {
    const list: RunConfig[] = [];
    const broken: string[] = [];
    const add = (folder: vscode.WorkspaceFolder | undefined, folderPath: string, section: Section, configs: LaunchConfig[], readOnly: boolean) => {
      configs.forEach((config, index) => {
        if (typeof config.name !== 'string' || !config.name) return;
        list.push({
          key: configKey(folderPath, section, config.name),
          folder, folderPath, section, index, name: config.name,
          kind: kindOf(config, section), config, readOnly,
        });
      });
    };
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const text = await readText(launchUri(folder));
      if (text === undefined) continue;
      const file = readLaunch(text);
      if (file.broken) broken.push(folder.uri.fsPath);
      add(folder, folder.uri.fsPath, 'configurations', file.configurations, false);
      add(folder, folder.uri.fsPath, 'compounds', file.compounds, false);
    }
    // Configurations of a .code-workspace file.
    const inspected = vscode.workspace.workspaceFile
      ? vscode.workspace.getConfiguration('launch').inspect<LaunchConfig[]>('configurations')?.workspaceValue
      : undefined;
    if (Array.isArray(inspected)) add(undefined, '', 'configurations', inspected, true);
    const compounds = vscode.workspace.workspaceFile
      ? vscode.workspace.getConfiguration('launch').inspect<LaunchConfig[]>('compounds')?.workspaceValue
      : undefined;
    if (Array.isArray(compounds)) add(undefined, '', 'compounds', compounds, true);

    this.list = list;
    this.broken = broken;
    this.emitter.fire();
  }

  /**
   * Writes changes into the launch.json files through the editor (undo works, open editors stay in sync),
   * and puts their entries in a new order where `orderByFolder` gives one.
   */
  async save(changesByFolder: Map<string, Change[]>, orderByFolder: Map<string, Order> = new Map()): Promise<void> {
    for (const folderPath of new Set([...changesByFolder.keys(), ...orderByFolder.keys()])) {
      const changes = changesByFolder.get(folderPath) ?? [];
      const order = orderByFolder.get(folderPath) ?? {};
      const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.fsPath === folderPath);
      if (!folder || (!changes.length && !Object.keys(order).length)) continue;
      const uri = launchUri(folder);
      if ((await readText(uri)) === undefined) {
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folder.uri, '.vscode'));
        await vscode.workspace.fs.writeFile(uri, Buffer.from(EMPTY_LAUNCH, 'utf8'));
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      const before = doc.getText();
      const after = applyChanges(before, changes, order);
      const edit = minimalEdit(before, after);
      if (edit) {
        const we = new vscode.WorkspaceEdit();
        we.replace(uri, new vscode.Range(doc.positionAt(edit.start), doc.positionAt(edit.end)), edit.text);
        if (!(await vscode.workspace.applyEdit(we))) throw new Error(`Could not edit ${uri.fsPath}`);
      }
      if (doc.isDirty) await doc.save();
    }
    await this.reload();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const d of [...this.watchers, ...this.disposables]) d.dispose();
  }
}

export function launchUri(folder: vscode.WorkspaceFolder): vscode.Uri {
  return vscode.Uri.joinPath(folder.uri, '.vscode', 'launch.json');
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  try {
    return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

function hidden(c: RunConfig): boolean {
  const p = c.config.presentation as { hidden?: boolean } | undefined;
  return !!p?.hidden;
}
