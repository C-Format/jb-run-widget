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

/** Virtual environments inside the folder (JetBrains-like labels), then pythons on PATH. */
export async function findInterpreters(folderPath: string): Promise<Interpreter[]> {
  const out: Interpreter[] = [];
  const seen = new Set<string>();
  const add = async (exe: string, kind: string) => {
    if (seen.has(exe) || !(await exists(exe))) return;
    seen.add(exe);
    const version = await pythonVersion(exe);
    if (!version) return;
    const short = version.split('.').slice(0, 2).join('.');
    const where = kind === 'virtualenv' ? path.dirname(path.dirname(exe)) : exe;
    out.push({ path: exe, version, label: `Python ${short} ${kind} at ${tilde(where)}` });
  };
  for (const dir of VENV_DIRS) await add(path.join(folderPath, dir, BIN), 'virtualenv');
  if (process.env.VIRTUAL_ENV) await add(path.join(process.env.VIRTUAL_ENV, BIN), 'virtualenv');
  for (const name of process.platform === 'win32' ? ['python.exe'] : ['python3', 'python']) {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
      if (dir) await add(path.join(dir, name), 'interpreter');
    }
  }
  return out;
}

export async function detectAppIn(file: string): Promise<string | null> {
  try {
    return detectFastApiApp(await fs.readFile(file, 'utf8')) ?? null;
  } catch {
    return null;
  }
}
