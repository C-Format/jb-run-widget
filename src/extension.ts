import * as vscode from 'vscode';
import { detectInWorkspace } from './detect';
import { Consoles } from './consoles';
import { ConfigurationsDialog } from './dialog';
import { JetBrainsImport } from './jetbrains';
import { type Mode, Runner } from './runner';
import { ConfigStore } from './store';
import { RunWidget } from './widget';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const store = new ConfigStore(ctx.workspaceState);
  const runner = new Runner(store);
  const widget = new RunWidget(store, runner);
  const dialog = new ConfigurationsDialog(ctx, store, runner);
  const jetbrains = new JetBrainsImport(store, ctx.workspaceState);
  const consoles = new Consoles(ctx, store);
  runner.consoles = consoles;
  consoles.restart = (c, mode, tab) => runner.start(c, mode, tab);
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
    await store.select(picked.config);
    if (picked.mode) await runner.start(picked.config, picked.mode);
  };

  ctx.subscriptions.push(
    store, runner, widget, dialog, jetbrains, consoles,
    // For tests: what the Run and Debug windows show (not in the command palette).
    cmd('jbRunWidget._windows', () => consoles.snapshot()),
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
