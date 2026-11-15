// Python helpers for the dialog: interpreters of a project and the FastAPI app in a file.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectFastApiApp } from './shared/forms';
import type { Interpreter } from './shared/protocol';

const VENV_DIRS = ['venv', '.venv', 'env', '.env', 'virtualenv'];
const BIN = process.platform === 'win32' ? path.join('Scripts', 'python.exe') : path.join('bin', 'python');

function pythonVersion(exe: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(exe, ['--version'], { timeout: 3000 }, (err, stdout, stderr) => {
      const m = /Python (\d+\.\d+(?:\.\d+)?)/.exec(`${stdout}${stderr}`);
      resolve(err ? undefined : m?.[1]);
    });
  });
}

function tilde(p: string): string {
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

/** A JetBrains-like label ("Python 3.11 virtualenv at ~/x/venv") for an interpreter that runs. */
export async function describeInterpreter(exe: string): Promise<Interpreter | undefined> {
  if (!(await exists(exe))) return undefined;
  const version = await pythonVersion(exe);
  if (!version) return undefined;
  const short = version.split('.').slice(0, 2).join('.');
  // A virtual environment has pyvenv.cfg next to its bin (Scripts) folder.
  const env = path.dirname(path.dirname(exe));
  const label = (await exists(path.join(env, 'pyvenv.cfg'))) ? `Python ${short} virtualenv at ${tilde(env)}` : `Python ${short} interpreter at ${tilde(exe)}`;
  return { path: exe, version, label };
}

/** The interpreter of a picked file, or of a picked virtual environment folder (or its bin). */
export async function resolveInterpreter(picked: string): Promise<string | undefined> {
  if (await isFile(picked)) return picked;
  for (const rel of [BIN, path.join('bin', 'python3'), path.join('Scripts', 'python.exe'), 'python', 'python3', 'python.exe']) {
    const exe = path.join(picked, rel);
    if (await isFile(exe)) return exe;
  }
  return undefined;
}

/** Folders whose own folders are not projects. */
const NOT_PROJECTS = new Set(['node_modules', '.git', ...VENV_DIRS]);

/**
 * Virtual environments of the folder and of the projects in it (backend/.venv…), the active one, then
 * the pythons on PATH.
 */
export async function findInterpreters(folderPath: string): Promise<Interpreter[]> {
  let subfolders: string[] = [];
  try {
    subfolders = (await fs.readdir(folderPath, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !NOT_PROJECTS.has(e.name)).slice(0, 200).map((e) => path.join(folderPath, e.name));
  } catch {
    /* not readable: the folder's own environments only */
  }
  const candidates = [
    ...[folderPath, ...subfolders].flatMap((dir) => VENV_DIRS.map((v) => path.join(dir, v, BIN))),
    ...(process.env.VIRTUAL_ENV ? [path.join(process.env.VIRTUAL_ENV, BIN)] : []),
    ...(process.platform === 'win32' ? ['python.exe'] : ['python3', 'python'])
      .flatMap((name) => (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name))),
  ];
  const unique = [...new Set(candidates)];
  const found = await Promise.all(unique.map((exe) => describeInterpreter(exe)));
  return found.filter((i): i is Interpreter => !!i);
}

export async function detectAppIn(file: string): Promise<string | null> {
  try {
    return detectFastApiApp(await fs.readFile(file, 'utf8')) ?? null;
  } catch {
    return null;
  }
}
