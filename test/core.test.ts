// Tests for the pure parts: launch.json editing and form ↔ config mapping.
// Run: npm test
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyChanges, minimalEdit, readLaunch } from '../src/launchFile';
import { describeInterpreter, findInterpreters, resolveInterpreter } from '../src/python';
import {
  commonFromConfig, commonToConfig, detectFastApiApp, fastApiFromConfig, fastApiToConfig, joinArgs, type LaunchConfig,
  pythonFromConfig, pythonToConfig, splitArgs, storePath, uniqueName,
} from '../src/shared/forms';
import { detectConfigurations, signature } from '../src/shared/detect';
import { canRun, type Ctx, type Kind, kindOf, MENU, TYPES, typeDef, type Values } from '../src/shared/types';

const F = '/Users/me/Backend';

// ---------------------------------------------------------------- args
assert.deepEqual(splitArgs('--host 0.0.0.0  --reload'), ['--host', '0.0.0.0', '--reload']);
assert.deepEqual(splitArgs(`--name "a b" --q 'x y' c\\ d ""`), ['--name', 'a b', '--q', 'x y', 'c d', '']);
assert.equal(joinArgs(['--name', 'a b', 'x"y', '']), '--name "a b" "x\\"y" ""');
assert.deepEqual(splitArgs(joinArgs(['--name', 'a b', 'x"y', ''])), ['--name', 'a b', 'x"y', '']);

// ---------------------------------------------------------------- paths
assert.equal(storePath(`${F}/app/asgi.py`, F), '${workspaceFolder}/app/asgi.py');
assert.equal(storePath('/elsewhere/x.py', F), '/elsewhere/x.py');
assert.equal(storePath(F, F), '${workspaceFolder}');

// ---------------------------------------------------------------- kinds
assert.equal(kindOf({ type: 'debugpy', request: 'launch', module: 'uvicorn' }), 'fastapi');
assert.equal(kindOf({ type: 'debugpy', request: 'launch', module: 'fastapi', args: ['dev', 'main.py'] }), 'fastapi');
assert.equal(kindOf({ type: 'debugpy', request: 'launch', module: 'fastapi', args: ['run'] }), 'python');
assert.equal(kindOf({ type: 'debugpy', request: 'launch', program: '${file}' }), 'python');
assert.equal(kindOf({ type: 'debugpy', request: 'attach' }), 'pyremote');
assert.equal(kindOf({ type: 'node', request: 'launch' }), 'node');
assert.equal(kindOf({ name: 'All' }, 'compounds'), 'compound');

// ---------------------------------------------------------------- FastAPI: the user's JetBrains config
assert.equal(detectFastApiApp('import x\n\napp = FastAPI(title="t")\n'), 'app');
assert.equal(detectFastApiApp('api: FastAPI = fastapi.FastAPI()'), 'api');
assert.equal(detectFastApiApp('def f():\n    app = FastAPI()'), undefined);

const jb = { appFile: `${F}/app/asgi.py`, appName: '', server: 'uvicorn' as const, runOptions: '--host 0.0.0.0 --reload' };
const base = { name: 'Run', type: 'debugpy', request: 'launch', jinja: true };
let cfg = fastApiToConfig(base, jb, F, 'app');
assert.deepEqual(cfg, { name: 'Run', type: 'debugpy', request: 'launch', jinja: true, module: 'uvicorn', args: ['app.asgi:app', '--host', '0.0.0.0', '--reload'] });
// Back to the form: the detected name shows as "detect automatically".
assert.deepEqual(fastApiFromConfig(cfg, F, () => 'app'), jb);
assert.deepEqual(fastApiFromConfig(cfg, F, () => 'other').appName, 'app');
// Hypercorn and dev mode.
cfg = fastApiToConfig(base, { ...jb, server: 'hypercorn' }, F, 'app');
assert.deepEqual([cfg.module, cfg.args], ['hypercorn', ['app.asgi:app', '--host', '0.0.0.0', '--reload']]);
cfg = fastApiToConfig(base, { ...jb, server: 'dev', runOptions: '--port 8001' }, F, 'app');
assert.deepEqual([cfg.module, cfg.args], ['fastapi', ['dev', 'app/asgi.py', '--port', '8001']]);
assert.deepEqual(fastApiFromConfig(cfg, F), { ...jb, server: 'dev', runOptions: '--port 8001' });
cfg = fastApiToConfig(base, { ...jb, server: 'dev', appName: 'api', runOptions: '' }, F, 'app');
assert.deepEqual(cfg.args, ['dev', 'app/asgi.py', '--app', 'api']);
assert.equal(fastApiFromConfig(cfg, F).appName, 'api');
// A working directory moves the module path; a file outside it gets --app-dir.
cfg = fastApiToConfig({ ...base, cwd: '${workspaceFolder}/app' }, jb, F, 'app');
assert.deepEqual(cfg.args, ['asgi:app', '--host', '0.0.0.0', '--reload']);
cfg = fastApiToConfig(base, { ...jb, appFile: '/opt/svc/main.py' }, F, 'app');
assert.deepEqual(cfg.args, ['main:app', '--app-dir', '/opt/svc', '--host', '0.0.0.0', '--reload']);
assert.equal(fastApiFromConfig(cfg, F, () => 'app').appFile, '/opt/svc/main.py');

// ---------------------------------------------------------------- Python script / module
const script = { name: 'S', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/tool.py', args: ['-v', 'a b'] };
assert.deepEqual(pythonFromConfig(script, F), { target: 'script', script: `${F}/tool.py`, module: '', parameters: '-v "a b"' });
assert.deepEqual(pythonToConfig(script, { target: 'module', script: '', module: 'pkg.cli', parameters: '' }, F),
  { name: 'S', type: 'debugpy', request: 'launch', module: 'pkg.cli' });

// ---------------------------------------------------------------- common Python fields
const withEnv = { name: 'E', type: 'debugpy', env: { PYTHONPATH: '${workspaceFolder}:/x', DEBUG: '1' }, justMyCode: true };
let common = commonFromConfig(withEnv, F);
assert.equal(common.contentRoots, true);
assert.deepEqual(common.env, [['PYTHONPATH', '/x'], ['DEBUG', '1']]);
assert.deepEqual(commonToConfig(withEnv, common, F), withEnv, 'unchanged form gives the same config');
common = { ...common, contentRoots: false, justMyCode: false, python: `${F}/venv/bin/python`, interpreterOptions: '-X dev' };
assert.deepEqual(commonToConfig(withEnv, common, F), {
  name: 'E', type: 'debugpy', env: { PYTHONPATH: '/x', DEBUG: '1' }, justMyCode: false,
  python: '${workspaceFolder}/venv/bin/python', pythonArgs: ['-X', 'dev'],
});
const plain = { name: 'P', type: 'debugpy' };
assert.deepEqual(commonToConfig(plain, commonFromConfig(plain, F), F), plain, 'defaults are not written');
assert.deepEqual(commonToConfig(plain, { ...commonFromConfig(plain, F), contentRoots: true }, F),
  { name: 'P', type: 'debugpy', env: { PYTHONPATH: '${workspaceFolder}' } });

assert.equal(uniqueName('Run', ['Run', 'Run (1)']), 'Run (2)');

// ---------------------------------------------------------------- launch.json editing
const text = `{
  // my launch file
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run", // the API
      "type": "debugpy",
      "request": "launch",
      "module": "uvicorn",
      "args": ["app.asgi:app"]
    },
    {
      "name": "Old",
      "type": "node",
      "request": "launch"
    }
  ]
}
`;
let out = applyChanges(text, [
  { section: 'configurations', index: 0, name: 'Run', config: { name: 'Run', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.asgi:app', '--reload'], justMyCode: false } },
  { section: 'configurations', index: 1, name: 'Old' },
  { section: 'configurations', config: { name: 'New', type: 'node', request: 'launch', program: '${file}' } },
  { section: 'compounds', config: { name: 'Both', configurations: ['Run', 'New'] } },
]);
const parsed = readLaunch(out);
assert.equal(parsed.broken, false);
assert.deepEqual(parsed.configurations.map((c) => c.name), ['Run', 'New']);
assert.deepEqual(parsed.configurations[0].args, ['app.asgi:app', '--reload']);
assert.equal(parsed.configurations[0].justMyCode, false);
assert.deepEqual(parsed.compounds, [{ name: 'Both', configurations: ['Run', 'New'] }]);
assert.ok(out.includes('// my launch file') && out.includes('// the API'), 'comments survive');
assert.ok(/\n {6}"name": "New"/.test(out), 'new entry uses the file indentation');

// Stale index: the entry moved, it is found by name.
out = applyChanges(text, [{ section: 'configurations', index: 1, name: 'Run', config: { name: 'Run2', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.asgi:app'] } }]);
assert.deepEqual(readLaunch(out).configurations.map((c) => c.name), ['Run2', 'Old']);

// Missing or empty file.
out = applyChanges('', [{ section: 'configurations', config: { name: 'A', type: 'node', request: 'launch' } }]);
assert.deepEqual(readLaunch(out).configurations, [{ name: 'A', type: 'node', request: 'launch' }]);
assert.equal(readLaunch('{ "configurations": [ { "name": "x", } ], }').broken, false, 'trailing commas are fine');
assert.equal(readLaunch('{ "configurations": [ { "name": ').broken, true);

assert.deepEqual(minimalEdit('abcXdef', 'abcYYdef'), { start: 3, end: 4, text: 'YY' });
assert.equal(minimalEdit('same', 'same'), null);

// ---------------------------------------------------------------- configuration types (src/shared/types.ts)
const ctx: Ctx = { folder: F, detectedApp: () => 'app', scripts: (file) => (file === `${F}/package.json` ? ['build', 'dev', 'test'] : undefined) };
const def = (kind: Kind) => typeDef(kind)!;
const read = (kind: Kind, c: LaunchConfig) => def(kind).read(c, ctx);
/** The form with some fields changed, written back. */
const edit = (kind: Kind, c: LaunchConfig, changes: Values) => def(kind).write(c, { ...read(kind, c), ...changes }, ctx);
/** A form saved without changes gives the same configuration. */
const same = (kind: Kind, c: LaunchConfig) => {
  assert.equal(kindOf(c), kind, `${JSON.stringify(c)} is ${kind}`);
  assert.deepEqual(def(kind).write(c, read(kind, c), ctx), c, `${kind}: unchanged form, same config`);
};

// Every new configuration is recognized as its own type, and its form doesn't change it.
for (const t of TYPES) {
  const c = t.create('New', ctx);
  assert.equal(kindOf(c), t.kind, `a new ${t.label} is recognized`);
  same(t.kind, c);
  const fields = t.sections.flatMap((s) => s.fields.map((f) => f.labelSelect?.id ?? f.id));
  for (const id of fields) if (def(t.kind).sections.flatMap((s) => s.fields).find((f) => f.id === id)?.type !== 'static') assert.ok(id in read(t.kind, c), `${t.kind}: ${id} is read`);
}
assert.deepEqual(MENU.map((t) => t.label), [
  'Django Server', 'FastAPI', 'Flask Server', 'pytest', 'Python', 'Python Remote Debug',
  'Attach to Node.js', 'JavaScript Debug', 'Node.js', 'npm', 'Cargo', 'Go Build', 'Go Test', 'Application', 'Remote JVM Debug',
]);
assert.equal(kindOf({ type: 'node-terminal', request: 'launch', command: 'npm start' }), 'other');
assert.equal(kindOf({ type: 'chrome', request: 'attach', port: 9222 }), 'other');
assert.equal(kindOf({ type: 'node', request: 'attach', processId: '${command:PickProcess}' }), 'other');
assert.equal(kindOf({ type: 'lldb', request: 'launch', program: '${workspaceFolder}/a.out' }), 'other');
assert.equal(kindOf({ type: 'go', request: 'launch', mode: 'exec', program: './bin/app' }), 'other');
assert.equal(canRun({ type: 'debugpy', request: 'attach' }), false);
assert.equal(canRun({ name: 'All' }, 'compounds'), true);

// FastAPI and Python through the registry, as the dialog uses them.
same('fastapi', { name: 'Run', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.asgi:app', '--host', '0.0.0.0', '--reload'],
  python: '${workspaceFolder}/venv/bin/python', env: { PYTHONPATH: '${workspaceFolder}' }, justMyCode: false, jinja: true });
assert.equal(read('fastapi', { type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.asgi:app'] }).appName, '', 'detected name: detect automatically');
same('python', { name: 'Migrate', type: 'debugpy', request: 'launch', module: 'alembic', args: ['upgrade', 'head'], console: 'integratedTerminal' });
assert.deepEqual(edit('python', { name: 'S', type: 'debugpy', request: 'launch', program: '${file}' }, { target: 'module', module: 'pkg.cli' }),
  { name: 'S', type: 'debugpy', request: 'launch', module: 'pkg.cli' });

// Django Server.
const dj = { name: 'Django', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/manage.py', args: ['runserver', '0.0.0.0:8000', '--noreload', '--insecure'], django: true };
same('django', dj);
assert.deepEqual(
  [read('django', dj).manage, read('django', dj).host, read('django', dj).port, read('django', dj).noReload, read('django', dj).options],
  [`${F}/manage.py`, '0.0.0.0', '8000', true, '--insecure'],
);
assert.deepEqual(edit('django', dj, { host: '', port: '8001', noReload: false, options: '' }).args, ['runserver', '8001']);
assert.deepEqual(edit('django', dj, { host: '::1', noReload: false, options: '' }).args, ['runserver', '[::1]:8000']);
assert.equal(read('django', { ...dj, args: ['runserver', '[::1]:9000'] }).host, '::1');
assert.equal(edit('django', dj, { runBrowser: true }).autoStartBrowser, true);
same('django', { ...dj, args: ['runserver_plus', '8000'] });
assert.equal(read('django', { ...dj, args: ['runserver_plus'] }).command, 'runserver_plus');
assert.equal(kindOf({ ...dj, args: ['migrate'] }), 'python', 'other manage.py commands are Python scripts');

// Flask Server.
const fl = def('flask').create('Flask', ctx);
assert.deepEqual([read('flask', fl).targetType, read('flask', fl).script, read('flask', fl).debug, read('flask', fl).env], ['script', `${F}/app.py`, true, []]);
let flc = edit('flask', fl, { targetType: 'module', module: 'pkg.web', app: 'application', debug: false, env: [['DB', 'x']] });
assert.deepEqual(flc.env, { FLASK_APP: 'pkg.web:application', DB: 'x' });
assert.deepEqual([read('flask', flc).targetType, read('flask', flc).module, read('flask', flc).app], ['module', 'pkg.web', 'application']);
flc = edit('flask', fl, { targetType: 'custom', custom: 'pkg:create_app("dev")' });
assert.deepEqual([read('flask', flc).targetType, read('flask', flc).custom], ['custom', 'pkg:create_app("dev")']);
assert.equal(edit('flask', fl, { script: `${F}/web/app.py`, app: 'api' }).env && (edit('flask', fl, { script: `${F}/web/app.py`, app: 'api' }).env as Record<string, string>).FLASK_APP, 'web/app.py:api');
const flArgs = { name: 'F', type: 'debugpy', request: 'launch', module: 'flask', args: ['--app', 'hello', 'run', '--port', '5001'] };
same('flask', flArgs);
assert.deepEqual(edit('flask', flArgs, { module: 'hello2' }).args, ['--app', 'hello2', 'run', '--port', '5001']);

// pytest.
const pt = { name: 'T', type: 'debugpy', request: 'launch', module: 'pytest', args: ['${workspaceFolder}/tests', '-k', 'smoke', '-x'] };
same('pytest', pt);
assert.deepEqual([read('pytest', pt).script, read('pytest', pt).keywords, read('pytest', pt).params], [`${F}/tests`, 'smoke', '-x']);
same('pytest', { name: 'T', type: 'debugpy', request: 'launch', module: 'pytest', args: ['pkg.tests', '--pyargs'] });
assert.deepEqual(edit('pytest', pt, { targetType: 'module', module: 'pkg.tests', keywords: '' }).args, ['pkg.tests', '--pyargs', '-x']);
assert.deepEqual(edit('pytest', pt, { targetType: 'custom', keywords: '', params: '' }).args, undefined);

// Python Remote Debug.
const pr = def('pyremote').create('Remote', ctx);
assert.deepEqual(read('pyremote', pr).mappings, [[F, '.']]);
let prc = edit('pyremote', pr, { mode: 'listen', host: '0.0.0.0', port: '5679' });
assert.deepEqual([prc.listen, prc.connect], [{ host: '0.0.0.0', port: 5679 }, undefined]);
prc = edit('pyremote', pr, { mode: 'process' });
assert.deepEqual([prc.processId, prc.connect, prc.listen], ['${command:pickProcess}', undefined, undefined]);
assert.deepEqual([read('pyremote', { type: 'debugpy', request: 'attach', host: 'h', port: 1 }).host, read('pyremote', { type: 'debugpy', request: 'attach', host: 'h', port: 1 }).port], ['h', '1']);
assert.equal(edit('pyremote', pr, { justMyCode: false }).justMyCode, false);

// Node.js.
const nd = { name: 'N', type: 'node', request: 'launch', program: '${workspaceFolder}/src/index.js', args: 'a b', console: 'integratedTerminal' };
same('node', nd);
assert.equal(edit('node', nd, { args: 'a b c' }).args, 'a b c', 'a string stays a string');
assert.equal(edit('node', nd, { runtime: 'nodemon' }).runtimeExecutable, 'nodemon');
assert.equal(edit('node', nd, { runtime: `${F}/node_modules/.bin/tsx` }).runtimeExecutable, '${workspaceFolder}/node_modules/.bin/tsx');
assert.equal(edit('node', nd, { console: 'internalConsole' }).console, 'internalConsole', 'an explicit value stays');
assert.equal(edit('node', def('node').create('N', ctx), { console: 'internalConsole' }).console, undefined, 'the default is not written');

// npm.
assert.deepEqual(def('npm').create('N', ctx).runtimeArgs, ['run', 'dev'], 'a new npm configuration runs the dev script');
const vsNpm = { name: 'Launch via NPM', request: 'launch', runtimeArgs: ['run-script', 'debug'], runtimeExecutable: 'npm', skipFiles: ['<node_internals>/**'], type: 'node' };
same('npm', vsNpm);
assert.deepEqual([read('npm', vsNpm).command, read('npm', vsNpm).script, read('npm', vsNpm).packageJson], ['run-script', 'debug', `${F}/package.json`]);
assert.deepEqual(edit('npm', vsNpm, { command: 'run', script: 'dev', arguments: '--port 3000' }).runtimeArgs, ['run', 'dev', '--', '--port', '3000']);
assert.deepEqual(edit('npm', vsNpm, { command: 'run', script: 'dev', arguments: '--port 3000', pm: 'yarn' }).runtimeArgs, ['run', 'dev', '--port', '3000']);
assert.equal(read('npm', { ...vsNpm, runtimeArgs: ['run', 'dev', '--', '--port', '3000'] }).arguments, '--port 3000');
assert.equal(edit('npm', vsNpm, { packageJson: `${F}/web/package.json` }).cwd, '${workspaceFolder}/web');
assert.equal(edit('npm', vsNpm, { command: 'test' }).runtimeArgs && (edit('npm', vsNpm, { command: 'test' }).runtimeArgs as string[]).join(' '), 'test');
assert.equal(kindOf({ type: 'node', request: 'launch', runtimeExecutable: 'pnpm.cmd', runtimeArgs: ['dev'] }), 'npm');

// JavaScript Debug and Attach to Node.js.
const br = def('browser').create('B', ctx);
assert.equal(edit('browser', br, { browser: 'msedge' }).type, 'msedge');
assert.equal(edit('browser', { ...br, type: 'pwa-chrome' }, { browser: 'msedge' }).type, 'pwa-msedge');
assert.equal(edit('browser', { name: 'B', type: 'chrome', request: 'launch', url: 'x' }, { webRoot: F }).webRoot, undefined, 'the default web root is not added');
const na = def('nodeattach').create('A', ctx);
assert.deepEqual(edit('nodeattach', na, { host: 'box', port: '9230', restart: true }), { ...na, address: 'box', port: 9230, restart: true });
assert.equal(canRun(na), false);

// Cargo.
const ra = { name: "Debug executable 'foo'", type: 'lldb', request: 'launch', cargo: { args: ['build', '--bin=foo', '--package=foo'], filter: { name: 'foo', kind: 'bin' } }, args: [], cwd: '${workspaceFolder}' };
same('cargo', ra);
assert.equal(read('cargo', ra).command, 'run --bin=foo --package=foo');
assert.deepEqual(edit('cargo', ra, { command: 'run --bin=foo --package=foo -- --port 8080' }), { ...ra, args: ['--port', '8080'] }, 'program arguments only');
let cg = edit('cargo', ra, { command: 'test --lib -- --nocapture' });
assert.deepEqual([cg.cargo, cg.args], [{ args: ['test', '--no-run', '--lib'], filter: { kind: 'lib' } }, ['--nocapture']]);
assert.equal(read('cargo', cg).command, 'test --lib -- --nocapture');
cg = edit('cargo', ra, { command: 'test --package foo it_works -- --nocapture' });
assert.deepEqual([cg.cargo, cg.args], [{ args: ['test', '--no-run', '--package', 'foo'] }, ['it_works', '--nocapture']]);
assert.equal(read('cargo', cg).command, 'test --package foo it_works -- --nocapture');
cg = edit('cargo', def('cargo').create('C', ctx), { command: 'run --bin app', backtrace: '1' });
assert.deepEqual([cg.cargo, cg.env], [{ args: ['build', '--bin', 'app'], filter: { name: 'app', kind: 'bin' } }, { RUST_BACKTRACE: '1' }]);
assert.equal(read('cargo', cg).backtrace, '1');

// Go.
const gb = def('gobuild').create('G', ctx);
assert.equal(read('gobuild', gb).dir, '${fileDirname}');
let go = edit('gobuild', gb, { runKind: 'file', file: `${F}/cmd/app/main.go`, buildFlags: '-tags=dev' });
assert.deepEqual([go.program, go.buildFlags], ['${workspaceFolder}/cmd/app/main.go', '-tags=dev']);
assert.equal(read('gobuild', go).runKind, 'file');
const gt = { name: 'T', type: 'go', request: 'launch', mode: 'test', program: '${workspaceFolder}/pkg', args: ['-test.run', '^TestA$', '-test.v'] };
same('gotest', gt);
assert.deepEqual([read('gotest', gt).pattern, read('gotest', gt).args], ['^TestA$', '-test.v']);
assert.equal(read('gotest', { ...gt, args: ['-test.run=^TestB$'] }).pattern, '^TestB$');
go = edit('gotest', gt, { pattern: '' });
assert.deepEqual(go.args, ['-test.v']);

// Java.
const ja = { name: 'App', type: 'java', request: 'launch', mainClass: 'com.example.Main', projectName: 'app', args: ['--x'] };
same('java', ja);
assert.deepEqual(edit('java', ja, { vmArgs: '-Xmx1g -Dk="a b"', args: '--x --y' }), { ...ja, args: ['--x', '--y'], vmArgs: '-Xmx1g -Dk="a b"' });
const jr = def('jvmremote').create('R', ctx);
assert.equal(edit('jvmremote', jr, { port: '5006' }).port, 5006);
assert.equal(def('jvmremote').sections[0].fields.find((f) => f.id === 'jvmArgs')!.text!({ port: '5006' }), '-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=*:5006');


// ---------------------------------------------------------------- finding configurations in a project
{
  const P = '/w/product';
  const found = detectConfigurations({
    folder: P,
    files: {
      [`${P}/package.json`]: JSON.stringify({ name: 'product', private: true, packageManager: 'pnpm@9.1.0', scripts: { lint: 'eslint .' } }),
      [`${P}/apps/web/package.json`]: JSON.stringify({ scripts: { dev: 'vite', build: 'vite build', test: 'vitest', lint: 'eslint' } }),
      [`${P}/apps/admin/package.json`]: JSON.stringify({ scripts: { start: 'next start', 'dev:local': 'next dev' } }),
      [`${P}/node_modules/left-pad/package.json`]: JSON.stringify({ scripts: { dev: 'x' } }),
      [`${P}/backend/app/main.py`]: 'from fastapi import FastAPI\n\napi = FastAPI(title="x")\n',
      [`${P}/backend/tests/test_api.py`]: 'app = FastAPI()\n',
      [`${P}/backend/pyproject.toml`]: '[project]\nname = "backend"\n\n[tool.pytest.ini_options]\naddopts = "-q"\n',
      [`${P}/billing/app.py`]: 'import flask\napp = flask.Flask(__name__)\n',
      [`${P}/core/Cargo.toml`]: '[package]\nauthors = ["me"]\nname = "core"\n\n[[bin]]\nname = "core-cli"\npath = "src/cli.rs"\n',
      [`${P}/Cargo.toml`]: '[workspace]\nmembers = ["core"]\n',
      [`${P}/cmd/server/main.go`]: 'package main\n\nfunc main() {}\n',
      [`${P}/tools/gen/main.go`]: 'package gen\n',
    },
    paths: [
      `${P}/backend/.venv/bin/python`, `${P}/billing/requirements.txt`, `${P}/admin-site/manage.py`,
      `${P}/core/src/main.rs`, `${P}/core/src/bin/migrate.rs`, `${P}/.venv/lib/site-packages/x/main.py`,
    ],
  });
  const byName = Object.fromEntries(found.map((c) => [c.name, c]));
  assert.deepEqual(found.map((c) => [c.name, c.kind, c.checked]), [
    ['admin-site', 'django', true],
    ['admin: start', 'npm', true],
    ['admin: dev:local', 'npm', false],
    ['web: dev', 'npm', true],
    ['web: test', 'npm', false],
    ['backend', 'fastapi', true],
    ['backend: pytest in tests', 'pytest', false],
    ['billing', 'flask', true],
    ['go build server', 'gobuild', true],
    ['Run core-cli', 'cargo', true],
    ['Run core', 'cargo', true],
    ['Run migrate', 'cargo', true],
  ], 'what is found, sorted by place; build and lint scripts, the root lint and node_modules are not');
  assert.deepEqual(byName['web: dev'].config, {
    name: 'web: dev', type: 'node', request: 'launch', runtimeExecutable: 'pnpm', runtimeArgs: ['run', 'dev'],
    cwd: '${workspaceFolder}/apps/web', console: 'integratedTerminal', skipFiles: ['<node_internals>/**'],
  }, 'pnpm from the root packageManager');
  assert.deepEqual(byName.backend.config, {
    name: 'backend', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:api', '--reload'], jinja: true,
    cwd: '${workspaceFolder}/backend', python: '${workspaceFolder}/backend/.venv/bin/python',
  }, 'FastAPI: module path from the project root, its venv');
  assert.equal(byName.backend.where, 'backend/app/main.py');
  assert.deepEqual(byName['backend: pytest in tests'].config.args, ['${workspaceFolder}/backend/tests']);
  assert.deepEqual(byName.billing.config.env, { FLASK_APP: 'app.py', FLASK_DEBUG: '1' });
  assert.equal(byName.billing.config.cwd, '${workspaceFolder}/billing');
  assert.deepEqual(byName['admin-site'].config.program, '${workspaceFolder}/admin-site/manage.py');
  assert.deepEqual((byName['Run core'].config.cargo as { args: string[] }).args, ['build', '--bin=core', '--package=core'], 'a member of the Cargo workspace');
  assert.equal(byName['go build server'].config.program, '${workspaceFolder}/cmd/server');
  for (const c of found) {
    assert.equal(kindOf(c.config), c.kind, `${c.name} is recognized as ${c.kind}`);
    assert.equal(signature(c.kind, c.config, P), c.key, `${c.name}: the key is its signature`);
  }
  // A configuration already in launch.json, written differently, is the same one.
  const mine = { name: 'API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:api', '--host', '0.0.0.0'], cwd: '${workspaceFolder}/backend' };
  assert.equal(signature('fastapi', mine, P), byName.backend.key);
  const ra = { name: "Debug executable 'core'", type: 'lldb', request: 'launch', cargo: { args: ['build', '--bin=core', '--package=core'], filter: { name: 'core', kind: 'bin' } } };
  assert.equal(signature('cargo', ra, P), byName['Run core'].key);
  assert.equal(signature('npm', { type: 'node', request: 'launch', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], cwd: '${workspaceFolder}/apps/web' }, P), byName['web: dev'].key);

  // A standalone Cargo package outside the root gets its manifest; equal names get their place.
  const solo = detectConfigurations({
    folder: P,
    files: {
      [`${P}/svc/Cargo.toml`]: '[package]\nname = "svc"\n',
      [`${P}/a/main.go`]: 'package main\nfunc main() {}\n', [`${P}/b/a/main.go`]: 'package main\nfunc main() {}\n',
      [`${P}/package.json`]: JSON.stringify({ scripts: { dev: 'x' } }),
    },
    paths: [`${P}/svc/src/main.rs`, `${P}/yarn.lock`],
  });
  assert.deepEqual(solo.map((c) => c.name), ['go build a (a)', 'go build a (b/a)', 'dev', 'Run svc']);
  assert.deepEqual((solo.find((c) => c.name === 'Run svc')!.config.cargo as { args: string[] }).args, ['build', '--bin=svc', '--manifest-path=${workspaceFolder}/svc/Cargo.toml']);
  assert.equal(solo.find((c) => c.name === 'dev')!.config.runtimeExecutable, 'yarn');
  assert.equal(solo.find((c) => c.name === 'dev')!.config.cwd, undefined, 'the root package needs no cwd');
}

// Command lines kept as strings stay as typed; required ports get their usual values.
assert.equal(edit('node', nd, { args: '--name "a b"   c' }).args, '--name "a b"   c');
assert.deepEqual(edit('pyremote', pr, { port: '' }).connect, { host: 'localhost', port: 5678 });
assert.equal(edit('jvmremote', jr, { port: '' }).port, 5005);

// ---------------------------------------------------------------- Python interpreters (src/python.ts), with fake ones
async function interpreters(): Promise<void> {
  if (process.platform === 'win32') return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jbrw-test-'));
  try {
    const fake = (exe: string, version: string, venv: boolean) => {
      fs.mkdirSync(path.dirname(exe), { recursive: true });
      fs.writeFileSync(exe, `#!/bin/sh\necho "Python ${version}"\n`, { mode: 0o755 });
      if (venv) fs.writeFileSync(path.join(path.dirname(path.dirname(exe)), 'pyvenv.cfg'), 'home = /usr/bin\n');
    };
    fake(path.join(dir, 'backend/.venv/bin/python'), '3.12.1', true);
    fake(path.join(dir, 'venv/bin/python'), '3.11.15', true);
    fake(path.join(dir, 'tools/bin/python'), '3.10.2', false);
    fs.mkdirSync(path.join(dir, 'node_modules/.venv/bin'), { recursive: true });
    const found = await findInterpreters(dir);
    const ours = found.filter((i) => i.path.startsWith(dir)).map((i) => [path.relative(dir, i.path), i.version, i.label.replace(dir, '<dir>')]);
    assert.deepEqual(ours, [
      ['venv/bin/python', '3.11.15', 'Python 3.11 virtualenv at <dir>/venv'],
      ['backend/.venv/bin/python', '3.12.1', 'Python 3.12 virtualenv at <dir>/backend/.venv'],
    ], 'the environments of the folder, then those of its projects');
    // Picking a virtual environment folder, its bin, or the interpreter itself.
    const exe = path.join(dir, 'backend/.venv/bin/python');
    assert.equal(await resolveInterpreter(path.join(dir, 'backend/.venv')), exe);
    assert.equal(await resolveInterpreter(path.join(dir, 'backend/.venv/bin')), exe);
    assert.equal(await resolveInterpreter(exe), exe);
    assert.equal(await resolveInterpreter(path.join(dir, 'backend')), undefined, 'a project folder is not an environment');
    assert.equal((await describeInterpreter(path.join(dir, 'tools/bin/python')))?.label, `Python 3.10 interpreter at ${path.join(dir, 'tools/bin/python')}`);
    assert.equal(await describeInterpreter(path.join(dir, 'nope/python')), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

interpreters().then(() => console.log('core tests passed'), (e) => {
  console.error(e);
  process.exit(1);
});
