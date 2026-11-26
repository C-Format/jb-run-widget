// The Run widget: configuration selector, Run, Debug and Stop in the status bar (the title bar, where
// JetBrains has it, is closed to extensions), plus the picker behind it and the Stop list of ⌘F2.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { editorFile, type FileRun, fileRun, runnableFile } from './context';
import type { Running, Runner } from './runner';
import { groupName } from './shared/forms';
import { statusIcon, typeIcon } from './shared/icons';
import { canRun } from './shared/types';
import type { ConfigStore, RunConfig } from './store';

const GREEN = new vscode.ThemeColor('debugIcon.startForeground');
const RED = new vscode.ThemeColor('debugIcon.stopForeground');
/** Run and Debug with nothing to run (Current File on a file that can't run), as JetBrains greys them out. */
const OFF = new vscode.ThemeColor('disabledForeground');

/** The icon of a configuration in the status bar: one color there, so a monochrome one (src/shared/icons.ts). */
function kindIcon(c: RunConfig): string {
  return statusIcon(c.kind, String(c.config.type ?? ''), c.config.request === 'attach');
}

type Item = vscode.QuickPickItem & { config?: RunConfig; current?: boolean; edit?: boolean };

const runnable = (c: RunConfig) => canRun(c.config, c.section);
const hidden = (c: RunConfig) => !!(c.config.presentation as { hidden?: boolean } | undefined)?.hidden;

/** Picked in the list: a configuration or Current File, to select, to start (`mode`), or to save (a temporary one). */
export interface Picked {
  config?: RunConfig;
  /** Current File. */
  current?: boolean;
  mode?: 'run' | 'debug';
  save?: boolean;
}

export function displayName(c: RunConfig, all: readonly RunConfig[]): string {
  const clash = all.some((o) => o !== c && o.name === c.name);
  return clash && c.folder ? `${c.name} (${c.folder.name})` : c.name;
}

export class RunWidget implements vscode.Disposable {
  private readonly selector: vscode.StatusBarItem;
  private readonly run: vscode.StatusBarItem;
  private readonly debug: vscode.StatusBarItem;
  private readonly stop: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  /** What Current File runs for the file of the editor (while it is selected). */
  private file?: FileRun;
  private fileTimer?: NodeJS.Timeout;
  /** The Stop list while it is open: ⌘F2 again stops everything. */
  private stopPick?: vscode.QuickPick<vscode.QuickPickItem & { running?: Running; all?: boolean }>;

  constructor(private readonly store: ConfigStore, private readonly runner: Runner, private readonly extensionUri: vscode.Uri) {
    // Right side, high priority: the leftmost group of the right side, next to the editor status.
    const item = (id: string, priority: number) => vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Right, priority);
    this.selector = item('jbRunWidget.selector', 10_004);
    this.run = item('jbRunWidget.run', 10_003);
    this.debug = item('jbRunWidget.debug', 10_002);
    this.stop = item('jbRunWidget.stop', 10_001);
    this.selector.name = 'Run Widget: Configuration';
    this.run.name = 'Run Widget: Run';
    this.debug.name = 'Run Widget: Debug';
    this.stop.name = 'Run Widget: Stop';
    this.selector.command = 'jbRunWidget.select';
    this.stop.color = RED;
    this.stop.text = '$(debug-stop)';
    this.stop.command = 'jbRunWidget.stop';
    this.disposables.push(this.selector, this.run, this.debug, this.stop,
      store.onDidChange(() => this.refresh()), runner.onDidChange(() => this.update()),
      // Current File follows the editor and what is typed in it (a `func main` added…).
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (this.store.currentFile && e.document === vscode.window.activeTextEditor?.document) this.refresh(400);
      }));
    this.refresh();
  }

  /** Current File's run for the editor again (soon, while typing), then the widget. */
  private refresh(delay = 0): void {
    if (this.fileTimer) clearTimeout(this.fileTimer);
    if (!this.store.currentFile) {
      this.file = undefined;
      this.update();
      return;
    }
    this.fileTimer = setTimeout(() => {
      const doc = editorFile();
      void (doc ? fileRun(this.store, doc) : Promise.resolve(undefined)).then((f) => {
        this.file = f;
        this.update();
      });
    }, delay);
  }

  update(): void {
    if (this.store.currentFile) return this.updateCurrentFile();
    const c = this.store.selected;
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.hasConfig', !!c);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.canRun', !!c && runnable(c));
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.canDebug', !!c);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.selectedTemporary', !!c?.temporary);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.running', this.runner.isRunning(c));
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.anyRunning', this.runner.anyRunning);
    const hasFolders = !!vscode.workspace.workspaceFolders?.length;
    if (!c) {
      this.selector.text = '$(add) Add Configuration…';
      this.selector.tooltip = 'Create a run/debug configuration';
      this.selector.command = 'jbRunWidget.editConfigurations';
      for (const i of [this.run, this.debug, this.stop]) i.hide();
      if (hasFolders) this.selector.show();
      else this.selector.hide();
      return;
    }
    const running = this.runner.isRunning(c);
    const mode = this.runner.modeOf(c);
    const name = displayName(c, this.store.configs);
    this.selector.command = 'jbRunWidget.select';
    this.selector.text = `$(${kindIcon(c)}) ${name} $(chevron-down)`;
    this.selector.tooltip = new vscode.MarkdownString(
      `**${escape(name)}**${c.temporary ? ' (temporary)' : ''}${running ? ` — ${mode === 'debug' ? 'debugging' : 'running'}` : ''}\n\nClick to choose a configuration`);
    this.buttons(`'${name}'`, running, mode, true);
    this.stop.tooltip = `Stop '${name}'`;
    for (const i of [this.selector, this.debug]) i.show();
    // Attach configurations are debugged only, as in JetBrains.
    if (runnable(c)) this.run.show();
    else this.run.hide();
    if (running) this.stop.show();
    else this.stop.hide();
  }

  /** Like JetBrains: while it runs, Run becomes Rerun (Debug, while it is debugged); with nothing to run they are off. */
  private buttons(what: string, running: boolean, mode: 'run' | 'debug' | undefined, ready: boolean): void {
    const rerun = (m: 'run' | 'debug') => running && mode === m;
    this.run.text = rerun('run') ? '$(debug-rerun)' : '$(play)';
    this.run.tooltip = rerun('run') ? `Rerun ${what}` : `Run ${what}`;
    this.run.command = rerun('run') ? 'jbRunWidget.rerun' : 'jbRunWidget.run';
    this.debug.text = rerun('debug') ? '$(debug-restart)' : '$(debug-alt)';
    this.debug.tooltip = rerun('debug') ? `Rerun ${what} with the debugger` : `Debug ${what}`;
    this.debug.command = rerun('debug') ? 'jbRunWidget.rerun' : 'jbRunWidget.debug';
    this.run.color = ready ? GREEN : OFF;
    this.debug.color = ready ? GREEN : OFF;
  }

  /** Current File: the file of the editor runs, through the configuration ⌃⇧R would use for the whole of it. */
  private updateCurrentFile(): void {
    const doc = editorFile();
    const f = this.file?.doc === doc ? this.file : undefined;
    const c = f?.existing;
    const running = this.runner.isRunning(c);
    const mode = this.runner.modeOf(c);
    const ready = !!f?.run;
    const fileName = doc ? path.basename(doc.uri.fsPath) : '';
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.hasConfig', true);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.canRun', ready && runnableFile(f));
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.canDebug', ready);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.selectedTemporary', false);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.running', running);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.anyRunning', this.runner.anyRunning);
    this.selector.command = 'jbRunWidget.select';
    this.selector.text = '$(file) Current File $(chevron-down)';
    this.selector.tooltip = new vscode.MarkdownString(`**Current File**${fileName ? ` — ${escape(fileName)}` : ''}`
      + `${running ? ` — ${mode === 'debug' ? 'debugging' : 'running'}` : ''}\n\nRun and Debug run the file of the editor. Click to choose a configuration`);
    this.buttons(f?.run ? `'${f.run.name}'` : `'${fileName}'`, running, mode, ready);
    if (!ready) {
      const why = doc ? `Nothing to run in ${fileName}` : 'Current File: open a file to run';
      this.run.tooltip = why;
      this.debug.tooltip = why;
    }
    this.stop.tooltip = `Stop '${c?.name ?? fileName}'`;
    for (const i of [this.selector, this.run, this.debug]) i.show();
    if (running) this.stop.show();
    else this.stop.hide();
  }

  /** The icon of a configuration in the list: its brand icon in color, as in the dialog. */
  private listIcon(c: RunConfig): vscode.Uri | vscode.ThemeIcon {
    const icon = typeIcon(c.kind, String(c.config.type ?? ''), c.config.request === 'attach');
    return 'svg' in icon ? vscode.Uri.joinPath(this.extensionUri, 'resources', 'types', `${icon.svg}.svg`) : new vscode.ThemeIcon(icon.codicon);
  }

  /** For tests: the status bar and the list. */
  async snapshot(): Promise<{
    selector: string;
    run: { text: string; off: boolean };
    debug: { text: string; off: boolean };
    items: { label: string; icon?: string; separator?: boolean; description?: string }[];
  }> {
    const icon = (i: Item['iconPath']) => (i instanceof vscode.ThemeIcon ? `$(${i.id})` : i instanceof vscode.Uri ? i.path.split('/').slice(-3).join('/') : undefined);
    const items = this.items(undefined, await this.editorRun());
    return {
      selector: this.selector.text,
      run: { text: this.run.text, off: this.run.color === OFF },
      debug: { text: this.debug.text, off: this.debug.color === OFF },
      items: items.map((i) => ({ label: i.label, icon: icon(i.iconPath), separator: i.kind === vscode.QuickPickItemKind.Separator || undefined, description: i.description || undefined })),
    };
  }

  private readonly runBtn = { iconPath: new vscode.ThemeIcon('play', GREEN), tooltip: 'Run' };
  private readonly debugBtn = { iconPath: new vscode.ThemeIcon('debug-alt', GREEN), tooltip: 'Debug' };
  private readonly saveBtn = { iconPath: new vscode.ThemeIcon('save'), tooltip: 'Save Configuration' };

  /** What Current File would run now. */
  private async editorRun(): Promise<FileRun | undefined> {
    const doc = editorFile();
    return doc ? fileRun(this.store, doc) : undefined;
  }

  /** JetBrains' configuration popup: pick to select; the item buttons run or debug right away. */
  async pick(action?: 'run' | 'debug'): Promise<Picked | 'edit' | undefined> {
    const { runBtn, saveBtn } = this;
    const selected = this.store.selected;
    const items = this.items(action, await this.editorRun());

    const qp = vscode.window.createQuickPick<Item>();
    qp.items = items;
    qp.placeholder = action === 'run' ? 'Run configuration' : action === 'debug' ? 'Debug configuration' : 'Select a run/debug configuration';
    qp.activeItems = items.filter((i) => (this.store.currentFile ? i.current : i.config && i.config === selected));
    return new Promise((resolve) => {
      let result: Picked | 'edit' | undefined;
      qp.onDidAccept(() => {
        const item = qp.selectedItems[0];
        result = item?.edit ? 'edit' : item?.current ? { current: true, mode: action } : item?.config ? { config: item.config, mode: action } : undefined;
        qp.hide();
      });
      qp.onDidTriggerItemButton((e) => {
        const mode = e.button === runBtn ? 'run' : 'debug';
        if (e.item.current) result = { current: true, mode };
        else if (e.item.config) result = e.button === saveBtn ? { config: e.item.config, save: true } : { config: e.item.config, mode };
        qp.hide();
      });
      qp.onDidHide(() => {
        qp.dispose();
        resolve(result);
      });
      qp.show();
    });
  }

  /**
   * The configurations as launch.json has them, those in folders under the folder's name (JetBrains shows
   * folders as submenus, which a list of VS Code doesn't have), the temporary ones, then Current File.
   */
  private items(action: 'run' | 'debug' | undefined, editor: FileRun | undefined): Item[] {
    const { runBtn, debugBtn, saveBtn } = this;
    const selected = this.store.selected;
    const items: Item[] = [];
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    const item = (c: RunConfig): Item => {
      const running = this.runner.isRunning(c);
      return {
        label: c.name,
        iconPath: this.listIcon(c),
        description: [c === selected ? 'current' : '', running ? (this.runner.modeOf(c) === 'debug' ? '● debugging' : '● running') : '']
          .filter(Boolean).join(' · '),
        config: c,
        buttons: [...(action ? [] : runnable(c) ? [runBtn, debugBtn] : [debugBtn]), ...(c.temporary ? [saveBtn] : [])],
      };
    };
    const shown = this.store.configs.filter((c) => !hidden(c));
    let lastFolder: string | undefined;
    for (const c of shown.filter((x) => !x.temporary && !groupName(x.config))) {
      if (multiRoot && c.folderPath !== lastFolder) {
        items.push({ label: c.folder?.name ?? 'Workspace', kind: vscode.QuickPickItemKind.Separator });
        lastFolder = c.folderPath;
      }
      items.push(item(c));
    }
    const groups = [...new Set(shown.filter((x) => !x.temporary).map((x) => groupName(x.config)).filter(Boolean))];
    for (const g of groups) {
      items.push({ label: g, kind: vscode.QuickPickItemKind.Separator });
      for (const c of shown.filter((x) => !x.temporary && groupName(x.config) === g)) items.push(item(c));
    }
    // The temporary ones (⌃⇧R) after them, as JetBrains lists them.
    const temporary = shown.filter((x) => x.temporary);
    if (temporary.length) items.push({ label: 'Temporary', kind: vscode.QuickPickItemKind.Separator }, ...temporary.map(item));
    // Current File: what the file of the editor runs.
    const doc = editorFile();
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({
      label: 'Current File',
      iconPath: new vscode.ThemeIcon('file'),
      description: [this.store.currentFile ? 'current' : '', editor?.run ? editor.run.name : doc ? `nothing to run in ${path.basename(doc.uri.fsPath)}` : '']
        .filter(Boolean).join(' · '),
      current: true,
      buttons: action || !editor?.run ? [] : runnableFile(editor) ? [runBtn, debugBtn] : [debugBtn],
    });
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: 'Edit Configurations…', iconPath: new vscode.ThemeIcon('gear'), edit: true });
    return items;
  }

  /**
   * ⌘F2, as JetBrains' Stop: with one thing running it stops; with several, a list of them and Stop All.
   * ⌘F2 again while the list is open stops everything.
   */
  async stopChoose(): Promise<void> {
    if (this.stopPick) {
      this.stopPick.hide();
      await this.runner.stopAll();
      return;
    }
    const running = this.runner.running();
    if (!running.length) return;
    if (running.length === 1) return this.runner.stopRunning(running[0]);
    const seen = new Map<string, number>();
    const items: (vscode.QuickPickItem & { running?: Running; all?: boolean })[] = running.map((r) => {
      // Another instance of it, as the Run window names its tab: "Run (1)".
      const n = seen.get(r.name) ?? 0;
      seen.set(r.name, n + 1);
      const owner = this.store.find(r.key);
      // A member of a compound: its own icon (a compound still starting: the compound's).
      const c = owner?.section === 'compounds' && r.session ? this.configNamed(r) : owner;
      return {
        label: `Stop '${n ? `${r.name} (${n})` : r.name}'`,
        iconPath: c ? this.listIcon(c) : new vscode.ThemeIcon('debug-alt'),
        description: [owner?.section === 'compounds' && owner.name !== r.name ? owner.name : '', r.mode === 'debug' ? 'debugging' : ''].filter(Boolean).join(' · '),
        running: r,
      };
    });
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: 'Stop All', iconPath: new vscode.ThemeIcon('debug-stop', RED), description: process.platform === 'darwin' ? '⌘F2' : 'Ctrl+F2', all: true });
    const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { running?: Running; all?: boolean }>();
    this.stopPick = qp;
    qp.items = items;
    qp.placeholder = 'Stop';
    await new Promise<void>((resolve) => {
      let picked: (typeof items)[number] | undefined;
      qp.onDidAccept(() => {
        picked = qp.selectedItems[0];
        qp.hide();
      });
      qp.onDidHide(() => {
        qp.dispose();
        if (this.stopPick === qp) this.stopPick = undefined;
        if (picked?.all) void this.runner.stopAll();
        else if (picked?.running) void this.runner.stopRunning(picked.running);
        resolve();
      });
      qp.show();
    });
  }

  /** The configuration a session of a compound runs (for its icon). */
  private configNamed(r: Running): RunConfig | undefined {
    const folder = r.session?.workspaceFolder?.uri.fsPath;
    return this.store.configs.find((c) => c.section === 'configurations' && c.name === r.name && (folder === undefined || c.folderPath === folder));
  }

  dispose(): void {
    if (this.fileTimer) clearTimeout(this.fileTimer);
    for (const d of this.disposables) d.dispose();
  }
}

function escape(s: string): string {
  return s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}
