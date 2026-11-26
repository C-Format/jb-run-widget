// ⌃⇧R and ⌃⇧D, as in JetBrains IDEs: run or debug what the caret is on (src/shared/context.ts). A
// configuration of launch.json that runs the same is used; otherwise a temporary one is made. Plus
// "▷ Run | Debug" above Python's `if __name__ == "__main__":` and Go's `func main()`.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Mode, Runner } from './runner';
import { contextConfiguration, type ContextFacts, type ContextRun, entryPoints } from './shared/context';
import { sameRun, tomlSections, tomlString } from './shared/detect';
import { norm } from './shared/forms';
import { canRun, typeDef } from './shared/types';
import type { ConfigStore, RunConfig } from './store';

/** Where to run: a file and a line (from "▷ Run" above a line), else the active editor and its caret. */
export interface ContextTarget {
  uri?: string;
  line?: number;
}

/** What runs for a file: the configuration made for it, and the one that already runs the same (launch.json's, or a temporary one). */
export interface FileRun {
  doc: vscode.TextDocument;
  folder?: vscode.WorkspaceFolder;
  run?: ContextRun;
  existing?: RunConfig;
}

/** `line` undefined: the whole file (Current File), as if the caret were above everything in it. */
export async function fileRun(store: ConfigStore, doc: vscode.TextDocument, line?: number): Promise<FileRun> {
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
  const facts: ContextFacts = {
    file: norm(doc.uri.fsPath), text: doc.getText(), line: line ?? -1, folder: norm(folder?.uri.fsPath ?? ''),
    cargo: /\.rs$/.test(doc.uri.fsPath) ? await cargoPackageOf(doc.uri.fsPath, folder) : undefined,
  };
  const run = contextConfiguration(facts);
  if (!run) return { doc, folder };
  // A configuration of launch.json that runs the same: that one, as JetBrains does.
  const folderPath = folder?.uri.fsPath ?? '';
  const existing = store.configs.find((c) => !c.temporary && c.folderPath === folderPath && sameRun(c.kind, c.config, run.kind, run.config, folderPath))
    ?? store.findTemporary(folder, run.config);
  return { doc, folder, run, existing };
}

/** The file of the editor, for Current File. */
export function editorFile(): vscode.TextDocument | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  return doc?.uri.scheme === 'file' ? doc : undefined;
}

/** Whether a file run can start without the debugger (configurations that attach can't). */
export const runnableFile = (r: FileRun | undefined) => !!r?.run && canRun(r.run.config);

/**
 * ⌃⇧R / ⌃⇧D, and Run / Debug of Current File (`wholeFile`, the selection stays Current File): the
 * configuration for the file runs, selected in the widget.
 */
export async function runContext(store: ConfigStore, runner: Runner, mode: Mode, at?: ContextTarget, wholeFile = false): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const doc = at?.uri ? await vscode.workspace.openTextDocument(vscode.Uri.parse(at.uri)) : editor?.document;
  if (!doc || doc.uri.scheme !== 'file') {
    void vscode.window.showInformationMessage(wholeFile ? 'Current File: open a file to run.' : 'Open the file to run.');
    return;
  }
  const line = wholeFile ? undefined : at?.line ?? (editor?.document === doc ? editor.selection.active.line : 0);
  const { run, folder, existing } = await fileRun(store, doc, line);
  if (!run) {
    void vscode.window.showInformationMessage(`Nothing to run in ${path.basename(doc.uri.fsPath)}.`);
    return;
  }
  const def = typeDef(run.kind);
  if (def?.extension && !vscode.debug.activeDebugSession && !(await hasDebugger(def.debugType))) {
    const choice = await vscode.window.showWarningMessage(`${def.label} configurations need the ${def.extension.name} extension.`, 'Install');
    if (choice === 'Install') await vscode.commands.executeCommand('workbench.extensions.installExtension', def.extension.id);
    return;
  }
  // (A temporary one again becomes the latest.)
  const c = existing && !existing.temporary ? existing : store.addTemporary(folder, run.config, run.kind);
  if (!wholeFile) await store.select(c);
  await runner.start(c, mode);
}

async function hasDebugger(type: string): Promise<boolean> {
  return vscode.extensions.all.some((e) => (e.packageJSON?.contributes?.debuggers ?? []).some((d: { type?: string }) => d.type === type));
}

/** The nearest Cargo package above the file (up to the workspace folder), and whether the folder's Cargo.toml is a workspace. */
async function cargoPackageOf(file: string, folder: vscode.WorkspaceFolder | undefined): Promise<ContextFacts['cargo']> {
  const root = folder?.uri.fsPath;
  const read = (p: string) => fs.readFile(p, 'utf8').catch(() => undefined);
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const toml = await read(path.join(dir, 'Cargo.toml'));
    const name = toml === undefined ? undefined : tomlString(tomlSections(toml).find((s) => s.header === '[package]')?.body, 'name');
    if (name) {
      const rootToml = root && dir !== root ? await read(path.join(root, 'Cargo.toml')) : undefined;
      return { dir: norm(dir), name, member: !!rootToml && tomlSections(rootToml).some((s) => s.header === '[workspace]') };
    }
    if (dir === root || path.dirname(dir) === dir) return undefined;
  }
}

/** "▷ Run 'name' | Debug" above the lines that start a program. */
export class EntryLens implements vscode.CodeLensProvider {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;

  refresh(): void {
    this.emitter.fire();
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (doc.uri.scheme !== 'file' || !vscode.workspace.getConfiguration('jbRunWidget').get<boolean>('codeLens', true)) return [];
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    const text = doc.getText();
    return entryPoints(doc.uri.fsPath, text).flatMap((line) => {
      const run = contextConfiguration({ file: norm(doc.uri.fsPath), text, line, folder: norm(folder?.uri.fsPath ?? '') });
      if (!run) return [];
      const range = new vscode.Range(line, 0, line, 0);
      const at: ContextTarget = { uri: doc.uri.toString(), line };
      return [
        new vscode.CodeLens(range, { title: `$(play) Run '${run.name}'`, command: 'jbRunWidget.runContext', arguments: [at] }),
        new vscode.CodeLens(range, { title: '$(debug-alt) Debug', command: 'jbRunWidget.debugContext', arguments: [at] }),
      ];
    });
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
