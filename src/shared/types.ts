// Run/debug configuration types, JetBrains-style: how each one is recognized in launch.json, what a
// new one looks like, and its form (the fields, and how they map to the launch.json entry and back).
// Every type is an ordinary launch.json entry of an existing debugger (debugpy, js-debug, CodeLLDB, Go,
// Java), so VS Code's own Run and Debug view runs it too.
// Pure code (no `vscode`, no DOM): used by the extension, the dialog webview and the tests.
import {
  absolute, argList, baseName, commonFromConfig, commonToConfig, type ConsoleKind, dirOf, type EnvRow, envObject, envRows,
  expandPath, type FastApiServer, fastApiFromConfig, fastApiToConfig, joinArgs, type LaunchConfig, newFastApiConfig,
  newPythonConfig, PYTHON_TYPES, pythonFromConfig, pythonToConfig, relative, set, splitArgs, storePath, WORKSPACE,
} from './forms';

export type Kind =
  | 'python' | 'fastapi' | 'django' | 'flask' | 'pytest' | 'pyremote'
  | 'node' | 'npm' | 'browser' | 'nodeattach'
  | 'cargo' | 'gobuild' | 'gotest' | 'java' | 'jvmremote'
  | 'compound' | 'other';

export type Value = string | boolean | EnvRow[];
export type Values = Record<string, Value>;

/** What a form knows besides the configuration itself. */
export interface Ctx {
  /** The workspace folder of the configuration (absolute). */
  folder: string;
  /** The FastAPI instance found in a file, for "detect automatically". */
  detectedApp?: (file: string) => string | undefined;
  /** Script names of a package.json, when known. */
  scripts?: (packageJson: string) => string[] | undefined;
}

export type FieldType = 'text' | 'file' | 'folder' | 'path' | 'combo' | 'select' | 'radio' | 'check' | 'table' | 'python' | 'static';

export interface Field {
  id: string;
  type: FieldType;
  /** The label on the left; for a checkbox, its text. */
  label: string;
  /** A select in place of the label that switches between fields, like JetBrains' "Script path ▾". */
  labelSelect?: { id: string; options: [string, string][] };
  /** Choices of a select or radio group; suggestions of a combo. */
  options?: [string, string][];
  /** More combo suggestions, computed. */
  suggest?: (v: Values, ctx: Ctx) => string[];
  placeholder?: string | ((v: Values, ctx: Ctx) => string);
  /** A line under the control; `code` goes in backticks. */
  hint?: string | ((v: Values) => string);
  title?: string;
  mono?: boolean;
  /** Shown only when this holds. */
  when?: (v: Values) => boolean;
  /** Another value shows other fields: the form is rebuilt. */
  rerender?: boolean;
  /** The text of a 'static' field. */
  text?: (v: Values) => string;
  /** 'table': column placeholders, the sign between the columns and the "add" link. */
  table?: { key: string; value: string; sep: string; add: string };
}

export interface Section {
  key: string;
  /** Title of a collapsible section; none for the main fields. */
  title?: string;
  fields: Field[];
}

export type Lang = 'Python' | 'JavaScript' | 'Rust' | 'Go' | 'Java';

export interface TypeDef {
  kind: Kind;
  label: string;
  lang: Lang;
  /** The debugger that runs it: an installed extension has to contribute this type. */
  debugType: string;
  /** The extension to install when nothing contributes `debugType` (null: built into VS Code). */
  extension: { id: string; name: string } | null;
  /** Attaches to a process that is already running: it can be debugged, not run. */
  attach?: boolean;
  match(c: LaunchConfig): boolean;
  create(name: string, ctx: Ctx): LaunchConfig;
  sections: Section[];
  read(c: LaunchConfig, ctx: Ctx): Values;
  write(base: LaunchConfig, v: Values, ctx: Ctx): LaunchConfig;
}

// ---------------------------------------------------------------- helpers

const str = (v: Values, id: string) => (typeof v[id] === 'string' ? (v[id] as string) : '');
const bool = (v: Values, id: string) => v[id] === true;
const rows = (v: Values, id: string) => (Array.isArray(v[id]) ? (v[id] as EnvRow[]) : []);
const text = (x: unknown) => (x == null ? '' : String(x));
const showPath = (p: unknown, ctx: Ctx) => expandPath(p, ctx.folder);

/**
 * An argument list typed as a command line. Written the way the file had it: a string stays a string
 * (as typed), an empty list that was there stays. `preferString`: new values are written as a string.
 */
function setArgs(c: LaunchConfig, base: LaunchConfig, key: string, value: string, preferString = false): void {
  setList(c, base, key, splitArgs(value), value.trim(), preferString);
}

/** `text`: the list as typed, for a property kept as a string. */
function setList(c: LaunchConfig, base: LaunchConfig, key: string, list: string[], text?: string, preferString = false): void {
  const was = base[key];
  if (!list.length) {
    if (was === '' || (Array.isArray(was) && !was.length)) c[key] = was;
    else delete c[key];
  } else if (typeof was === 'string' || (preferString && was === undefined)) {
    c[key] = text ?? joinArgs(list);
  } else {
    c[key] = list;
  }
}

/**
 * A path: absolute in the form, `${workspaceFolder}/…` in the file. `implicitRoot`: the debugger uses
 * the workspace folder anyway, so it isn't written unless it was there.
 */
function setPath(c: LaunchConfig, key: string, value: string, ctx: Ctx, implicitRoot?: LaunchConfig): void {
  const p = value.trim();
  const stored = p ? storePath(p, ctx.folder) : '';
  if (!stored || (implicitRoot && stored === WORKSPACE && implicitRoot[key] === undefined)) delete c[key];
  else c[key] = stored;
}

/** A setting with a default: written when the file had it or when it differs from the default. */
function setDefaulted(c: LaunchConfig, base: LaunchConfig, key: string, value: unknown, def: unknown): void {
  if (base[key] !== undefined || value !== def) c[key] = value;
  else delete c[key];
}

function portValue(s: string): number | string | undefined {
  const t = s.trim();
  if (!t) return undefined;
  return /^\d+$/.test(t) ? Number(t) : t;
}

/** An environment variable of the configuration. */
const env = (c: LaunchConfig, name: string) => envRows(c.env).find(([k]) => k === name)?.[1];

// ---------------------------------------------------------------- Python

const DEBUGPY = { id: 'ms-python.debugpy', name: 'Python Debugger' };
const isPyLaunch = (c: LaunchConfig) => PYTHON_TYPES.includes(String(c.type)) && c.request !== 'attach';

const CONSOLE_PY: [string, string][] = [
  ['integratedTerminal', 'Integrated terminal'], ['internalConsole', 'Debug console'], ['externalTerminal', 'External terminal'],
];
const JUST_MY_CODE: Field = { id: 'justMyCode', type: 'check', label: 'Debug just my code' };
const PY_ENV: Section = {
  key: 'pyenv',
  title: 'Environment',
  fields: [
    { id: 'env', type: 'table', label: 'Environment variables' },
    { id: 'envFile', type: 'file', label: 'Env file', placeholder: '${workspaceFolder}/.env' },
    { id: 'python', type: 'python', label: 'Python interpreter' },
    { id: 'pythonArgs', type: 'text', label: 'Interpreter options', mono: true },
    { id: 'cwd', type: 'folder', label: 'Working directory', placeholder: (_v, ctx) => ctx.folder },
    { id: 'contentRoots', type: 'check', label: 'Add content roots to PYTHONPATH', title: 'Puts ${workspaceFolder} on PYTHONPATH' },
    { id: 'console', type: 'select', label: 'Console', options: CONSOLE_PY },
  ],
};

/** The Environment section and "Debug just my code". `own`: variables that have fields of their own. */
function pyRead(c: LaunchConfig, ctx: Ctx, own: string[] = []): Values {
  const f = commonFromConfig(c, ctx.folder);
  return {
    env: f.env.filter(([k]) => !own.includes(k)), envFile: f.envFile, python: f.python, pythonArgs: f.interpreterOptions,
    cwd: f.cwd, contentRoots: f.contentRoots, console: f.console, justMyCode: f.justMyCode,
  };
}

function pyWrite(base: LaunchConfig, v: Values, ctx: Ctx, ownEnv: EnvRow[] = []): LaunchConfig {
  return commonToConfig(base, {
    python: str(v, 'python'),
    interpreterOptions: str(v, 'pythonArgs'),
    cwd: str(v, 'cwd').trim(),
    env: [...ownEnv, ...rows(v, 'env')],
    envFile: str(v, 'envFile').trim(),
    justMyCode: bool(v, 'justMyCode'),
    contentRoots: bool(v, 'contentRoots'),
    console: (str(v, 'console') || 'integratedTerminal') as ConsoleKind,
  }, ctx.folder);
}

const PY_TARGET = { id: 'target', options: [['script', 'Script path'], ['module', 'Module name']] as [string, string][] };

const python: TypeDef = {
  kind: 'python',
  label: 'Python',
  lang: 'Python',
  debugType: 'debugpy',
  extension: DEBUGPY,
  match: isPyLaunch,
  create: (name) => newPythonConfig(name),
  sections: [{
    key: 'main',
    fields: [
      { id: 'script', type: 'file', label: 'Script path', labelSelect: PY_TARGET, placeholder: '${file} — the current file', when: (v) => str(v, 'target') !== 'module' },
      { id: 'module', type: 'text', label: 'Module name', labelSelect: PY_TARGET, placeholder: 'package.module', mono: true, when: (v) => str(v, 'target') === 'module' },
      { id: 'parameters', type: 'text', label: 'Parameters', mono: true },
      JUST_MY_CODE,
    ],
  }, PY_ENV],
  read: (c, ctx) => ({ ...pythonFromConfig(c, ctx.folder), ...pyRead(c, ctx) }),
  write: (base, v, ctx) => pythonToConfig(pyWrite(base, v, ctx), {
    target: str(v, 'target') === 'module' ? 'module' : 'script',
    script: str(v, 'script').trim(),
    module: str(v, 'module').trim(),
    parameters: str(v, 'parameters'),
  }, ctx.folder),
};

const fastapi: TypeDef = {
  kind: 'fastapi',
  label: 'FastAPI',
  lang: 'Python',
  debugType: 'debugpy',
  extension: DEBUGPY,
  match: (c) => isPyLaunch(c)
    && (c.module === 'uvicorn' || c.module === 'hypercorn' || (c.module === 'fastapi' && argList(c.args)[0] === 'dev')),
  create: (name) => newFastApiConfig(name),
  sections: [{
    key: 'main',
    fields: [
      { id: 'appFile', type: 'file', label: 'Application file', placeholder: 'main.py' },
      {
        id: 'appName', type: 'text', label: 'Application name',
        placeholder: (v, ctx) => {
          const app = str(v, 'appFile') ? ctx.detectedApp?.(str(v, 'appFile')) : undefined;
          return app ? `<detect automatically: ${app}>` : '<detect automatically>';
        },
      },
      { id: 'server', type: 'radio', label: 'Run using', options: [['uvicorn', 'Uvicorn'], ['hypercorn', 'Hypercorn'], ['dev', 'Dev mode']], rerender: true },
      {
        id: 'runOptions', type: 'text', label: 'Run options', mono: true, placeholder: '--host 0.0.0.0 --reload',
        hint: (v) => (str(v, 'server') === 'dev' ? '`fastapi dev` command line options'
          : `${str(v, 'server') === 'hypercorn' ? 'Hypercorn' : 'Uvicorn'} command line options`),
      },
      JUST_MY_CODE,
    ],
  }, PY_ENV],
  read: (c, ctx) => ({ ...fastApiFromConfig(c, ctx.folder, ctx.detectedApp), ...pyRead(c, ctx) }),
  write: (base, v, ctx) => {
    const appFile = str(v, 'appFile').trim();
    const f = { appFile, appName: str(v, 'appName').trim(), server: (str(v, 'server') || 'uvicorn') as FastApiServer, runOptions: str(v, 'runOptions') };
    return fastApiToConfig(pyWrite(base, v, ctx), f, ctx.folder, appFile ? ctx.detectedApp?.(appFile) : undefined);
  },
};

/** "127.0.0.1:8000" → host and port; "8000" → only the port; "[::1]:8000" → IPv6. */
function splitAddrPort(s: string): [string, string] {
  if (/^\d+$/.test(s)) return ['', s];
  const m = /^\[(.+)\]:(\d+)$/.exec(s) ?? /^([^:]+):(\d+)$/.exec(s);
  return m ? [m[1], m[2]] : [s, ''];
}

const django: TypeDef = {
  kind: 'django',
  label: 'Django Server',
  lang: 'Python',
  debugType: 'debugpy',
  extension: DEBUGPY,
  match: (c) => isPyLaunch(c) && typeof c.program === 'string' && /(^|[\\/])manage\.py$/.test(c.program)
    && /^runserver/.test(argList(c.args)[0] ?? ''),
  // What the Python extension writes for Django.
  create: (name) => ({
    name, type: 'debugpy', request: 'launch', program: '${workspaceFolder}/manage.py', args: ['runserver'], django: true, autoStartBrowser: false,
  }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'manage', type: 'file', label: 'Manage script', placeholder: (_v, ctx) => `${ctx.folder}/manage.py` },
      { id: 'host', type: 'text', label: 'Host', placeholder: '127.0.0.1' },
      { id: 'port', type: 'text', label: 'Port', placeholder: '8000' },
      { id: 'options', type: 'text', label: 'Additional options', mono: true },
      { id: 'runBrowser', type: 'check', label: 'Run browser', title: 'Open the site in the browser when the server starts (autoStartBrowser)' },
      { id: 'noReload', type: 'check', label: 'No reload', title: '--noreload' },
      { id: 'command', type: 'text', label: 'Custom run command', mono: true, placeholder: 'runserver' },
      JUST_MY_CODE,
    ],
  }, PY_ENV],
  read: (c, ctx) => {
    const args = argList(c.args);
    const command = args[0] && !args[0].startsWith('-') ? args[0] : 'runserver';
    let rest = args.slice(args[0] && !args[0].startsWith('-') ? 1 : 0);
    let host = '';
    let port = '';
    if (rest[0] && !rest[0].startsWith('-')) {
      [host, port] = splitAddrPort(rest[0]);
      rest = rest.slice(1);
    }
    return {
      manage: showPath(c.program, ctx),
      host,
      port,
      options: joinArgs(rest.filter((a) => a !== '--noreload')),
      noReload: rest.includes('--noreload'),
      runBrowser: c.autoStartBrowser === true,
      command: command === 'runserver' ? '' : command,
      ...pyRead(c, ctx),
    };
  },
  write: (base, v, ctx) => {
    const c = pyWrite(base, v, ctx);
    setPath(c, 'program', str(v, 'manage'), ctx);
    const host = str(v, 'host').trim();
    const port = str(v, 'port').trim();
    const h = host.includes(':') ? `[${host}]` : host;
    const addr = host && port ? `${h}:${port}` : port || (host ? `${h}:8000` : '');
    c.args = [str(v, 'command').trim() || 'runserver', ...(addr ? [addr] : []), ...(bool(v, 'noReload') ? ['--noreload'] : []), ...splitArgs(str(v, 'options'))];
    setDefaulted(c, base, 'autoStartBrowser', bool(v, 'runBrowser'), false);
    return c;
  },
};

/** "app.py:app" → ["app.py", "app"]; a colon followed by a slash belongs to a Windows drive ("C:\…"). */
function splitAppRef(ref: string): [string, string | undefined] {
  for (let i = 0; i < ref.length; i++) {
    if (ref[i] === ':' && ref[i + 1] !== '/' && ref[i + 1] !== '\\') return [ref.slice(0, i), ref.slice(i + 1)];
  }
  return [ref, undefined];
}

const flask: TypeDef = {
  kind: 'flask',
  label: 'Flask Server',
  lang: 'Python',
  debugType: 'debugpy',
  extension: DEBUGPY,
  match: (c) => isPyLaunch(c) && c.module === 'flask' && argList(c.args).includes('run'),
  // What the Python extension writes for Flask.
  create: (name) => ({
    name, type: 'debugpy', request: 'launch', module: 'flask', env: { FLASK_APP: 'app.py', FLASK_DEBUG: '1' },
    args: ['run', '--no-debugger', '--no-reload'], jinja: true, autoStartBrowser: false,
  }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'targetType', type: 'radio', label: 'Target type', options: [['script', 'Script path'], ['module', 'Module name'], ['custom', 'Custom']], rerender: true },
      { id: 'script', type: 'file', label: 'Target', placeholder: 'app.py', when: (v) => str(v, 'targetType') === 'script' },
      { id: 'module', type: 'text', label: 'Target', mono: true, placeholder: 'package.app', when: (v) => str(v, 'targetType') === 'module' },
      { id: 'custom', type: 'text', label: 'Target', mono: true, placeholder: 'package.app:create_app()', when: (v) => str(v, 'targetType') === 'custom' },
      { id: 'app', type: 'text', label: 'Application', placeholder: 'app', when: (v) => str(v, 'targetType') !== 'custom' },
      { id: 'options', type: 'text', label: 'Additional options', mono: true, placeholder: '--host 0.0.0.0 --port 5000' },
      { id: 'debug', type: 'check', label: 'FLASK_DEBUG', title: 'Debug mode of Flask: reloader and the in-browser debugger' },
      JUST_MY_CODE,
    ],
  }, PY_ENV],
  read: (c, ctx) => {
    const args = argList(c.args);
    const at = args.findIndex((a) => a === '--app' || a === '-A');
    const ref = at >= 0 ? args[at + 1] ?? '' : text(env(c, 'FLASK_APP'));
    const rest = at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args;
    const run = rest.indexOf('run');
    const [path, app] = splitAppRef(ref);
    const cwd = showPath(c.cwd, ctx) || ctx.folder;
    let targetType = 'script';
    let script = '';
    let module = '';
    let custom = '';
    if (ref && (/\.py$/.test(path) || /[\\/]/.test(path))) {
      script = absolute(showPath(path, ctx), cwd);
    } else if (ref && /^[A-Za-z_][\w.]*$/.test(path) && (app === undefined || /^[A-Za-z_]\w*$/.test(app))) {
      targetType = 'module';
      module = path;
    } else if (ref) {
      targetType = 'custom';
      custom = ref;
    }
    return {
      targetType, script, module, custom,
      app: targetType === 'custom' ? '' : app ?? '',
      options: joinArgs(run >= 0 ? rest.slice(run + 1) : rest),
      debug: /^(1|true|yes|on)$/i.test(text(env(c, 'FLASK_DEBUG'))),
      // Not fields: where the app is given and the `flask` options before `run`, written back as they were.
      appInArgs: at >= 0 ? 'yes' : '',
      globalOptions: joinArgs(run > 0 ? rest.slice(0, run) : []),
      ...pyRead(c, ctx, ['FLASK_APP', 'FLASK_DEBUG']),
    };
  },
  write: (base, v, ctx) => {
    const type = str(v, 'targetType');
    const app = str(v, 'app').trim();
    const cwd = str(v, 'cwd').trim() || ctx.folder;
    let ref = str(v, 'custom').trim();
    if (type !== 'custom') {
      const file = str(v, 'script').trim();
      const target = type === 'module' ? str(v, 'module').trim() : file ? relative(file, cwd) ?? storePath(file, ctx.folder) : '';
      ref = target && app ? `${target}:${app}` : target;
    }
    const inArgs = str(v, 'appInArgs') === 'yes';
    const own: EnvRow[] = [];
    if (ref && !inArgs) own.push(['FLASK_APP', ref]);
    if (bool(v, 'debug')) own.push(['FLASK_DEBUG', '1']);
    const c = pyWrite(base, v, ctx, own);
    c.args = [...(inArgs && ref ? ['--app', ref] : []), ...splitArgs(str(v, 'globalOptions')), 'run', ...splitArgs(str(v, 'options'))];
    return c;
  },
};

const pytest: TypeDef = {
  kind: 'pytest',
  label: 'pytest',
  lang: 'Python',
  debugType: 'debugpy',
  extension: DEBUGPY,
  match: (c) => isPyLaunch(c) && c.module === 'pytest',
  create: (name) => ({ name, type: 'debugpy', request: 'launch', module: 'pytest' }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'targetType', type: 'radio', label: 'Target', options: [['script', 'Script path'], ['module', 'Module name'], ['custom', 'Custom']], rerender: true },
      { id: 'script', type: 'path', label: 'Script path', placeholder: 'tests — all the tests of the working directory when empty', when: (v) => str(v, 'targetType') === 'script' },
      { id: 'module', type: 'text', label: 'Module name', mono: true, placeholder: 'package.tests', when: (v) => str(v, 'targetType') === 'module' },
      { id: 'keywords', type: 'text', label: 'Keywords', mono: true, placeholder: 'test_login and not slow', title: '-k' },
      { id: 'params', type: 'text', label: 'Additional Arguments', mono: true, placeholder: '-x -vv' },
      JUST_MY_CODE,
    ],
  }, PY_ENV],
  read: (c, ctx) => {
    let args = argList(c.args);
    const pyargs = args.includes('--pyargs');
    args = args.filter((a) => a !== '--pyargs');
    let target = '';
    if (args[0] !== undefined && !args[0].startsWith('-')) {
      target = args[0];
      args = args.slice(1);
    }
    let keywords = '';
    const k = args.indexOf('-k');
    if (k >= 0 && args[k + 1] !== undefined) {
      keywords = args[k + 1];
      args = [...args.slice(0, k), ...args.slice(k + 2)];
    }
    return {
      targetType: pyargs ? 'module' : 'script',
      script: pyargs ? '' : showPath(target, ctx),
      module: pyargs ? target : '',
      keywords,
      params: joinArgs(args),
      ...pyRead(c, ctx),
    };
  },
  write: (base, v, ctx) => {
    const c = pyWrite(base, v, ctx);
    const type = str(v, 'targetType');
    const script = str(v, 'script').trim();
    const target = type === 'module' ? str(v, 'module').trim() : type === 'script' && script ? storePath(script, ctx.folder) : '';
    const keywords = str(v, 'keywords').trim();
    setList(c, base, 'args', [
      ...(target ? [target] : []), ...(type === 'module' && target ? ['--pyargs'] : []),
      ...(keywords ? ['-k', keywords] : []), ...splitArgs(str(v, 'params')),
    ]);
    return c;
  },
};

const pyremote: TypeDef = {
  kind: 'pyremote',
  label: 'Python Remote Debug',
  lang: 'Python',
  debugType: 'debugpy',
  extension: DEBUGPY,
  attach: true,
  match: (c) => PYTHON_TYPES.includes(String(c.type)) && c.request === 'attach',
  // The Python extension's "Remote Attach".
  create: (name) => ({
    name, type: 'debugpy', request: 'attach', connect: { host: 'localhost', port: 5678 },
    pathMappings: [{ localRoot: '${workspaceFolder}', remoteRoot: '.' }],
  }),
  sections: [{
    key: 'main',
    fields: [
      {
        id: 'mode', type: 'radio', label: 'Connection',
        options: [['connect', 'Connect'], ['listen', 'Listen'], ['process', 'Local process']],
        rerender: true,
        hint: (v) => {
          const host = str(v, 'host').trim() || 'localhost';
          const port = str(v, 'port').trim() || '5678';
          if (str(v, 'mode') === 'listen') return `Waits for the process to connect: \`debugpy.connect(("${host}", ${port}))\` in its code`;
          if (str(v, 'mode') === 'process') return 'Attaches to a Python process on this machine: you pick it when debugging starts';
          return `Connects to a process started with \`python -m debugpy --listen 0.0.0.0:${port} --wait-for-client app.py\``;
        },
      },
      { id: 'host', type: 'text', label: 'Host', placeholder: 'localhost', when: (v) => str(v, 'mode') !== 'process' },
      { id: 'port', type: 'text', label: 'Port', placeholder: '5678', when: (v) => str(v, 'mode') !== 'process' },
      {
        id: 'mappings', type: 'table', label: 'Path mappings', when: (v) => str(v, 'mode') !== 'process',
        table: { key: 'local path', value: 'remote path', sep: '→', add: 'Add mapping' },
      },
      JUST_MY_CODE,
    ],
  }],
  read: (c, ctx) => {
    const mode = c.listen && typeof c.listen === 'object' ? 'listen' : c.processId !== undefined ? 'process' : 'connect';
    const ep = (mode === 'listen' ? c.listen : c.connect) as { host?: unknown; port?: unknown } | undefined;
    const maps = Array.isArray(c.pathMappings) ? c.pathMappings as { localRoot?: unknown; remoteRoot?: unknown }[] : [];
    return {
      mode,
      // Older configurations have host and port at the top.
      host: text(ep && typeof ep === 'object' ? ep.host : c.host),
      port: text(ep && typeof ep === 'object' ? ep.port : c.port),
      mappings: maps.map((m): EnvRow => [showPath(m?.localRoot, ctx), text(m?.remoteRoot)]),
      justMyCode: c.justMyCode !== false,
    };
  },
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    const mode = str(v, 'mode');
    if (mode === 'process') {
      delete c.connect;
      delete c.listen;
      if (c.processId === undefined) c.processId = '${command:pickProcess}';
    } else {
      delete c.processId;
      delete c.host;
      delete c.port;
      const ep: Record<string, unknown> = {};
      if (str(v, 'host').trim()) ep.host = str(v, 'host').trim();
      // debugpy needs a port: an empty field means the usual one, as its placeholder says.
      ep.port = portValue(str(v, 'port')) ?? 5678;
      delete c[mode === 'listen' ? 'connect' : 'listen'];
      c[mode === 'listen' ? 'listen' : 'connect'] = ep;
      const maps = rows(v, 'mappings').filter(([l, r]) => l.trim() || r.trim())
        .map(([l, r]) => ({ localRoot: l.trim() ? storePath(l, ctx.folder) : '', remoteRoot: r.trim() }));
      set(c, 'pathMappings', maps);
    }
    setDefaulted(c, base, 'justMyCode', bool(v, 'justMyCode'), true);
    return c;
  },
};

// ---------------------------------------------------------------- JavaScript (js-debug, built into VS Code)

const NODE_TYPES = ['node', 'pwa-node'];
const BROWSER_TYPES = ['chrome', 'pwa-chrome', 'msedge', 'pwa-msedge'];
const PACKAGE_MANAGERS = ['npm', 'yarn', 'pnpm'];
const isNode = (c: LaunchConfig) => NODE_TYPES.includes(String(c.type));
const packageManager = (rt: unknown) => (typeof rt === 'string' ? baseName(rt).replace(/\.(cmd|exe)$/i, '') : '');
const SKIP_NODE_INTERNALS = ['<node_internals>/**'];

const CONSOLE_NODE: [string, string][] = [
  ['internalConsole', 'Debug console'], ['integratedTerminal', 'Integrated terminal'], ['externalTerminal', 'External terminal'],
];

const node: TypeDef = {
  kind: 'node',
  label: 'Node.js',
  lang: 'JavaScript',
  debugType: 'node',
  extension: null,
  match: (c) => isNode(c) && c.request !== 'attach' && !PACKAGE_MANAGERS.includes(packageManager(c.runtimeExecutable)),
  create: (name) => ({ name, type: 'node', request: 'launch', program: '${file}', skipFiles: SKIP_NODE_INTERNALS }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'runtime', type: 'file', label: 'Node interpreter', placeholder: 'node', title: 'runtimeExecutable: node, or another runtime such as nodemon or tsx' },
      { id: 'runtimeArgs', type: 'text', label: 'Node parameters', mono: true, placeholder: '--import tsx' },
      { id: 'cwd', type: 'folder', label: 'Working directory', placeholder: (_v, ctx) => ctx.folder },
      { id: 'program', type: 'file', label: 'JavaScript file', placeholder: '${file} — the current file' },
      { id: 'args', type: 'text', label: 'Application parameters', mono: true },
      { id: 'env', type: 'table', label: 'Environment variables' },
      { id: 'envFile', type: 'file', label: 'Env file', placeholder: '${workspaceFolder}/.env' },
      { id: 'console', type: 'select', label: 'Console', options: CONSOLE_NODE },
    ],
  }],
  read: (c, ctx) => ({
    runtime: showPath(c.runtimeExecutable, ctx),
    runtimeArgs: joinArgs(c.runtimeArgs),
    cwd: showPath(c.cwd, ctx),
    program: showPath(c.program, ctx),
    args: joinArgs(c.args),
    env: envRows(c.env),
    envFile: showPath(c.envFile, ctx),
    console: typeof c.console === 'string' ? c.console : 'internalConsole',
  }),
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    const runtime = str(v, 'runtime').trim();
    // A bare name ("node", "nodemon") is looked up on PATH; a path is stored like the other paths.
    set(c, 'runtimeExecutable', /[\\/]/.test(runtime) ? storePath(runtime, ctx.folder) : runtime);
    setArgs(c, base, 'runtimeArgs', str(v, 'runtimeArgs'));
    setPath(c, 'cwd', str(v, 'cwd'), ctx);
    setPath(c, 'program', str(v, 'program'), ctx);
    setArgs(c, base, 'args', str(v, 'args'));
    set(c, 'env', envObject(rows(v, 'env')));
    setPath(c, 'envFile', str(v, 'envFile'), ctx);
    setDefaulted(c, base, 'console', str(v, 'console') || 'internalConsole', 'internalConsole');
    return c;
  },
};

const isRunCommand = (command: string) => command === 'run' || command === 'run-script';
const packageJsonOf = (v: Values, ctx: Ctx) => str(v, 'packageJson').trim() || `${ctx.folder}/package.json`;

const npm: TypeDef = {
  kind: 'npm',
  label: 'npm',
  lang: 'JavaScript',
  debugType: 'node',
  extension: null,
  match: (c) => isNode(c) && c.request !== 'attach' && PACKAGE_MANAGERS.includes(packageManager(c.runtimeExecutable)),
  create: (name, ctx) => {
    const scripts = ctx.scripts?.(`${ctx.folder}/package.json`) ?? [];
    const script = ['dev', 'start', 'serve'].find((s) => scripts.includes(s)) ?? scripts[0] ?? 'start';
    return {
      name, type: 'node', request: 'launch', runtimeExecutable: 'npm', runtimeArgs: ['run', script],
      console: 'integratedTerminal', skipFiles: SKIP_NODE_INTERNALS,
    };
  },
  sections: [{
    key: 'main',
    fields: [
      { id: 'packageJson', type: 'file', label: 'package.json', placeholder: (_v, ctx) => `${ctx.folder}/package.json` },
      { id: 'command', type: 'combo', label: 'Command', options: ['run', 'start', 'test', 'install', 'ci', 'exec'].map((s): [string, string] => [s, s]), rerender: true },
      { id: 'script', type: 'combo', label: 'Scripts', when: (v) => isRunCommand(str(v, 'command')), suggest: (v, ctx) => ctx.scripts?.(packageJsonOf(v, ctx)) ?? [] },
      { id: 'arguments', type: 'text', label: 'Arguments', mono: true, placeholder: '--port 3000' },
      { id: 'pm', type: 'select', label: 'Package manager', options: PACKAGE_MANAGERS.map((s): [string, string] => [s, s]) },
      { id: 'env', type: 'table', label: 'Environment' },
      { id: 'console', type: 'select', label: 'Console', options: CONSOLE_NODE },
    ],
  }],
  read: (c, ctx) => {
    const rt = typeof c.runtimeExecutable === 'string' ? c.runtimeExecutable : 'npm';
    const args = argList(c.runtimeArgs);
    const command = args[0] ?? 'run';
    let rest = args.slice(1);
    let script = '';
    if (isRunCommand(command) && rest[0] !== undefined && !rest[0].startsWith('-')) {
      script = rest[0];
      rest = rest.slice(1);
    }
    if (rest[0] === '--') rest = rest.slice(1);
    const cwd = showPath(c.cwd, ctx) || ctx.folder;
    return {
      packageJson: `${cwd.replace(/\/$/, '')}/package.json`,
      command,
      script,
      arguments: joinArgs(rest),
      // A path to the package manager is kept as it is.
      pm: /[\\/]/.test(rt) ? rt : packageManager(rt),
      env: envRows(c.env),
      console: typeof c.console === 'string' ? c.console : 'internalConsole',
    };
  },
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    const pm = str(v, 'pm') || 'npm';
    c.runtimeExecutable = pm;
    const command = str(v, 'command').trim() || 'run';
    const script = str(v, 'script').trim();
    const args = splitArgs(str(v, 'arguments'));
    // npm hands arguments to the script only after `--`; yarn and pnpm hand them over as they are.
    const passed = args.length && packageManager(pm) === 'npm' ? ['--', ...args] : args;
    c.runtimeArgs = [command, ...(isRunCommand(command) && script ? [script] : []), ...passed];
    const file = str(v, 'packageJson').trim();
    setPath(c, 'cwd', file ? (/package\.json$/.test(file) ? dirOf(file) : file) : '', ctx, base);
    set(c, 'env', envObject(rows(v, 'env')));
    setDefaulted(c, base, 'console', str(v, 'console') || 'internalConsole', 'internalConsole');
    return c;
  },
};

const browser: TypeDef = {
  kind: 'browser',
  label: 'JavaScript Debug',
  lang: 'JavaScript',
  debugType: 'chrome',
  extension: null,
  match: (c) => BROWSER_TYPES.includes(String(c.type)) && c.request !== 'attach',
  create: (name) => ({ name, type: 'chrome', request: 'launch', url: 'http://localhost:8080', webRoot: '${workspaceFolder}' }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'url', type: 'text', label: 'URL', placeholder: 'http://localhost:8080' },
      { id: 'browser', type: 'select', label: 'Browser', options: [['chrome', 'Chrome'], ['msedge', 'Edge']] },
      { id: 'webRoot', type: 'folder', label: 'Web root', placeholder: (_v, ctx) => ctx.folder, title: 'The folder the site is served from' },
    ],
  }],
  read: (c, ctx) => ({ url: text(c.url), browser: String(c.type).replace(/^pwa-/, ''), webRoot: showPath(c.webRoot, ctx) }),
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    c.type = `${String(base.type).startsWith('pwa-') ? 'pwa-' : ''}${str(v, 'browser') || 'chrome'}`;
    set(c, 'url', str(v, 'url').trim());
    setPath(c, 'webRoot', str(v, 'webRoot'), ctx, base);
    return c;
  },
};

const nodeattach: TypeDef = {
  kind: 'nodeattach',
  label: 'Attach to Node.js',
  lang: 'JavaScript',
  debugType: 'node',
  extension: null,
  attach: true,
  match: (c) => isNode(c) && c.request === 'attach' && c.processId === undefined,
  create: (name) => ({ name, type: 'node', request: 'attach', port: 9229, skipFiles: SKIP_NODE_INTERNALS }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'host', type: 'text', label: 'Host', placeholder: 'localhost' },
      {
        id: 'port', type: 'text', label: 'Port', placeholder: '9229',
        hint: (v) => `Start Node.js with \`--inspect=${str(v, 'host').trim() && !/^(localhost|127\.0\.0\.1)$/.test(str(v, 'host').trim()) ? '0.0.0.0:' : ''}${str(v, 'port').trim() || '9229'}\``,
      },
      { id: 'restart', type: 'check', label: 'Reconnect automatically', title: 'Attach again when the process restarts (restart)' },
      { id: 'localRoot', type: 'folder', label: 'Local root', placeholder: (_v, ctx) => ctx.folder, title: 'For a remote process: the local folder of its code' },
      { id: 'remoteRoot', type: 'text', label: 'Remote root', placeholder: '/app', title: 'For a remote process: where its code is on the remote machine' },
    ],
  }],
  read: (c, ctx) => ({
    host: text(c.address),
    port: text(c.port),
    restart: c.restart === true || (!!c.restart && typeof c.restart === 'object'),
    localRoot: showPath(c.localRoot, ctx),
    remoteRoot: text(c.remoteRoot),
  }),
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    set(c, 'address', str(v, 'host').trim());
    set(c, 'port', portValue(str(v, 'port')));
    if (bool(v, 'restart')) c.restart = base.restart && typeof base.restart === 'object' ? base.restart : true;
    else setDefaulted(c, base, 'restart', false, false);
    setPath(c, 'localRoot', str(v, 'localRoot'), ctx);
    set(c, 'remoteRoot', str(v, 'remoteRoot').trim());
    return c;
  },
};

// ---------------------------------------------------------------- Rust: Cargo through CodeLLDB

/** Cargo options that take a value as the next argument. */
const CARGO_VALUE_FLAGS = new Set([
  '-p', '--package', '--bin', '--example', '--test', '--bench', '-F', '--features', '--target', '--target-dir',
  '--profile', '-j', '--jobs', '--manifest-path', '--color', '--message-format', '-Z', '--config', '--exclude',
]);
const TEST_LIKE = ['test', 'bench'];

/** CodeLLDB builds with Cargo and needs exactly one executable: the filter picks it. */
function cargoFilter(flags: string[]): { name?: string; kind: string } | undefined {
  const value = (flag: string) => {
    for (let i = 0; i < flags.length; i++) {
      if (flags[i] === flag) return flags[i + 1];
      if (flags[i].startsWith(`${flag}=`)) return flags[i].slice(flag.length + 1);
    }
    return undefined;
  };
  for (const kind of ['bin', 'example', 'test', 'bench']) {
    const name = value(`--${kind}`);
    if (name) return { name, kind };
  }
  return flags.includes('--lib') ? { kind: 'lib' } : undefined;
}

function cargoArgsOf(c: LaunchConfig): string[] {
  const cargo = c.cargo;
  return Array.isArray(cargo) ? argList(cargo) : argList((cargo as { args?: unknown } | undefined)?.args);
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The Command of the form, as RustRover writes it: `run --bin app -- arguments`. */
export function cargoCommand(c: LaunchConfig): string {
  let [sub = 'build', ...flags] = cargoArgsOf(c);
  if (sub === 'build') sub = 'run';
  if (TEST_LIKE.includes(sub)) flags = flags.filter((f) => f !== '--no-run');
  let program = argList(c.args);
  // A test name filter goes before the `--`, as on the cargo command line.
  const filter = TEST_LIKE.includes(sub) && program[0] && !program[0].startsWith('-') ? [program[0]] : [];
  program = program.slice(filter.length);
  return joinArgs([sub, ...flags, ...filter, ...(program.length ? ['--', ...program] : [])]);
}

const cargo: TypeDef = {
  kind: 'cargo',
  label: 'Cargo',
  lang: 'Rust',
  debugType: 'lldb',
  extension: { id: 'vadimcn.vscode-lldb', name: 'CodeLLDB' },
  match: (c) => c.type === 'lldb' && c.request !== 'attach' && c.cargo != null,
  create: (name) => ({ name, type: 'lldb', request: 'launch', cargo: { args: ['build'] }, cwd: '${workspaceFolder}', sourceLanguages: ['rust'] }),
  sections: [{
    key: 'main',
    fields: [
      {
        id: 'command', type: 'text', label: 'Command', mono: true, placeholder: 'run --package app --bin app',
        hint: 'run, test or bench with Cargo options, then the program\'s arguments after `--`, as in `run --bin app -- serve --port 80`',
      },
      { id: 'cwd', type: 'folder', label: 'Working directory', placeholder: (_v, ctx) => ctx.folder },
      { id: 'env', type: 'table', label: 'Environment variables' },
      { id: 'backtrace', type: 'select', label: 'Backtrace', options: [['', 'Default'], ['0', 'No'], ['1', 'Short'], ['full', 'Full']], title: 'RUST_BACKTRACE' },
      { id: 'terminal', type: 'select', label: 'Console', options: [['integrated', 'Integrated terminal'], ['console', 'Debug console'], ['external', 'External terminal']] },
    ],
  }],
  read: (c, ctx) => {
    return {
      command: cargoCommand(c),
      cwd: showPath(c.cwd, ctx),
      env: envRows(c.env).filter(([k]) => k !== 'RUST_BACKTRACE'),
      backtrace: text(env(c, 'RUST_BACKTRACE')),
      terminal: typeof c.terminal === 'string' ? c.terminal : 'integrated',
    };
  },
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    const tokens = splitArgs(str(v, 'command'));
    const dd = tokens.indexOf('--');
    const head = dd >= 0 ? tokens.slice(0, dd) : tokens;
    let program = dd >= 0 ? tokens.slice(dd + 1) : [];
    const sub = head[0] ?? 'run';
    const flags: string[] = [];
    const positional: string[] = [];
    for (let i = 1; i < head.length; i++) {
      if (!head[i].startsWith('-')) {
        // `cargo run --bin app serve --port 80`: as cargo takes it, the first argument and all after it are the program's.
        if (sub === 'run') {
          program = [...head.slice(i), ...program];
          break;
        }
        positional.push(head[i]);
      } else {
        flags.push(head[i]);
        if (CARGO_VALUE_FLAGS.has(head[i]) && i + 1 < head.length) flags.push(head[++i]);
      }
    }
    // `cargo test name`: the name filters the tests, so it goes to the test executable.
    if (TEST_LIKE.includes(sub)) program = [...positional, ...program];
    else flags.push(...positional);
    // CodeLLDB builds the executable and runs it itself: `cargo run` is a build, tests are built with --no-run.
    const args = sub === 'run' ? ['build', ...flags] : TEST_LIKE.includes(sub) ? [sub, '--no-run', ...flags] : [sub, ...flags];
    if (!sameList(args, cargoArgsOf(base))) {
      const was = base.cargo && typeof base.cargo === 'object' && !Array.isArray(base.cargo) ? base.cargo as Record<string, unknown> : {};
      const next: Record<string, unknown> = { ...was, args };
      const filter = cargoFilter(flags);
      if (filter) next.filter = filter;
      else delete next.filter;
      c.cargo = next;
    }
    setList(c, base, 'args', program);
    setPath(c, 'cwd', str(v, 'cwd'), ctx);
    const backtrace = str(v, 'backtrace');
    set(c, 'env', envObject([...rows(v, 'env').filter(([k]) => k !== 'RUST_BACKTRACE'), ...(backtrace ? [['RUST_BACKTRACE', backtrace] as EnvRow] : [])]));
    setDefaulted(c, base, 'terminal', str(v, 'terminal') || 'integrated', 'integrated');
    return c;
  },
};

// ---------------------------------------------------------------- Go

const GO = { id: 'golang.go', name: 'Go' };
const goMode = (c: LaunchConfig) => (c.mode === undefined ? 'auto' : String(c.mode));

const GO_COMMON: Field[] = [
  { id: 'cwd', type: 'folder', label: 'Working directory', placeholder: (_v, ctx) => ctx.folder },
  { id: 'buildFlags', type: 'text', label: 'Go tool arguments', mono: true, placeholder: '-tags=integration', title: 'buildFlags' },
  { id: 'env', type: 'table', label: 'Environment' },
  { id: 'envFile', type: 'file', label: 'Env file', placeholder: '${workspaceFolder}/.env' },
];

function goCommonRead(c: LaunchConfig, ctx: Ctx): Values {
  return { cwd: showPath(c.cwd, ctx), buildFlags: joinArgs(c.buildFlags), env: envRows(c.env), envFile: showPath(c.envFile, ctx) };
}

function goCommonWrite(c: LaunchConfig, base: LaunchConfig, v: Values, ctx: Ctx): void {
  setPath(c, 'cwd', str(v, 'cwd'), ctx);
  setArgs(c, base, 'buildFlags', str(v, 'buildFlags'), true);
  set(c, 'env', envObject(rows(v, 'env')));
  setPath(c, 'envFile', str(v, 'envFile'), ctx);
}

const gobuild: TypeDef = {
  kind: 'gobuild',
  label: 'Go Build',
  lang: 'Go',
  debugType: 'go',
  extension: GO,
  match: (c) => c.type === 'go' && c.request !== 'attach' && ['auto', 'debug'].includes(goMode(c)),
  create: (name) => ({ name, type: 'go', request: 'launch', mode: 'auto', program: '${fileDirname}' }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'runKind', type: 'radio', label: 'Run kind', options: [['dir', 'Directory'], ['file', 'File']], rerender: true },
      { id: 'dir', type: 'folder', label: 'Directory', placeholder: '${fileDirname} — the folder of the current file', when: (v) => str(v, 'runKind') !== 'file' },
      { id: 'file', type: 'file', label: 'File', placeholder: 'main.go', when: (v) => str(v, 'runKind') === 'file' },
      { id: 'args', type: 'text', label: 'Program arguments', mono: true },
      ...GO_COMMON,
    ],
  }],
  read: (c, ctx) => {
    const program = showPath(c.program, ctx);
    const file = /\.go$/.test(program);
    return { runKind: file ? 'file' : 'dir', dir: file ? '' : program, file: file ? program : '', args: joinArgs(c.args), ...goCommonRead(c, ctx) };
  },
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    setPath(c, 'program', str(v, str(v, 'runKind') === 'file' ? 'file' : 'dir'), ctx);
    setArgs(c, base, 'args', str(v, 'args'));
    goCommonWrite(c, base, v, ctx);
    return c;
  },
};

const gotest: TypeDef = {
  kind: 'gotest',
  label: 'Go Test',
  lang: 'Go',
  debugType: 'go',
  extension: GO,
  match: (c) => c.type === 'go' && c.request !== 'attach' && goMode(c) === 'test',
  create: (name) => ({ name, type: 'go', request: 'launch', mode: 'test', program: '${workspaceFolder}' }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'dir', type: 'folder', label: 'Directory', placeholder: (_v, ctx) => ctx.folder, title: 'The package to test' },
      { id: 'pattern', type: 'text', label: 'Pattern', mono: true, placeholder: '^TestLogin$', title: '-test.run' },
      { id: 'args', type: 'text', label: 'Program arguments', mono: true, placeholder: '-test.v' },
      ...GO_COMMON,
    ],
  }],
  read: (c, ctx) => {
    let args = argList(c.args);
    let pattern = '';
    const at = args.findIndex((a) => a === '-test.run' || a.startsWith('-test.run='));
    if (at >= 0) {
      const eq = args[at].indexOf('=');
      pattern = eq >= 0 ? args[at].slice(eq + 1) : args[at + 1] ?? '';
      args = [...args.slice(0, at), ...args.slice(at + (eq >= 0 ? 1 : 2))];
    }
    return { dir: showPath(c.program, ctx), pattern, args: joinArgs(args), ...goCommonRead(c, ctx) };
  },
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    setPath(c, 'program', str(v, 'dir'), ctx);
    const pattern = str(v, 'pattern').trim();
    setList(c, base, 'args', [...(pattern ? ['-test.run', pattern] : []), ...splitArgs(str(v, 'args'))]);
    goCommonWrite(c, base, v, ctx);
    return c;
  },
};

// ---------------------------------------------------------------- Java

const JAVA = { id: 'vscjava.vscode-java-debug', name: 'Debugger for Java' };

const java: TypeDef = {
  kind: 'java',
  label: 'Application',
  lang: 'Java',
  debugType: 'java',
  extension: JAVA,
  match: (c) => c.type === 'java' && c.request !== 'attach',
  create: (name) => ({ name, type: 'java', request: 'launch', mainClass: '${file}' }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'mainClass', type: 'text', label: 'Main class', mono: true, placeholder: 'com.example.Main' },
      { id: 'projectName', type: 'text', label: 'Module', placeholder: '<detect automatically>', title: 'projectName: the project the main class is in' },
      { id: 'vmArgs', type: 'text', label: 'VM options', mono: true, placeholder: '-Xmx512m' },
      { id: 'args', type: 'text', label: 'Program arguments', mono: true },
      { id: 'cwd', type: 'folder', label: 'Working directory', placeholder: (_v, ctx) => ctx.folder },
      { id: 'env', type: 'table', label: 'Environment variables' },
      { id: 'console', type: 'select', label: 'Console', options: CONSOLE_PY },
    ],
  }],
  read: (c, ctx) => ({
    mainClass: text(c.mainClass),
    projectName: text(c.projectName),
    vmArgs: joinArgs(c.vmArgs),
    args: joinArgs(c.args),
    cwd: showPath(c.cwd, ctx),
    env: envRows(c.env),
    console: typeof c.console === 'string' ? c.console : 'integratedTerminal',
  }),
  write: (base, v, ctx) => {
    const c: LaunchConfig = { ...base };
    set(c, 'mainClass', str(v, 'mainClass').trim());
    set(c, 'projectName', str(v, 'projectName').trim());
    setArgs(c, base, 'vmArgs', str(v, 'vmArgs'), true);
    setArgs(c, base, 'args', str(v, 'args'), true);
    setPath(c, 'cwd', str(v, 'cwd'), ctx);
    set(c, 'env', envObject(rows(v, 'env')));
    setDefaulted(c, base, 'console', str(v, 'console') || 'integratedTerminal', 'integratedTerminal');
    return c;
  },
};

const jvmremote: TypeDef = {
  kind: 'jvmremote',
  label: 'Remote JVM Debug',
  lang: 'Java',
  debugType: 'java',
  extension: JAVA,
  attach: true,
  match: (c) => c.type === 'java' && c.request === 'attach' && c.processId === undefined,
  create: (name) => ({ name, type: 'java', request: 'attach', hostName: 'localhost', port: 5005 }),
  sections: [{
    key: 'main',
    fields: [
      { id: 'host', type: 'text', label: 'Host', placeholder: 'localhost' },
      { id: 'port', type: 'text', label: 'Port', placeholder: '5005' },
      { id: 'projectName', type: 'text', label: 'Module', placeholder: '<whole workspace>', title: 'projectName: whose sources to use' },
      {
        id: 'jvmArgs', type: 'static', label: 'Remote JVM arguments', title: 'Command line arguments for the remote JVM',
        text: (v) => `-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=*:${str(v, 'port').trim() || '5005'}`,
      },
    ],
  }],
  read: (c) => ({ host: text(c.hostName), port: text(c.port), projectName: text(c.projectName) }),
  write: (base, v) => {
    const c: LaunchConfig = { ...base };
    set(c, 'hostName', str(v, 'host').trim());
    // The Java debugger needs a port: an empty field means the usual one, as its placeholder says.
    c.port = portValue(str(v, 'port')) ?? 5005;
    set(c, 'projectName', str(v, 'projectName').trim());
    return c;
  },
};

// ---------------------------------------------------------------- the registry

/** In the order they are recognized: the more specific ones first. */
export const TYPES: readonly TypeDef[] = [
  fastapi, django, flask, pytest, pyremote, python,
  npm, nodeattach, node, browser,
  cargo,
  gotest, gobuild,
  jvmremote, java,
];

const LANGS: Lang[] = ['Python', 'JavaScript', 'Rust', 'Go', 'Java'];

/** The order of the "+" menu and of the tree: by language, then by name, like JetBrains lists them. */
export const MENU: readonly TypeDef[] = [...TYPES].sort((a, b) => LANGS.indexOf(a.lang) - LANGS.indexOf(b.lang) || a.label.localeCompare(b.label));

export function kindOf(c: LaunchConfig, section: 'configurations' | 'compounds' = 'configurations'): Kind {
  if (section === 'compounds') return 'compound';
  return TYPES.find((t) => t.match(c))?.kind ?? 'other';
}

export function typeDef(kind: Kind): TypeDef | undefined {
  return TYPES.find((t) => t.kind === kind);
}

/** Attach configurations connect to a process that is already running: Debug only, no Run. */
export function canRun(c: LaunchConfig, section: 'configurations' | 'compounds' = 'configurations'): boolean {
  return section === 'compounds' || c.request !== 'attach';
}
