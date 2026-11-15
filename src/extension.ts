import * as vscode from 'vscode';
import { detectInWorkspace } from './detect';
import { Consoles } from './consoles';
import { type ContextTarget, EntryLens, runContext } from './context';
import { ConfigurationsDialog } from './dialog';
import { JetBrainsImport } from './jetbrains';
import { type Mode, Runner } from './runner';
import { ConfigStore, type RunConfig } from './store';
import { RunWidget } from './widget';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const store = new ConfigStore(ctx.workspaceState);
  const runner = new Runner(store);
  const widget = new RunWidget(store, runner, ctx.extensionUri);
  const dialog = new ConfigurationsDialog(ctx, store, runner);
  const jetbrains = new JetBrainsImport(store, ctx.workspaceState);
  const consoles = new Consoles(ctx, store);
  runner.consoles = consoles;
  consoles.restart = (c, mode, tab) => runner.start(c, mode, tab);
  runner.edit = (c) => dialog.show(c.key);
  const lens = new EntryLens();
  const cmd = (id: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(id, fn);

  /** `name`: a configuration to select first (a keybinding's "args"); editor title buttons pass a URI instead. */
  const startSelected = async (mode: Mode, name?: unknown) => {
    if (typeof name === 'string') {
      const named = store.configs.find((c) => c.name === name);
      if (!named) return void vscode.window.showErrorMessage(`No run/debug configuration named '${name}'`);
      await store.select(named);
    }
    const c = store.selected;
    if (!c) return dialog.show();
    await runner.start(c, mode);
  };
  const choose = async (mode?: Mode) => {
    const picked = await widget.pick(mode);
    if (picked === 'edit') return dialog.show();
    if (!picked) return;
    if (picked.save) return saveTemporary(picked.config);
    await store.select(picked.config);
    if (picked.mode) await runner.start(picked.config, picked.mode);
  };

  /** A temporary configuration (⌃⇧R) into launch.json, staying selected. */
  const saveTemporary = async (c: RunConfig | undefined) => {
    const saved = c?.temporary ? await store.saveTemporary(c) : undefined;
    if (saved) await store.select(saved);
  };

  ctx.subscriptions.push(
    store, runner, widget, dialog, jetbrains, consoles, lens,
    // For tests: what the Run and Debug windows show (not in the command palette).
    cmd('jbRunWidget._windows', () => consoles.snapshot()),
    cmd('jbRunWidget._widget', () => widget.snapshot()),
    cmd('jbRunWidget._muted', () => consoles.muted),
    vscode.window.registerCustomEditorProvider(ConfigurationsDialog.viewType, dialog.window.provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    cmd('jbRunWidget.run', (name?: unknown) => startSelected('run', name)),
    cmd('jbRunWidget.debug', (name?: unknown) => startSelected('debug', name)),
    cmd('jbRunWidget.rerun', async () => {
      const c = store.selected;
      if (c) await runner.rerun(c);
    }),
    cmd('jbRunWidget.stop', async () => {
      const c = store.selected;
      if (c && runner.isRunning(c)) await runner.stop(c);
      else if (runner.anyRunning) await runner.stopAll();
    }),
    cmd('jbRunWidget.select', () => choose()),
    cmd('jbRunWidget.runChoose', () => choose('run')),
    cmd('jbRunWidget.debugChoose', () => choose('debug')),
    cmd('jbRunWidget.editConfigurations', () => dialog.show()),
    // ⌃⇧R / ⌃⇧D: what the caret is on; "▷ Run | Debug" above a line passes the file and the line.
    cmd('jbRunWidget.runContext', (at?: ContextTarget) => runContext(store, runner, 'run', at)),
    cmd('jbRunWidget.debugContext', (at?: ContextTarget) => runContext(store, runner, 'debug', at)),
    cmd('jbRunWidget.saveTemporary', () => saveTemporary(store.selected)),
    vscode.languages.registerCodeLensProvider([{ scheme: 'file', language: 'python' }, { scheme: 'file', language: 'go' }], lens),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('jbRunWidget.codeLens')) lens.refresh();
    }),
    // Opens the dialog on what was found; also returns it (for tests and other extensions).
    cmd('jbRunWidget.findConfigurations', async () => {
      await dialog.show(undefined, true);
      return detectInWorkspace();
    }),
  );
  await store.reload();
  // The configurations of JetBrains IDEs come over by themselves.
  void jetbrains.run();
}

export function deactivate(): void {}
