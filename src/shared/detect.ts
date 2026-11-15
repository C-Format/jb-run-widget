// Finding run configurations in a project: npm scripts, FastAPI / Flask / Django apps, pytest, Cargo
// binaries and Go main packages. The extension collects the facts (src/detect.ts); this turns them into
// launch.json entries. Pure code (no `vscode`, no DOM): used by the extension, the dialog and the tests.
import {
  argList, baseName, detectFastApiApp, dirOf, expandPath, type LaunchConfig, norm, relative, storePath, WORKSPACE,
} from './forms';
import { type Kind, typeDef } from './types';

/** What the scan of one workspace folder found. Paths are absolute, with forward slashes. */
export interface ProjectFacts {
  folder: string;
  /** Contents of the files the rules read: package.json, Cargo.toml, candidate .py and main.go files, pyproject.toml… */
  files: Record<string, string>;
  /** Other paths that exist: lock files, Python project files, test files, Rust sources, venv interpreters. */
  paths: string[];
}

export interface Candidate {
  /** What it runs (see `signature`): the same for an equivalent configuration already in launch.json. */
  key: string;
  kind: Kind;
  name: string;
  config: LaunchConfig;
  /** Where it was found, relative to the folder ("web/package.json"). */
  where: string;
  /** Proposed: checked in the list. Services are; builds, linters and tests aren't. */
  checked: boolean;
}

/**
 * What a configuration runs, for finding the ones already in launch.json: the app file, the package.json
 * and script, the binary… Undefined for kinds that aren't detected.
 */
export function signature(kind: Kind, c: LaunchConfig, folder: string): string | undefined {
  const def = typeDef(kind);
  if (!def) return undefined;
  const v = def.read(c, { folder: norm(folder) });
  const s = (id: string) => (typeof v[id] === 'string' ? (v[id] as string).trim() : '');
  const cwd = expandPath(c.cwd, norm(folder)) || norm(folder);
  switch (kind) {
    case 'npm': return `npm|${s('packageJson')}|${s('script') || s('command')}`;
    case 'fastapi': return `fastapi|${s('appFile')}`;
    case 'django': return `django|${s('manage')}`;
    case 'flask': return `flask|${cwd}|${s('script') || s('module') || s('custom')}`;
    case 'pytest': return `pytest|${cwd}|${s('script') || s('module')}`;
    case 'cargo': {
      const cargo = c.cargo as { filter?: { name?: string; kind?: string } } | undefined;
      const bin = cargo?.filter?.name ?? /(?:^|\s)--bin[= ](\S+)/.exec(s('command'))?.[1] ?? '';
      return `cargo|${s('command').split(' ')[0]}|${bin}`;
    }
    case 'gobuild': return `go|${s(s('runKind') === 'file' ? 'file' : 'dir')}`;
    case 'gotest': return `gotest|${s('dir')}|${s('pattern')}`;
    case 'python': return `python|${s('target') === 'module' ? s('module') : s('script')}`;
    case 'node': return `node|${s('program')}`;
    default: return undefined;
  }
}

/** How a configuration is started: its arguments, runtime arguments and Cargo command. */
export function argsOf(c: LaunchConfig): string {
  const cargo = Array.isArray(c.cargo) ? c.cargo : (c.cargo as { args?: unknown } | undefined)?.args;
  return JSON.stringify([argList(c.args), argList(c.runtimeArgs), argList(cargo)]);
}

/** The same thing run the same way: the same app, script or binary, with the same arguments. */
export function sameRun(kind: Kind, a: LaunchConfig, otherKind: Kind, b: LaunchConfig, folder: string): boolean {
  if (kind !== otherKind) return false;
  const signed = signature(kind, a, folder);
  return !!signed && signed === signature(otherKind, b, folder) && argsOf(a) === argsOf(b);
}

const SKIP_DIR = /(^|\/)(node_modules|\.git|\.venv|venv|env|site-packages|__pycache__|dist|build|out|target|vendor|testdata)(\/|$)/;
const isTestPath = (p: string) => /(^|\/)(tests?|testing)\//.test(p) || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(p);
const PY_MARKERS = /^(pyproject\.toml|requirements[^/]*\.txt|setup\.py|setup\.cfg|Pipfile|manage\.py)$/;
const SKIP_NODE_INTERNALS = ['<node_internals>/**'];

export function detectConfigurations(facts: ProjectFacts): Candidate[] {
  const folder = norm(facts.folder).replace(/\/$/, '');
  const rel = (p: string) => (p === folder ? '' : relative(p, folder) ?? p);
  const known = [...new Set([...Object.keys(facts.files), ...facts.paths].map(norm))];
  // Interpreters of virtual environments only need to exist; the sources are looked for outside such folders.
  const exists = new Set(known);
  const all = known.filter((p) => !SKIP_DIR.test(rel(p)));
  const text = (p: string) => facts.files[p] ?? facts.files[norm(p)];
  const store = (p: string) => storePath(p, folder);
  /** The directory's name, or '' for the folder itself (its entries need no prefix). */
  const context = (dir: string) => (dir === folder ? '' : baseName(dir));
  /** Directories from `dir` up to the folder. */
  const upwards = (dir: string) => {
    const out: string[] = [];
    for (let d = dir; ; d = dirOf(d)) {
      out.push(d);
      if (d === folder || !d.startsWith(`${folder}/`)) break;
    }
    return out;
  };
  const out: Candidate[] = [];
  const add = (kind: Kind, name: string, config: LaunchConfig, where: string, checked: boolean) => {
    const key = signature(kind, config, folder);
    if (key && !out.some((c) => c.key === key)) out.push({ key, kind, name, config: { name, ...config }, where, checked });
  };

  // ---- Python: the project root of a file is the nearest directory with pyproject.toml, requirements.txt…
  const pyRoots = new Set(all.filter((p) => PY_MARKERS.test(baseName(p))).map(dirOf));
  const pyRootOf = (file: string) => upwards(dirOf(file)).find((d) => pyRoots.has(d)) ?? folder;
  /** The project's virtual environment, else the folder's. */
  const venvOf = (root: string) => {
    for (const dir of root === folder ? [folder] : [root, folder]) {
      for (const env of ['.venv', 'venv', 'env']) {
        for (const exe of ['bin/python', 'Scripts/python.exe']) {
          if (exists.has(`${dir}/${env}/${exe}`)) return `${dir}/${env}/${exe}`;
        }
      }
    }
    return undefined;
  };
  /** cwd and python of a Python configuration in `root`. */
  const pyPlace = (root: string): LaunchConfig => {
    const venv = venvOf(root);
    return { ...(root !== folder ? { cwd: store(root) } : {}), ...(venv ? { python: store(venv) } : {}) };
  };
  const pyName = (root: string, fallback: string) => context(root) || fallback;

  for (const file of all.filter((p) => p.endsWith('.py') && text(p) !== undefined && !isTestPath(rel(p))).sort()) {
    const source = text(file)!;
    const root = pyRootOf(file);
    const path = relative(file, root) ?? baseName(file);
    const fastapi = detectFastApiApp(source);
    if (fastapi) {
      const module = path.replace(/\.py$/, '').replace(/\/__init__$/, '').replace(/\//g, '.');
      add('fastapi', pyName(root, 'FastAPI'), {
        type: 'debugpy', request: 'launch', module: 'uvicorn', args: [`${module}:${fastapi}`, '--reload'], jinja: true, ...pyPlace(root),
      }, rel(file), true);
      continue;
    }
    const flask = /^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(?:flask\.)?Flask\s*\(/m.exec(source)?.[1];
    if (flask) {
      add('flask', pyName(root, 'Flask'), {
        type: 'debugpy', request: 'launch', module: 'flask', env: { FLASK_APP: flask === 'app' ? path : `${path}:${flask}`, FLASK_DEBUG: '1' },
        args: ['run', '--no-debugger', '--no-reload'], jinja: true, autoStartBrowser: false, ...pyPlace(root),
      }, rel(file), true);
    }
  }

  for (const manage of all.filter((p) => baseName(p) === 'manage.py').sort()) {
    const dir = dirOf(manage);
    add('django', pyName(dir, 'Django'), {
      type: 'debugpy', request: 'launch', program: store(manage), args: ['runserver'], django: true, autoStartBrowser: false, ...pyPlace(dir),
    }, rel(manage), true);
  }

  // pytest: a project with test files or a pytest configuration; its tests/ folder is the target.
  const testFiles = all.filter((p) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(p));
  const pytestConfigured = (root: string) => exists.has(`${root}/pytest.ini`) || exists.has(`${root}/conftest.py`)
    || /^\[tool\.pytest/m.test(text(`${root}/pyproject.toml`) ?? '') || /^\[(tool:)?pytest\]/m.test(text(`${root}/setup.cfg`) ?? '') || /^\[pytest\]/m.test(text(`${root}/tox.ini`) ?? '');
  const testRoots = new Set([...testFiles.map(pyRootOf), ...[...pyRoots, folder].filter(pytestConfigured)]);
  for (const root of [...testRoots].sort()) {
    const tests = ['tests', 'test'].map((d) => `${root}/${d}`).find((d) => testFiles.some((f) => f.startsWith(`${d}/`)));
    const ctx = context(root);
    add('pytest', `${ctx ? `${ctx}: ` : ''}pytest in ${tests ? baseName(tests) : ctx || baseName(folder)}`, {
      type: 'debugpy', request: 'launch', module: 'pytest', ...(tests ? { args: [store(tests)] } : {}), ...pyPlace(root),
    }, rel(tests ?? root) || '.', false);
  }

  // ---- npm: the scripts that start something; the package manager from the lock file or packageManager.
  const managerOf = (dir: string, pkg: Record<string, unknown>) => {
    const declared = /^(npm|yarn|pnpm)@/.exec(String(pkg.packageManager ?? ''))?.[1];
    if (declared) return declared;
    for (const d of upwards(dir)) {
      if (exists.has(`${d}/pnpm-lock.yaml`)) return 'pnpm';
      if (exists.has(`${d}/yarn.lock`)) return 'yarn';
      if (exists.has(`${d}/package-lock.json`)) return 'npm';
      const root = d === dir ? undefined : parseJson(text(`${d}/package.json`));
      const rootDeclared = /^(npm|yarn|pnpm)@/.exec(String(root?.packageManager ?? ''))?.[1];
      if (rootDeclared) return rootDeclared;
    }
    return 'npm';
  };
  for (const file of all.filter((p) => baseName(p) === 'package.json' && text(p) !== undefined).sort()) {
    const pkg = parseJson(text(file));
    const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts as object) : [];
    const runnable = scripts.filter((s) => /^(dev|start|serve|preview|watch|test)$/.test(s) || /(^|:)(dev|start|serve)(:|$)/.test(s));
    if (!runnable.length) continue;
    const main = ['dev', 'start', 'serve'].find((s) => runnable.includes(s)) ?? runnable.find((s) => /dev|start|serve/.test(s));
    const dir = dirOf(file);
    const ctx = context(dir);
    const pm = managerOf(dir, pkg!);
    for (const script of [...runnable].sort((a, b) => Number(b === main) - Number(a === main))) {
      add('npm', ctx ? `${ctx}: ${script}` : script, {
        type: 'node', request: 'launch', runtimeExecutable: pm, runtimeArgs: ['run', script],
        ...(dir !== folder ? { cwd: store(dir) } : {}), console: 'integratedTerminal', skipFiles: SKIP_NODE_INTERNALS,
      }, rel(file), script === main);
    }
  }

  // ---- Cargo: a configuration per binary of each package, as RustRover names them ("Run app").
  const workspaceRoot = tomlSections(text(`${folder}/Cargo.toml`) ?? '').some((s) => s.header === '[workspace]');
  for (const manifest of all.filter((p) => baseName(p) === 'Cargo.toml' && text(p) !== undefined).sort()) {
    const sections = tomlSections(text(manifest)!);
    const pkg = tomlString(sections.find((s) => s.header === '[package]')?.body, 'name');
    if (!pkg) continue; // a virtual workspace manifest
    const dir = dirOf(manifest);
    const bins = sections.filter((s) => s.header === '[[bin]]').map((s) => tomlString(s.body, 'name')).filter((n): n is string => !!n);
    if (exists.has(`${dir}/src/main.rs`)) bins.push(pkg);
    for (const p of all) {
      const m = new RegExp(`^${escapeRe(dir)}/src/bin/([^/]+?)(?:\\.rs|/main\\.rs)$`).exec(p);
      if (m) bins.push(m[1]);
    }
    const where = dir === folder ? [] : workspaceRoot ? [`--package=${pkg}`] : [`--manifest-path=${store(manifest)}`];
    for (const bin of [...new Set(bins)]) {
      add('cargo', `Run ${bin}`, {
        type: 'lldb', request: 'launch', cargo: { args: ['build', `--bin=${bin}`, ...where], filter: { name: bin, kind: 'bin' } },
        args: [], cwd: WORKSPACE, sourceLanguages: ['rust'],
      }, rel(manifest), true);
    }
  }

  // ---- Go: main packages, as GoLand names them ("go build server").
  for (const file of all.filter((p) => baseName(p) === 'main.go' && text(p) !== undefined).sort()) {
    const source = text(file)!;
    if (!/^package main\b/m.test(source) || !/^func main\s*\(/m.test(source)) continue;
    const dir = dirOf(file);
    add('gobuild', `go build ${baseName(dir)}`, { type: 'go', request: 'launch', mode: 'auto', program: store(dir) }, rel(file), true);
  }

  // Equal names get the place they were found in.
  const clashing = new Set(out.filter((c) => out.filter((o) => o.name === c.name).length > 1));
  for (const c of clashing) {
    c.name = `${c.name} (${c.where.includes('/') ? c.where.slice(0, c.where.lastIndexOf('/')) : c.where || '.'})`;
    c.config.name = c.name;
  }
  return out.sort((a, b) => a.where.localeCompare(b.where) || Number(b.checked) - Number(a.checked));
}

/** The sections of a TOML file: "[package]", "[[bin]]"… with their lines. Enough to read Cargo.toml. */
export function tomlSections(toml: string): { header: string; body: string }[] {
  const out = [{ header: '', body: '' }];
  for (const line of toml.split(/\r?\n/)) {
    const m = /^\s*(\[\[?[^\]]+\]\]?)\s*(#.*)?$/.exec(line);
    if (m) out.push({ header: m[1].replace(/\s+/g, ''), body: '' });
    else out[out.length - 1].body += `${line}\n`;
  }
  return out;
}

export function tomlString(body: string | undefined, key: string): string | undefined {
  return body === undefined ? undefined : new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(body)?.[1];
}

function parseJson(s: string | undefined): Record<string, unknown> | undefined {
  try {
    const v = s === undefined ? undefined : JSON.parse(s);
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
