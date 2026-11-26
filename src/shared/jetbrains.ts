// Run configurations of JetBrains IDEs (.idea/workspace.xml, .idea/runConfigurations/*.xml,
// .run/*.run.xml) as launch.json entries, for the automatic import. A configuration without a
// counterpart here, or without the settings it needs, is skipped. Pure code: tested in Node.
import {
  baseName, detectFastApiApp, dirOf, type LaunchConfig, norm, relative, splitArgs, storePath, withGroup, WORKSPACE,
} from './forms';
import { type Kind, kindOf, typeDef } from './types';
import { parseXml, type XmlElement } from './xml';

export interface JbConfiguration {
  type: string;
  factoryName: string;
  name: string;
  el: XmlElement;
}

export interface JbImport {
  kind: Kind;
  /** "FastAPI Run (from JB)". */
  name: string;
  section: 'configurations' | 'compounds';
  config: LaunchConfig;
  /** A compound's members, as keys of JetBrains configurations (jbKey). */
  members?: string[];
}

export interface JbContext {
  /** The workspace folder, which is JetBrains' $PROJECT_DIR$ (absolute, forward slashes). */
  folder: string;
  home: string;
  /** Contents of a file, when it can be read (the FastAPI app, for its name). */
  read(path: string): string | undefined;
  exists(path: string): boolean;
  /** The separator of PYTHONPATH entries. */
  pathSep?: string;
}

/** What a JetBrains configuration is called among the others: its type and name. */
export const jbKey = (c: { type: string; name: string }) => `${c.type}\u0000${c.name}`;

const MANAGERS = ['RunManager', 'ProjectRunConfigurationManager'];

/** The saved run configurations of JetBrains' files: no templates or temporary ones, each once. */
export function jbConfigurations(texts: string[]): JbConfiguration[] {
  const out: JbConfiguration[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    const doc = parseXml(text);
    const components = (doc.children.find((e) => e.tag === 'project')?.children ?? doc.children)
      .filter((e) => e.tag === 'component' && MANAGERS.includes(e.attrs.name));
    for (const el of components.flatMap((c) => c.children.filter((e) => e.tag === 'configuration'))) {
      const { type, name } = el.attrs;
      if (!type || !name || el.attrs.default === 'true' || el.attrs.temporary === 'true') continue;
      if (seen.has(jbKey({ type, name }))) continue;
      seen.add(jbKey({ type, name }));
      out.push({ type, name, factoryName: el.attrs.factoryName ?? '', el });
    }
  }
  return out;
}

/**
 * "FastAPI Run (from JB)": the type and where it came from. The type is left out when the name already
 * names it: "Django: shop", "go build server" (by its first word, as a whole word).
 */
export function jbImportName(kind: Kind, name: string): string {
  const label = kind === 'compound' ? 'Compound' : typeDef(kind)?.label ?? '';
  const word = label.split(' ')[0].replace(/\.js$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = !label || new RegExp(`(^|[^\\w])${word}([^\\w]|$)`, 'i').test(name);
  return `${named ? name : `${label} ${name}`} (from JB)`;
}

const SKIP_NODE_INTERNALS = ['<node_internals>/**'];

export function convertJb(c: JbConfiguration, ctx: JbContext): JbImport | undefined {
  const folder = norm(ctx.folder).replace(/\/$/, '');
  const el = c.el;
  const option = (name: string) => el.children.find((e) => e.tag === 'option' && e.attrs.name === name)?.attrs.value;
  /** `<package-json value="…"/>`, the way some types keep their settings. */
  const value = (tag: string) => el.children.find((e) => e.tag === tag)?.attrs.value;
  const macros = (s: string) => s.trim().replace(/^file:\/\//, '')
    .replace(/\$(PROJECT_DIR|MODULE_DIR|MODULE_WORKING_DIR|ContentRoot)\$/g, folder).replace(/\$USER_HOME\$/g, norm(ctx.home));
  const isAbs = (p: string) => p.startsWith('/') || /^[A-Za-z]:\//.test(p);
  /** An absolute path; a relative one is relative to `base` (the project folder by default). */
  const abs = (p: string, base = folder) => {
    const m = norm(macros(p));
    return !m || isAbs(m) ? m : `${base}/${m.replace(/^\.\//, '')}`;
  };
  const stored = (p: string, base?: string) => storePath(abs(p, base), folder);
  /** Arguments may name the project folder too. */
  const args = (s: string | undefined) => splitArgs((s ?? '').replace(/\$PROJECT_DIR\$/g, WORKSPACE));
  const envs = () => {
    const out: Record<string, string> = {};
    for (const e of el.children.find((x) => x.tag === 'envs')?.children ?? []) if (e.tag === 'env' && e.attrs.name) out[e.attrs.name] = e.attrs.value ?? '';
    return out;
  };
  const withEnv = (env: Record<string, string>) => (Object.keys(env).length ? { env } : {});
  /** The folder of the dialog it is in there: the same folder here (`presentation.group`). */
  const inFolder = (config: LaunchConfig) => withGroup(config, el.attrs.folderName?.trim() ?? '');
  /** A working directory other than the project folder (the default of the debuggers). */
  const cwdOf = (p: string | undefined) => (p && abs(p) !== folder ? { cwd: stored(p) } : {});

  /** The Environment section of the Python types. */
  const python = (): LaunchConfig => {
    const out: LaunchConfig = {};
    const sdk = option('SDK_HOME');
    // A stale interpreter would break the configuration: then the default one runs it.
    if (sdk && option('IS_MODULE_SDK') !== 'true' && ctx.exists(abs(sdk))) out.python = stored(sdk);
    Object.assign(out, cwdOf(option('WORKING_DIRECTORY')));
    const env = envs();
    if (option('ADD_CONTENT_ROOTS') === 'true' || option('ADD_SOURCE_ROOTS') === 'true') {
      env.PYTHONPATH = env.PYTHONPATH ? `${WORKSPACE}${ctx.pathSep ?? ':'}${env.PYTHONPATH}` : WORKSPACE;
    }
    Object.assign(out, withEnv(env));
    const envFile = (option('ENV_FILES') ?? '').split(/[;\n]/).map((s) => s.trim()).find(Boolean);
    if (envFile) out.envFile = stored(envFile);
    if (args(option('INTERPRETER_OPTIONS')).length) out.pythonArgs = args(option('INTERPRETER_OPTIONS'));
    if (option('DEBUG_JUST_MY_CODE') === 'false') out.justMyCode = false;
    return out;
  };

  let config: LaunchConfig | undefined;
  let expected: Kind | undefined;
  switch (c.type) {
    case 'PythonConfigurationType': {
      const script = option('SCRIPT_NAME')?.trim();
      if (!script) return undefined;
      const parameters = args(option('PARAMETERS'));
      config = {
        type: 'debugpy', request: 'launch', ...(option('MODULE_MODE') === 'true' ? { module: script } : { program: stored(script) }),
        ...(parameters.length ? { args: parameters } : {}), console: 'integratedTerminal', ...python(),
      };
      break;
    }
    case 'Python.FastAPI': {
      const file = option('file');
      if (!file) return undefined;
      const appFile = abs(file);
      const common = python();
      const cwd = typeof common.cwd === 'string' ? abs(common.cwd.replace(WORKSPACE, folder)) : folder;
      const tool = (option('RUN_TOOL') ?? '').toLowerCase();
      const app = detectFastApiApp(ctx.read(appFile) ?? '') ?? 'app';
      const options = args(option('additionalOptions'));
      if (/fastapi|dev/.test(tool)) {
        const path = relative(appFile, cwd) ?? storePath(appFile, folder);
        config = { type: 'debugpy', request: 'launch', module: 'fastapi', args: ['dev', path, ...options], ...common, jinja: true };
      } else {
        const rel = relative(appFile, cwd);
        const module = (rel ?? baseName(appFile)).replace(/\.py$/, '').replace(/\/__init__$/, '').replace(/\//g, '.');
        const appDir = rel === null ? ['--app-dir', storePath(dirOf(appFile), folder)] : [];
        config = {
          type: 'debugpy', request: 'launch', module: tool.includes('hypercorn') ? 'hypercorn' : 'uvicorn',
          args: [`${module}:${app}`, ...appDir, ...options], ...common, jinja: true,
        };
      }
      expected = 'fastapi';
      break;
    }
    case 'Python.DjangoServer': {
      // Where manage.py is lives in the IDE's Django settings: the usual place is the project folder.
      const manage = `${folder}/manage.py`;
      if (!ctx.exists(manage)) return undefined;
      const host = option('host')?.trim() ?? '';
      const port = option('port')?.trim() ?? '';
      const addr = host && port ? `${host}:${port}` : port || (host ? `${host}:8000` : '');
      const command = option('useCustomRunCommand') === 'true' ? option('customRunCommand')?.trim() : '';
      config = {
        type: 'debugpy', request: 'launch', program: storePath(manage, folder),
        args: [command || 'runserver', ...(addr ? [addr] : []), ...(option('runNoReload') === 'true' ? ['--noreload'] : []), ...args(option('additionalOptions'))],
        django: true, autoStartBrowser: false, ...python(),
      };
      expected = 'django';
      break;
    }
    case 'Python.FlaskServer': {
      const target = option('target')?.trim();
      if (!target) return undefined;
      const common = python();
      const cwd = typeof common.cwd === 'string' ? abs(common.cwd.replace(WORKSPACE, folder)) : folder;
      const path = (option('targetType') ?? 'PATH').toUpperCase() === 'PATH';
      const app = path ? relative(abs(target), cwd) ?? stored(target) : target;
      const env = { FLASK_APP: app, ...(option('flaskDebug') === 'true' ? { FLASK_DEBUG: '1' } : {}), ...(common.env as Record<string, string> | undefined) };
      config = {
        type: 'debugpy', request: 'launch', module: 'flask', ...common, env,
        args: ['run', ...args(option('additionalOptions'))], jinja: true, autoStartBrowser: false,
      };
      expected = 'flask';
      break;
    }
    case 'tests': {
      if (!/^py\.?test$/i.test(c.factoryName)) return undefined; // unittest, nose…: no form here
      // Values are Python string literals: "PATH", "$PROJECT_DIR$/tests".
      const literal = (name: string) => option(name)?.replace(/^"([\s\S]*)"$/, '$1') ?? '';
      const targetType = literal('_new_targetType').toUpperCase();
      if (!targetType) return undefined;
      const target = literal('_new_target').trim();
      const keywords = literal('_new_keywords').trim();
      const list = [
        ...(target && targetType === 'PATH' ? [stored(target)] : target && targetType === 'PYTHON' ? [target, '--pyargs'] : []),
        ...(keywords ? ['-k', keywords] : []), ...args(literal('_new_parameters')), ...args(literal('_new_additionalArguments')),
      ];
      config = { type: 'debugpy', request: 'launch', module: 'pytest', ...(list.length ? { args: list } : {}), ...python() };
      expected = 'pytest';
      break;
    }
    case 'js.build_tools.npm': {
      const pkg = value('package-json');
      if (!pkg) return undefined;
      const command = value('command') || 'run';
      const scripts = (el.children.find((e) => e.tag === 'scripts')?.children ?? []).map((e) => e.attrs.value).filter(Boolean);
      const run = command === 'run' || command === 'run-script';
      if (run && scripts.length !== 1) return undefined; // several scripts at once have no counterpart
      const dir = dirOf(abs(pkg));
      const declared = /yarn|pnpm/.exec(value('package-manager') ?? '')?.[0];
      let pm = declared ?? 'npm';
      for (let d = dir; !declared; d = dirOf(d)) {
        if (ctx.exists(`${d}/pnpm-lock.yaml`)) pm = 'pnpm';
        else if (ctx.exists(`${d}/yarn.lock`)) pm = 'yarn';
        if (pm !== 'npm' || ctx.exists(`${d}/package-lock.json`) || d === folder || !d.startsWith(`${folder}/`)) break;
      }
      const extra = args(value('arguments'));
      config = {
        type: 'node', request: 'launch', runtimeExecutable: pm,
        runtimeArgs: [command, ...(run ? [scripts[0]] : []), ...(extra.length ? (pm === 'npm' ? ['--', ...extra] : extra) : [])],
        ...cwdOf(dir), ...withEnv(envs()), console: 'integratedTerminal', skipFiles: SKIP_NODE_INTERNALS,
      };
      expected = 'npm';
      break;
    }
    case 'NodeJSConfigurationType': {
      const file = el.attrs['path-to-js-file'];
      if (!file) return undefined;
      const wd = el.attrs['working-dir'] ? abs(el.attrs['working-dir']) : folder;
      const runtimeArgs = args(el.attrs['node-parameters']);
      const appArgs = args(el.attrs['application-parameters']);
      config = {
        type: 'node', request: 'launch', program: stored(file, wd), ...(runtimeArgs.length ? { runtimeArgs } : {}),
        ...(appArgs.length ? { args: appArgs } : {}), ...cwdOf(wd), ...withEnv(envs()), skipFiles: SKIP_NODE_INTERNALS,
      };
      expected = 'node';
      break;
    }
    case 'JavascriptDebugType': {
      if (!el.attrs.uri) return undefined;
      config = { type: 'chrome', request: 'launch', url: el.attrs.uri, webRoot: WORKSPACE };
      expected = 'browser';
      break;
    }
    case 'ChromiumRemoteDebugType': {
      const port = el.attrs.port;
      if (!port) return undefined;
      const host = el.attrs.host;
      config = { type: 'node', request: 'attach', ...(host && host !== 'localhost' ? { address: host } : {}), port: Number(port) || port, skipFiles: SKIP_NODE_INTERNALS };
      expected = 'nodeattach';
      break;
    }
    case 'CargoCommandRunConfiguration': {
      const command = option('command')?.trim();
      if (!command) return undefined;
      const def = typeDef('cargo')!;
      const backtrace = { SHORT: '1', FULL: 'full', NO: '0' }[(option('backtrace') ?? '').toUpperCase()] ?? '';
      const wd = option('workingDirectory');
      config = def.write(def.create('', { folder }), {
        command, cwd: wd ? abs(wd) : folder, env: Object.entries(envs()), backtrace, terminal: 'integrated',
      }, { folder });
      delete config.name;
      const sub = splitArgs(command)[0];
      const cargo = config.cargo as { filter?: unknown };
      // `cargo build`, `check`…: nothing to start. Tests without one target build several executables
      // and the debugger starts one.
      if (!['run', 'test', 'bench'].includes(sub) || (sub !== 'run' && !cargo.filter)) return undefined;
      expected = 'cargo';
      break;
    }
    case 'GoApplicationRunConfiguration': {
      const kind = value('kind') ?? 'FILE';
      const program = kind === 'FILE' ? value('filePath') : value('directory');
      if (!program) return undefined;
      const appArgs = args(value('parameters'));
      config = {
        type: 'go', request: 'launch', mode: 'auto', program: stored(program), ...(appArgs.length ? { args: appArgs } : {}),
        ...(value('go_parameters')?.trim() ? { buildFlags: value('go_parameters')!.trim() } : {}),
        ...cwdOf(value('working_directory')), ...withEnv(envs()),
      };
      expected = 'gobuild';
      break;
    }
    case 'GoTestRunConfiguration': {
      const dir = value('directory');
      if (!dir || !['DIRECTORY', 'PACKAGE'].includes(value('kind') ?? '')) return undefined;
      const pattern = value('pattern')?.trim();
      config = {
        type: 'go', request: 'launch', mode: 'test', program: stored(dir), ...(pattern ? { args: ['-test.run', pattern] } : {}),
        ...cwdOf(value('working_directory')), ...withEnv(envs()),
      };
      expected = 'gotest';
      break;
    }
    case 'Application': {
      const main = option('MAIN_CLASS_NAME')?.trim();
      if (!main) return undefined;
      const module = el.children.find((e) => e.tag === 'module')?.attrs.name;
      config = {
        type: 'java', request: 'launch', mainClass: main, ...(module ? { projectName: module } : {}),
        ...(option('VM_PARAMETERS')?.trim() ? { vmArgs: option('VM_PARAMETERS')!.trim() } : {}),
        ...(option('PROGRAM_PARAMETERS')?.trim() ? { args: option('PROGRAM_PARAMETERS')!.trim() } : {}),
        ...cwdOf(option('WORKING_DIRECTORY')), ...withEnv(envs()),
      };
      expected = 'java';
      break;
    }
    case 'Remote': {
      // Listening for the JVM to connect has no counterpart in the Java debugger.
      const port = option('PORT');
      if (!port || option('SERVER_MODE') === 'true') return undefined;
      config = { type: 'java', request: 'attach', hostName: option('HOST') || 'localhost', port: Number(port) || port };
      expected = 'jvmremote';
      break;
    }
    case 'CompoundRunConfigurationType': {
      const members = el.children.filter((e) => e.tag === 'toRun' && e.attrs.name && e.attrs.type).map((e) => jbKey({ type: e.attrs.type, name: e.attrs.name }));
      if (!members.length) return undefined;
      const name = jbImportName('compound', c.name);
      return { kind: 'compound', name, section: 'compounds', config: inFolder({ name, configurations: [] }), members };
    }
    default:
      return undefined; // Docker, Shell Script, Python Debug Server (pydevd, not debugpy)…
  }
  const kind = kindOf(config);
  if (kind === 'other' || (expected && kind !== expected)) return undefined;
  const name = jbImportName(kind, c.name);
  return { kind, name, section: 'configurations', config: inFolder({ name, ...config }) };
}
