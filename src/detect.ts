// Scans the workspace folders for what can be run (see src/shared/detect.ts for the rules): finds the
// files the rules look at, reads the ones they need and checks for virtual environments.
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { detectConfigurations, type ProjectFacts } from './shared/detect';
import { norm } from './shared/forms';
import type { DetectedFolder } from './shared/protocol';

/** Folders never looked into: dependencies, environments, build output. */
const SKIP = '**/{node_modules,.git,.venv,venv,env,.tox,site-packages,__pycache__,dist,build,out,target,vendor,.next,.nuxt,.idea,.vscode}/**';
const MAX_SIZE = 512 * 1024;

export async function detectInWorkspace(): Promise<DetectedFolder[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  return Promise.all(folders.map(async (f) => ({ path: f.uri.fsPath, name: f.name, candidates: detectConfigurations(await scanFolder(f)) })));
}

async function scanFolder(folder: vscode.WorkspaceFolder): Promise<ProjectFacts> {
  const find = async (glob: string, max: number) =>
    (await vscode.workspace.findFiles(new vscode.RelativePattern(folder, glob), SKIP, max)).map((u) => norm(u.fsPath));
  const [packages, python, cargo, goMain, pyConfigs, ...others] = await Promise.all([
    find('**/package.json', 300),
    find('**/{main,app,application,asgi,wsgi,server,api,web,service,__init__}.py', 3000),
    find('**/Cargo.toml', 100),
    find('**/main.go', 200),
    find('**/{pyproject.toml,setup.cfg,tox.ini}', 200),
    // Only whether these exist matters.
    find('**/{pnpm-lock.yaml,yarn.lock,package-lock.json}', 300),
    find('**/requirements*.txt', 200),
    find('**/{setup.py,Pipfile,pytest.ini,conftest.py,manage.py}', 300),
    find('**/test_*.py', 1000),
    find('**/*_test.py', 1000),
    find('**/src/main.rs', 200),
    find('**/src/bin/*.rs', 300),
    find('**/src/bin/*/main.rs', 300),
  ]);
  const files: Record<string, string> = {};
  await Promise.all([...packages, ...python, ...cargo, ...goMain, ...pyConfigs].map(async (p) => {
    const text = await readSmall(p);
    if (text !== undefined) files[p] = text;
  }));
  const paths = others.flat();
  // Virtual environments of the Python projects (they are skipped by the search above).
  const root = norm(folder.uri.fsPath);
  const pyDirs = new Set([root, ...[...pyConfigs, ...paths].filter((p) => /\/(pyproject\.toml|requirements[^/]*\.txt|setup\.py|setup\.cfg|Pipfile|manage\.py)$/.test(p))
    .map((p) => p.slice(0, p.lastIndexOf('/')))]);
  const interpreters = [...pyDirs].flatMap((d) => ['.venv', 'venv', 'env'].flatMap((e) => [`${d}/${e}/bin/python`, `${d}/${e}/Scripts/python.exe`]));
  await Promise.all(interpreters.map(async (p) => {
    if (await isFile(p)) paths.push(p);
  }));
  return { folder: root, files, paths };
}

async function readSmall(p: string): Promise<string | undefined> {
  try {
    if ((await fs.stat(p)).size > MAX_SIZE) return undefined;
    return await fs.readFile(p, 'utf8');
  } catch {
    return undefined;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}
