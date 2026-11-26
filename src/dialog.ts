// The Run/Debug Configurations dialog: a modal window listing every configuration with a form for
// the selected one. Saves into .vscode/launch.json.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { collectDebuggers } from './debuggers';
import { detectInWorkspace } from './detect';
import { disk } from './files';
import type { Change, Order } from './launchFile';
import { ModalSize, ModalWindow } from './modal';
import { describeInterpreter, detectAppIn, findInterpreters, resolveInterpreter } from './python';
import type { Runner } from './runner';
import type { DialogConfig, DialogState, FromDialog, Interpreter } from './shared/protocol';
import { validateConfiguration } from './shared/validate';
import { type ConfigStore, configKey, launchUri } from './store';
import { parse } from 'jsonc-parser';

export class ConfigurationsDialog implements vscode.Disposable {
  static readonly viewType = 'jbRunWidget.configurations';
  readonly window: ModalWindow;
  /** Configuration to select when the dialog opens. */
  private initialKey?: string;
  /** Ids sent to the webview → store keys, for this dialog session. */
  private ids = new Map<string, string>();
  private interpreters = new Map<string, Interpreter[]>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly store: ConfigStore,
    private readonly runner: Runner,
  ) {
    this.window = new ModalWindow({
      viewType: ConfigurationsDialog.viewType,
      uri: vscode.Uri.from({ scheme: 'jbrw', path: '/Run Debug Configurations.jbrw-configurations' }),
      size: new ModalSize(ctx.globalState, 'jbRunWidget.dialogSize', { width: 1040, height: 700 }),
      webviewOptions: () => ({ enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')] }),
      html: (webview) => this.html(webview),
      onReady: () => void this.sendState(),
      onMessage: (m) => this.onMessage(m),
      onClose: () => { this.ids.clear(); },
    });
    // A debugger extension installed (from the dialog's Install or anywhere else): its form works now.
    this.disposables.push(vscode.extensions.onDidChange(() => {
      if (this.window.isOpen) void this.sendState();
    }));
  }

  /** Set by show(…, true): the next state asks the dialog to look for configurations in the project. */
  private detectOnOpen = false;

  async show(selectKey?: string, detect = false): Promise<void> {
    this.initialKey = selectKey ?? this.store.selected?.key;
    this.detectOnOpen = detect;
    await this.window.open('Run/Debug Configurations');
  }

  private async sendState(): Promise<void> {
    await this.store.reload();
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => ({ path: f.uri.fsPath, name: f.name }));
    this.ids.clear();
    const running = new Set(this.runner.runningKeys());
    // Temporary configurations (⌃⇧R) aren't in launch.json: they have no place here.
    const configs: DialogConfig[] = this.store.configs.filter((c) => !c.temporary).map((c, i) => {
      const id = `c${i}`;
      this.ids.set(id, c.key);
      return {
        id,
        folderPath: c.folderPath,
        folderName: c.folder?.name ?? 'Workspace',
        section: c.section,
        index: c.index,
        config: c.config,
        kind: c.kind,
        readOnly: c.readOnly,
        allowMultiple: this.store.allowMultiple(c.key),
        running: running.has(c.key),
      };
    });
    const selectedId = [...this.ids].find(([, key]) => key === this.initialKey)?.[0];
    const debuggers = collectDebuggers();
    const scripts: Record<string, string[]> = {};
    for (const f of folders) {
      const file = path.join(f.path, 'package.json');
      const list = await readScripts(file);
      if (list) scripts[file] = list;
    }
    const state: DialogState = {
      type: 'state',
      folders,
      configs,
      selectedId,
      debuggers,
      interpreters: Object.fromEntries(this.interpreters),
      tasks: await this.tasks(),
      scripts,
      brokenFiles: [...this.store.brokenFolders],
      detect: this.detectOnOpen || undefined,
    };
    this.detectOnOpen = false;
    this.window.post(state);
    // Interpreters take a moment (they run `python --version`): send them when ready.
    let changed = false;
    for (const f of folders) {
      if (!this.interpreters.has(f.path)) {
        this.interpreters.set(f.path, await findInterpreters(f.path));
        changed = true;
      }
      // Interpreters the configurations name that weren't found (picked by hand): with labels too.
      const list = this.interpreters.get(f.path)!;
      const named = new Set(configs.filter((c) => c.folderPath === f.path && typeof c.config.python === 'string')
        .map((c) => (c.config.python as string).split('${workspaceFolder}').join(f.path)));
      for (const exe of named) {
        if (list.some((i) => i.path === exe)) continue;
        const described = await describeInterpreter(exe);
        if (described) {
          list.push(described);
          changed = true;
        }
      }
    }
    if (changed) this.window.post({ ...state, detect: undefined, interpreters: Object.fromEntries(this.interpreters) });
  }

  /** Task labels for "Before launch": tasks.json of each folder plus tasks other extensions detect. */
  private async tasks(): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      const labels = new Set<string>();
      try {
        const json = parse(await fs.readFile(path.join(f.uri.fsPath, '.vscode', 'tasks.json'), 'utf8'));
        for (const t of Array.isArray(json?.tasks) ? json.tasks : []) {
          if (typeof t?.label === 'string') labels.add(t.label);
        }
      } catch {
        /* no tasks.json */
      }
      out[f.uri.fsPath] = [...labels];
    }
    try {
      const detected = await Promise.race([
        vscode.tasks.fetchTasks(),
        new Promise<vscode.Task[]>((r) => setTimeout(() => r([]), 1500)),
      ]);
      for (const t of detected) {
        const scope = t.scope && typeof t.scope === 'object' ? (t.scope as vscode.WorkspaceFolder).uri?.fsPath : undefined;
        const label = t.source === 'Workspace' ? t.name : `${t.source}: ${t.name}`;
        for (const [folder, list] of Object.entries(out)) {
          if ((!scope || scope === folder) && !list.includes(label)) list.push(label);
        }
      }
    } catch {
      /* task providers can fail; tasks.json labels are enough */
    }
    return out;
  }

  private async onMessage(m: FromDialog): Promise<void> {
    switch (m.type) {
      case 'save': {
        const byFolder = new Map<string, Change[]>();
        for (const ch of m.changes) {
          const list = byFolder.get(ch.folderPath) ?? [];
          list.push({ section: ch.section, index: ch.index, name: ch.name, config: ch.config });
          byFolder.set(ch.folderPath, list);
        }
        const order = new Map<string, Order>();
        for (const o of m.order ?? []) order.set(o.folderPath, { ...order.get(o.folderPath), [o.section]: o.names });
        await this.store.save(byFolder, order);
        const multiple: Record<string, boolean> = {};
        for (const [id, on] of Object.entries(m.allowMultiple)) {
          const [folderPath, section, name] = id.split('\u0000');
          multiple[configKey(folderPath, section as 'configurations' | 'compounds', name)] = on;
        }
        await this.store.setAllowMultiple(multiple);
        // The selected configuration, by its (possibly new) name.
        const selectedKey = m.selectedId ? this.keyFromSelection(m.selectedId) : undefined;
        if (selectedKey && this.store.find(selectedKey)) await this.store.select(selectedKey);
        if (m.close) {
          this.window.close();
          const c = selectedKey ? this.store.find(selectedKey) : undefined;
          if (m.run && c) await this.runner.start(c, m.run);
        } else {
          this.initialKey = selectedKey;
          await this.sendState();
        }
        break;
      }
      case 'detectApp':
        this.window.post({ type: 'detectedApp', file: m.file, app: await detectAppIn(m.file) });
        break;
      case 'readScripts':
        this.window.post({ type: 'scripts', file: m.file, scripts: await readScripts(m.file) });
        break;
      case 'detect':
        this.window.post({ type: 'detected', folders: await detectInWorkspace() });
        break;
      case 'validate':
        this.window.post({ type: 'validated', id: m.id, ...validateConfiguration(m.kind, m.config, m.folderPath, disk) });
        break;
      case 'browse': {
        const current = m.current && path.isAbsolute(m.current) ? m.current : m.folderPath;
        const interpreter = m.kind === 'interpreter';
        const picked = await vscode.window.showOpenDialog({
          // Both at once is a file-or-folder dialog on macOS; Windows and Linux show a folder dialog then.
          canSelectFiles: m.kind !== 'folder',
          canSelectFolders: m.kind !== 'file',
          canSelectMany: false,
          defaultUri: current ? vscode.Uri.file(current) : undefined,
          ...(interpreter ? { title: 'Python Interpreter or Virtual Environment Folder', openLabel: 'Select' } : {}),
        });
        if (!picked?.[0]) break;
        if (!interpreter) {
          this.window.post({ type: 'browsed', requestId: m.requestId, path: picked[0].fsPath });
          break;
        }
        const exe = await resolveInterpreter(picked[0].fsPath);
        const described = exe ? await describeInterpreter(exe) : undefined;
        if (!exe || !described) {
          this.window.post({ type: 'error', message: `No Python interpreter that runs in ${picked[0].fsPath}` });
          break;
        }
        const list = this.interpreters.get(m.folderPath);
        if (list && !list.some((i) => i.path === exe)) list.push(described);
        this.window.post({ type: 'browsed', requestId: m.requestId, path: exe, interpreter: described });
        break;
      }
      case 'installExtension':
        // The dialog gets the new debugger through vscode.extensions.onDidChange.
        await vscode.commands.executeCommand('workbench.extensions.installExtension', m.id);
        break;
      case 'openLaunchJson': {
        const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.fsPath === m.folderPath);
        if (folder) {
          this.window.close();
          await vscode.window.showTextDocument(launchUri(folder));
        }
        break;
      }
    }
  }

  /** The webview names the selection "folderPath\0section\0name" after saving (ids change on reload). */
  private keyFromSelection(sel: string): string | undefined {
    if (this.ids.has(sel)) return this.ids.get(sel);
    const [folderPath, section, name] = sel.split('\u0000');
    return name !== undefined ? configKey(folderPath, section as 'configurations' | 'compounds', name) : undefined;
  }

  private html(webview: vscode.Webview): string {
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, 'media');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dialog.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'dialog.css'));
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
</head>
<body><div id="app"></div><script nonce="${nonce}" src="${js}"></script></body>
</html>`;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.window.dispose();
  }
}

/** The script names of a package.json; null when there is no such file. */
async function readScripts(file: string): Promise<string[] | null> {
  try {
    const json = parse(await fs.readFile(file, 'utf8'));
    const scripts = json?.scripts;
    return scripts && typeof scripts === 'object' ? Object.keys(scripts) : [];
  } catch {
    return null;
  }
}
