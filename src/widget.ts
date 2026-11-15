// The Run widget: configuration selector, Run, Debug and Stop in the status bar (the title bar, where
// JetBrains has it, is closed to extensions), plus the picker behind it.
import * as vscode from 'vscode';
import type { Runner } from './runner';
import { statusIcon, typeIcon } from './shared/icons';
import { canRun } from './shared/types';
import type { ConfigStore, RunConfig } from './store';

const GREEN = new vscode.ThemeColor('debugIcon.startForeground');
const RED = new vscode.ThemeColor('debugIcon.stopForeground');

/** The icon of a configuration in the status bar: one color there, so a monochrome one (src/shared/icons.ts). */
function kindIcon(c: RunConfig): string {
  return statusIcon(c.kind, String(c.config.type ?? ''), c.config.request === 'attach');
}

type Item = vscode.QuickPickItem & { config?: RunConfig; edit?: boolean };

const runnable = (c: RunConfig) => canRun(c.config, c.section);

/** A configuration picked in the list: to select, to start (`mode`), or to save (a temporary one). */
export interface Picked {
  config: RunConfig;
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
    this.run.color = GREEN;
    this.debug.color = GREEN;
    this.stop.color = RED;
    this.debug.text = '$(debug-alt)';
    this.debug.command = 'jbRunWidget.debug';
    this.stop.text = '$(debug-stop)';
    this.stop.command = 'jbRunWidget.stop';
    this.disposables.push(this.selector, this.run, this.debug, this.stop,
      store.onDidChange(() => this.update()), runner.onDidChange(() => this.update()));
    this.update();
  }

  update(): void {
    const c = this.store.selected;
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.hasConfig', !!c);
    void vscode.commands.executeCommand('setContext', 'jbRunWidget.canRun', !!c && runnable(c));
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
    // Like JetBrains: while it runs, Run becomes Rerun and Stop appears.
    this.run.text = running && mode === 'run' ? '$(debug-rerun)' : '$(play)';
    this.run.tooltip = running && mode === 'run' ? `Rerun '${name}'` : `Run '${name}'`;
    this.run.command = running && mode === 'run' ? 'jbRunWidget.rerun' : 'jbRunWidget.run';
    this.debug.tooltip = running && mode === 'debug' ? `Rerun '${name}' with the debugger` : `Debug '${name}'`;
    this.debug.command = running && mode === 'debug' ? 'jbRunWidget.rerun' : 'jbRunWidget.debug';
    this.debug.text = running && mode === 'debug' ? '$(debug-restart)' : '$(debug-alt)';
    this.stop.tooltip = `Stop '${name}'`;
    for (const i of [this.selector, this.debug]) i.show();
    // Attach configurations are debugged only, as in JetBrains.
    if (runnable(c)) this.run.show();
    else this.run.hide();
    if (running) this.stop.show();
    else this.stop.hide();
  }

  /** The icon of a configuration in the list: its brand icon in color, as in the dialog. */
  private listIcon(c: RunConfig): vscode.Uri | vscode.ThemeIcon {
    const icon = typeIcon(c.kind, String(c.config.type ?? ''), c.config.request === 'attach');
    return 'svg' in icon ? vscode.Uri.joinPath(this.extensionUri, 'resources', 'types', `${icon.svg}.svg`) : new vscode.ThemeIcon(icon.codicon);
  }

  /** For tests: the status bar and the list. */
  snapshot(): { selector: string; items: { label: string; icon?: string }[] } {
    const icon = (i: Item['iconPath']) => (i instanceof vscode.ThemeIcon ? `$(${i.id})` : i instanceof vscode.Uri ? i.path.split('/').slice(-3).join('/') : undefined);
    return { selector: this.selector.text, items: this.items().map((i) => ({ label: i.label, icon: icon(i.iconPath) })) };
  }

  private readonly runBtn = { iconPath: new vscode.ThemeIcon('play', GREEN), tooltip: 'Run' };
  private readonly debugBtn = { iconPath: new vscode.ThemeIcon('debug-alt', GREEN), tooltip: 'Debug' };
  private readonly saveBtn = { iconPath: new vscode.ThemeIcon('save'), tooltip: 'Save Configuration' };

  /** JetBrains' configuration popup: pick to select; the item buttons run or debug right away. */
  async pick(action?: 'run' | 'debug'): Promise<Picked | 'edit' | undefined> {
    const { runBtn, saveBtn } = this;
    const selected = this.store.selected;
    const items = this.items(action);

    const qp = vscode.window.createQuickPick<Item>();
    qp.items = items;
    qp.placeholder = action === 'run' ? 'Run configuration' : action === 'debug' ? 'Debug configuration' : 'Select a run/debug configuration';
    qp.activeItems = items.filter((i) => i.config && i.config === selected);
    return new Promise((resolve) => {
      let result: Picked | 'edit' | undefined;
      qp.onDidAccept(() => {
        const item = qp.selectedItems[0];
        result = item?.edit ? 'edit' : item?.config ? { config: item.config, mode: action } : undefined;
        qp.hide();
      });
      qp.onDidTriggerItemButton((e) => {
        if (e.item.config) result = e.button === saveBtn ? { config: e.item.config, save: true } : { config: e.item.config, mode: e.button === runBtn ? 'run' : 'debug' };
        qp.hide();
      });
      qp.onDidHide(() => {
        qp.dispose();
        resolve(result);
      });
      qp.show();
    });
  }

  private items(action?: 'run' | 'debug'): Item[] {
    const { runBtn, debugBtn, saveBtn } = this;
    const selected = this.store.selected;
    const items: Item[] = [];
    let lastFolder: string | undefined;
    let temporary = false;
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    for (const c of this.store.configs) {
      if ((c.config.presentation as { hidden?: boolean } | undefined)?.hidden) continue;
      // The temporary ones (⌃⇧R) last, as JetBrains lists them.
      if (c.temporary && !temporary) {
        items.push({ label: 'Temporary', kind: vscode.QuickPickItemKind.Separator });
        temporary = true;
      } else if (!c.temporary && multiRoot && c.folderPath !== lastFolder) {
        items.push({ label: c.folder?.name ?? 'Workspace', kind: vscode.QuickPickItemKind.Separator });
        lastFolder = c.folderPath;
      }
      const running = this.runner.isRunning(c);
      items.push({
        label: c.name,
        iconPath: this.listIcon(c),
        description: [c === selected ? 'current' : '', running ? (this.runner.modeOf(c) === 'debug' ? '● debugging' : '● running') : '']
          .filter(Boolean).join(' · '),
        config: c,
        buttons: [...(action ? [] : runnable(c) ? [runBtn, debugBtn] : [debugBtn]), ...(c.temporary ? [saveBtn] : [])],
      });
    }
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: 'Edit Configurations…', iconPath: new vscode.ThemeIcon('gear'), edit: true });
    return items;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}

function escape(s: string): string {
  return s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}
