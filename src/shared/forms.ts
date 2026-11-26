// Mapping between JetBrains-style forms and launch.json entries. Pure code (no `vscode`, no DOM):
// used by the dialog webview and tested in Node.

export type LaunchConfig = Record<string, unknown> & { name?: string; type?: string; request?: string };

export const PYTHON_TYPES = ['debugpy', 'python'];
export const WORKSPACE = '${workspaceFolder}';

// ---------------------------------------------------------------- command-line arguments

/** Splits a command line like a POSIX shell does (quotes and backslashes), without expansion. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && (s[i + 1] === '"' || s[i + 1] === '\\')) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (ch === '\\' && i + 1 < s.length) {
      cur += s[++i];
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) out.push(cur);
      cur = '';
      inToken = false;
    } else {
      cur += ch;
      inToken = true;
    }
  }
  if (inToken) out.push(cur);
  return out;
}

/** The reverse of splitArgs: quotes arguments that need it. */
export function joinArgs(args: unknown): string {
  if (typeof args === 'string') return args;
  return argList(args)
    .map((a) => (a === '' ? '""' : /[\s"'\\]/.test(a) ? `"${a.replace(/(["\\])/g, '\\$1')}"` : a))
    .join(' ');
}

export function argList(args: unknown): string[] {
  if (Array.isArray(args)) return args.map(String);
  if (typeof args === 'string') return splitArgs(args);
  return [];
}

// ---------------------------------------------------------------- paths

export const norm = (p: string) => p.replace(/\\/g, '/');

/** `${workspaceFolder}/app.py` → `/Users/me/project/app.py` (for showing in the form). */
export function expandPath(p: unknown, folder: string): string {
  if (typeof p !== 'string' || !p) return '';
  return norm(p.split(WORKSPACE).join(folder));
}

/** `/Users/me/project/app.py` → `${workspaceFolder}/app.py` (for storing, so the config stays portable). */
export function storePath(p: string, folder: string): string {
  const path = norm(p.trim());
  const root = norm(folder).replace(/\/$/, '');
  if (!path || !root) return path;
  if (path === root) return WORKSPACE;
  if (path.startsWith(root + '/')) return WORKSPACE + path.slice(root.length);
  return path;
}

/** `file` relative to `base` ("app/main.py"), or null when it isn't inside it. */
export function relative(file: string, base: string): string | null {
  const b = norm(base).replace(/\/$/, '');
  const f = norm(file);
  return f.startsWith(b + '/') ? f.slice(b.length + 1) : null;
}

export const dirOf = (p: string) => norm(p).replace(/\/[^/]*$/, '') || '/';

export const baseName = (p: string) => norm(p).replace(/\/+$/, '').replace(/^.*\//, '');

/** A path as given, or resolved against `base` when it is relative. */
export function absolute(p: string, base: string): string {
  if (!p) return p;
  return p.startsWith('/') || /^[A-Za-z]:\//.test(p) ? p : `${base.replace(/\/$/, '')}/${p.replace(/^\.\//, '')}`;
}

// ---------------------------------------------------------------- environment

export type EnvRow = [string, string];

export function envRows(env: unknown): EnvRow[] {
  if (!env || typeof env !== 'object') return [];
  return Object.entries(env as Record<string, unknown>).map(([k, v]) => [k, v == null ? '' : String(v)]);
}

export function envObject(rows: EnvRow[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [k, v] of rows) if (k.trim()) out[k.trim()] = v;
  return Object.keys(out).length ? out : undefined;
}

// ---------------------------------------------------------------- Python (shared by Python and FastAPI)

export type ConsoleKind = 'integratedTerminal' | 'internalConsole' | 'externalTerminal';

export interface PythonCommon {
  /** Interpreter path as shown (absolute); empty: the default interpreter. */
  python: string;
  interpreterOptions: string;
  /** Working directory as shown (absolute); empty: not set. */
  cwd: string;
  env: EnvRow[];
  envFile: string;
  justMyCode: boolean;
  /** "Add content roots to PYTHONPATH": ${workspaceFolder} is on PYTHONPATH. */
  contentRoots: boolean;
  console: ConsoleKind;
}

const pathSep = (value: string) => (value.includes(';') && !value.includes(':') ? ';' : ':');

export function commonFromConfig(c: LaunchConfig, folder: string): PythonCommon {
  const rows = envRows(c.env);
  let contentRoots = false;
  const out: EnvRow[] = [];
  for (const [k, v] of rows) {
    if (k === 'PYTHONPATH') {
      const parts = v.split(pathSep(v));
      const rest = parts.filter((p) => p !== WORKSPACE);
      contentRoots = rest.length < parts.length;
      if (rest.length) out.push([k, rest.join(pathSep(v))]);
    } else {
      out.push([k, v]);
    }
  }
  return {
    python: expandPath(c.python, folder),
    interpreterOptions: joinArgs(c.pythonArgs),
    cwd: expandPath(c.cwd, folder),
    env: out,
    envFile: expandPath(c.envFile, folder),
    justMyCode: c.justMyCode !== false,
    contentRoots,
    console: (['integratedTerminal', 'internalConsole', 'externalTerminal'].includes(String(c.console))
      ? c.console : 'integratedTerminal') as ConsoleKind,
  };
}

/** Sets a property, or removes it when the value is empty. */
export function set(c: LaunchConfig, key: string, value: unknown): void {
  if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete c[key];
  else c[key] = value;
}

export function commonToConfig(base: LaunchConfig, f: PythonCommon, folder: string): LaunchConfig {
  const c: LaunchConfig = { ...base };
  set(c, 'python', f.python ? storePath(f.python, folder) : undefined);
  set(c, 'pythonArgs', splitArgs(f.interpreterOptions));
  set(c, 'cwd', f.cwd ? storePath(f.cwd, folder) : undefined);
  set(c, 'envFile', f.envFile ? storePath(f.envFile, folder) : undefined);

  const rows: EnvRow[] = f.env.map(([k, v]) => [k, v]);
  if (f.contentRoots) {
    const i = rows.findIndex(([k]) => k === 'PYTHONPATH');
    if (i < 0) rows.push(['PYTHONPATH', WORKSPACE]);
    else rows[i] = ['PYTHONPATH', `${WORKSPACE}${pathSep(rows[i][1])}${rows[i][1]}`];
  }
  set(c, 'env', envObject(rows));

  // Keep explicit values; write defaults only when they were there before.
  if (base.justMyCode !== undefined || !f.justMyCode) c.justMyCode = f.justMyCode;
  if (base.console !== undefined || f.console !== 'integratedTerminal') c.console = f.console;
  return c;
}

// ---------------------------------------------------------------- Python script / module

export interface PythonForm {
  target: 'script' | 'module';
  /** Script path as shown (absolute). */
  script: string;
  module: string;
  parameters: string;
}

export function pythonFromConfig(c: LaunchConfig, folder: string): PythonForm {
  const module = typeof c.module === 'string' ? c.module : '';
  return {
    target: module && !c.program ? 'module' : 'script',
    script: expandPath(c.program, folder),
    module,
    parameters: joinArgs(c.args),
  };
}

export function pythonToConfig(base: LaunchConfig, f: PythonForm, folder: string): LaunchConfig {
  const c: LaunchConfig = { ...base };
  if (f.target === 'module') {
    delete c.program;
    set(c, 'module', f.module.trim());
  } else {
    delete c.module;
    set(c, 'program', f.script ? storePath(f.script, folder) : undefined);
  }
  set(c, 'args', splitArgs(f.parameters));
  return c;
}

// ---------------------------------------------------------------- FastAPI

export type FastApiServer = 'uvicorn' | 'hypercorn' | 'dev';

export interface FastApiForm {
  /** Application file as shown (absolute). */
  appFile: string;
  /** Empty: detect automatically. */
  appName: string;
  server: FastApiServer;
  runOptions: string;
}

/**
 * `detectedApp`: the FastAPI instance found in the file. An app name equal to it is shown as
 * "detect automatically", like JetBrains does.
 */
export function fastApiFromConfig(c: LaunchConfig, folder: string, detectedApp?: (file: string) => string | undefined): FastApiForm {
  const args = argList(c.args);
  const base = expandPath(c.cwd, folder) || folder;
  if (c.module === 'fastapi') {
    const rest = args.slice(1);
    let appFile = '';
    if (rest[0] && !rest[0].startsWith('-')) appFile = absolute(expandPath(rest.shift(), folder), base);
    let appName = '';
    const i = rest.indexOf('--app');
    if (i >= 0 && rest[i + 1]) {
      appName = rest[i + 1];
      rest.splice(i, 2);
    }
    if (appName && appFile && detectedApp?.(appFile) === appName) appName = '';
    return { appFile, appName, server: 'dev', runOptions: joinArgs(rest) };
  }
  const server: FastApiServer = c.module === 'hypercorn' ? 'hypercorn' : 'uvicorn';
  const rest = [...args];
  let appFile = '';
  let appName = '';
  if (rest[0] && !rest[0].startsWith('-') && rest[0].includes(':')) {
    const target = rest.shift()!;
    const colon = target.lastIndexOf(':');
    const mod = target.slice(0, colon);
    appName = target.slice(colon + 1);
    let dir = base;
    const appDir = rest.indexOf('--app-dir');
    if (appDir >= 0 && rest[appDir + 1]) {
      dir = absolute(expandPath(rest[appDir + 1], folder), base);
      rest.splice(appDir, 2);
    }
    appFile = `${dir.replace(/\/$/, '')}/${mod.replace(/\./g, '/')}.py`;
    if (appName && detectedApp?.(appFile) === appName) appName = '';
  }
  return { appFile, appName, server, runOptions: joinArgs(rest) };
}

export function fastApiToConfig(base: LaunchConfig, f: FastApiForm, folder: string, detectedApp?: string): LaunchConfig {
  const c: LaunchConfig = { ...base };
  delete c.program;
  if (!PYTHON_TYPES.includes(String(c.type))) c.type = 'debugpy';
  c.request = 'launch';
  const options = splitArgs(f.runOptions);
  const app = f.appName.trim() || detectedApp || 'app';
  const baseDir = expandPath(c.cwd, folder) || folder;
  const file = norm(f.appFile.trim());

  if (f.server === 'dev') {
    c.module = 'fastapi';
    const path = file ? relative(file, baseDir) ?? storePath(file, folder) : '';
    c.args = ['dev', ...(path ? [path] : []), ...(f.appName.trim() ? ['--app', f.appName.trim()] : []), ...options];
    return c;
  }
  c.module = f.server;
  let target = '';
  const extra: string[] = [];
  if (file) {
    const rel = relative(file, baseDir);
    const modulePath = (rel ?? file.slice(file.lastIndexOf('/') + 1)).replace(/\.py$/, '').replace(/\//g, '.');
    target = `${modulePath}:${app}`;
    // Outside the working directory: uvicorn can still import it with --app-dir.
    if (rel === null && f.server === 'uvicorn') extra.push('--app-dir', storePath(dirOf(file), folder));
  }
  c.args = [...(target ? [target] : []), ...extra, ...options];
  return c;
}

/** Finds `app = FastAPI(...)` (or an annotated assignment) in Python source. */
export function detectFastApiApp(source: string): string | undefined {
  const m = /^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(?:fastapi\.)?FastAPI\s*\(/m.exec(source);
  return m?.[1];
}

// ---------------------------------------------------------------- new configurations

export function newFastApiConfig(name: string): LaunchConfig {
  return { name, type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['main:app', '--reload'], jinja: true };
}

export function newPythonConfig(name: string): LaunchConfig {
  return { name, type: 'debugpy', request: 'launch', program: '${file}', console: 'integratedTerminal' };
}

/** A name not used yet in `taken`: "Unnamed", "Unnamed (1)", … */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let i = 1; ; i++) if (!names.has(`${base} (${i})`)) return `${base} (${i})`;
}

// ---------------------------------------------------------------- folders

/**
 * The folder of a configuration, as JetBrains IDEs have them: `presentation.group` of launch.json, which
 * VS Code's own list of configurations groups by too. '' when it isn't in one.
 */
export function groupName(c: LaunchConfig): string {
  const p = c.presentation as { group?: unknown } | undefined;
  return p && typeof p === 'object' && typeof p.group === 'string' ? p.group : '';
}

/** The configuration in another folder ('' for none); the rest of `presentation` (order, hidden) stays. */
export function withGroup(c: LaunchConfig, group: string): LaunchConfig {
  const before = c.presentation;
  const p: Record<string, unknown> = before && typeof before === 'object' && !Array.isArray(before) ? { ...(before as Record<string, unknown>) } : {};
  if (group) p.group = group;
  else delete p.group;
  const out: LaunchConfig = { ...c };
  if (Object.keys(p).length) out.presentation = p;
  else delete out.presentation;
  return out;
}
