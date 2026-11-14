// A webview as a window above the whole VS Code: a custom editor in VS Code's modal editor part (the
// overlay Settings opens in). Same approach as jb-commit-panel/src/modal.ts.
import * as vscode from 'vscode';
import type { FromDialog, ToDialog } from './shared/protocol';

/** VS Code's MODAL_GROUP editor group id (src/vs/workbench/services/editor/common/editorService.ts). */
const MODAL_GROUP = -4;
/** VS Code's modal frame around the editor: 1px border on each side and the 33px title bar. */
const MODAL_CHROME = { width: 2, height: 35 };
const MIN = { width: 560, height: 380 };

export interface Size {
  width: number;
  height: number;
}

export function errorText(e: unknown): string {
  const err = e as { stderr?: unknown; message?: unknown } | undefined;
  if (typeof err?.stderr === 'string' && err.stderr.trim()) return err.stderr.trim();
  return typeof err?.message === 'string' ? err.message : String(e);
}

function modalEditorsEnabled(): boolean {
  return vscode.workspace.getConfiguration().get<string>('workbench.editor.useModal') !== 'off';
}

/**
 * Opens a custom editor in the modal editor part through the internal "_workbench.openWith" (the
 * public API can't name MODAL_GROUP). Returns false when that fails (another VS Code version).
 */
async function openModalEditor(uri: vscode.Uri, viewType: string, size?: Size): Promise<boolean> {
  const options: Record<string, unknown> = { preserveFocus: false };
  if (size) options.modal = { maximized: false, size };
  try {
    await vscode.commands.executeCommand('_workbench.openWith', uri, viewType, [MODAL_GROUP, options]);
    return true;
  } catch (e) {
    console.warn(`[jb-run-widget] ${viewType} as a modal editor failed, using a tab: ${errorText(e)}`);
    return false;
  }
}

/** The size the window was last left at (the webview reports its size after the user resizes it). */
export class ModalSize {
  constructor(private readonly memento: vscode.Memento, private readonly key: string, private readonly fallback: Size) {}

  get(): Size {
    const saved = this.memento.get<Size>(this.key);
    return saved && saved.width >= MIN.width && saved.height >= MIN.height ? saved : this.fallback;
  }

  async remember(webviewWidth: number, webviewHeight: number): Promise<void> {
    const size = { width: Math.round(webviewWidth + MODAL_CHROME.width), height: Math.round(webviewHeight + MODAL_CHROME.height) };
    const known = this.get();
    if (Math.abs(size.width - known.width) <= 4 && Math.abs(size.height - known.height) <= 4) return;
    if (size.width < MIN.width || size.height < MIN.height) return;
    await this.memento.update(this.key, size);
  }
}

export interface ModalWindowOptions {
  viewType: string;
  uri: vscode.Uri;
  size: ModalSize;
  webviewOptions(): vscode.WebviewOptions;
  html(webview: vscode.Webview): string;
  onReady(): void;
  onMessage(m: FromDialog): void | Promise<void>;
  onClose(): void;
}

export class ModalWindow implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private ready = false;
  private modal = false;
  private requested = false;
  private title = '';

  constructor(private readonly o: ModalWindowOptions) {}

  readonly provider: vscode.CustomReadonlyEditorProvider = {
    openCustomDocument: (uri) => ({ uri, dispose: () => {} }),
    resolveCustomEditor: (_document, panel) => {
      const requested = this.requested;
      this.requested = false;
      if (!requested) {
        panel.dispose(); // restored by VS Code after a reload, with nothing to show
        return;
      }
      this.attach(panel, modalEditorsEnabled());
    },
  };

  get isOpen(): boolean {
    return !!this.panel;
  }

  async open(title: string): Promise<void> {
    this.title = title;
    if (this.panel) {
      this.panel.title = title;
      if (this.ready) this.o.onReady();
      if (this.modal) await openModalEditor(this.o.uri, this.o.viewType);
      else this.panel.reveal(undefined, false);
      return;
    }
    this.requested = true;
    if (await openModalEditor(this.o.uri, this.o.viewType, this.o.size.get())) return;
    this.requested = false;
    const panel = vscode.window.createWebviewPanel(this.o.viewType, title,
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { ...this.o.webviewOptions(), retainContextWhenHidden: true });
    this.attach(panel, false);
  }

  post(m: ToDialog): void {
    if (this.panel && this.ready) void this.panel.webview.postMessage(m);
  }

  webviewUri(file: vscode.Uri): string {
    return this.panel?.webview.asWebviewUri(file).toString() ?? file.toString();
  }

  close(): void {
    this.panel?.dispose();
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private attach(panel: vscode.WebviewPanel, modal: boolean): void {
    if (this.panel && this.panel !== panel) this.panel.dispose();
    this.panel = panel;
    this.modal = modal;
    this.ready = false;
    panel.title = this.title;
    panel.webview.options = this.o.webviewOptions();
    const subscription = panel.webview.onDidReceiveMessage(async (m: FromDialog) => {
      if (panel !== this.panel) return;
      try {
        if (m.type === 'ready') {
          this.ready = true;
          this.o.onReady();
        } else if (m.type === 'cancel') {
          panel.dispose();
        } else if (m.type === 'dialogSize') {
          if (this.modal) await this.o.size.remember(m.width, m.height);
        } else {
          await this.o.onMessage(m);
        }
      } catch (e) {
        this.post({ type: 'error', message: errorText(e) });
        void vscode.window.showErrorMessage(errorText(e));
      }
    });
    panel.onDidDispose(() => {
      subscription.dispose();
      if (this.panel !== panel) return;
      this.panel = undefined;
      this.ready = false;
      this.o.onClose();
    });
    panel.webview.html = this.o.html(panel.webview);
  }
}
