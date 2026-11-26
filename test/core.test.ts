// Tests for the pure parts: launch.json editing and form ↔ config mapping.
// Run: npm test
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyChanges, minimalEdit, readLaunch, reorder } from '../src/launchFile';
import { AnsiParser, findLinks } from '../src/shared/ansi';
import { commandLine } from '../src/shared/commandLine';
import { compoundMembers, endedBeforeReady, inTurn, outputHas, portNumber, waitingFor, waves, writeCompound } from '../src/shared/compound';
import { contextConfiguration, entryPoints } from '../src/shared/context';
import { statusIcon, TYPE_ICONS, typeIcon } from '../src/shared/icons';
import { type FileSystem, validateConfiguration } from '../src/shared/validate';
import { describeInterpreter, findInterpreters, resolveInterpreter } from '../src/python';
import {
  commonFromConfig, commonToConfig, detectFastApiApp, fastApiFromConfig, fastApiToConfig, groupName, joinArgs, type LaunchConfig,
  pythonFromConfig, pythonToConfig, splitArgs, storePath, uniqueName, withGroup,
} from '../src/shared/forms';
import { detectConfigurations, signature } from '../src/shared/detect';
import { convertJb, jbConfigurations, type JbContext, jbImportName, jbKey } from '../src/shared/jetbrains';
import { canRun, type Ctx, type Kind, kindOf, MENU, TYPES, typeDef, type Values } from '../src/shared/types';
import { parseXml } from '../src/shared/xml';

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

// The order of the entries (Sort Configurations, dragging in the dialog): each moves as written, with the
// comments above it; a comment on the line of the comma stays with the entry before it; entries not
// named keep their places.
const ordered = `{
  "version": "0.2.0",
  "configurations": [
    // the web front
    { "name": "Web", "type": "node" }, // after Web
    {
      "type": "node" // no name: not listed
    },

    /* the API */
    {
      "name": "API", // inside
      "type": "debugpy"
    },
    { "name": "Core", "type": "lldb" },
  ],
  "compounds": [{ "name": "All", "configurations": ["Web", "API"] }]
}
`;
out = reorder(ordered, 'configurations', ['API', 'Core', 'Web']);
assert.equal(readLaunch(out).broken, false);
assert.deepEqual(readLaunch(out).configurations.map((c) => c.name ?? '-'), ['API', '-', 'Core', 'Web']);
assert.ok(/\/\* the API \*\/\s*\{\s*"name": "API", \/\/ inside/.test(out), 'the comment above moves with its entry');
assert.ok(/\/\/ the web front\s*\{ "name": "Web"/.test(out), 'so does a line comment');
assert.ok(/"name": "API"[\s\S]*?\}, \/\/ after Web/.test(out), "the comment on the comma's line stays in its place");
assert.ok(/"Web", "type": "node" \}\s*,\s*\]/.test(out), 'the trailing comma stays');
assert.equal(reorder(ordered, 'configurations', ['Web', 'API', 'Core']), ordered, 'the same order changes nothing');
assert.equal(reorder(ordered, 'compounds', ['All']), ordered);
// With changes: a copy next to its original (it is added at the end, then moved), and a rename.
out = applyChanges(text, [
  { section: 'configurations', config: { name: 'Run (1)', type: 'debugpy', request: 'launch', module: 'uvicorn' } },
  { section: 'configurations', index: 1, name: 'Old', config: { name: 'Older', type: 'node', request: 'launch' } },
], { configurations: ['Run', 'Run (1)', 'Older'] });
assert.deepEqual(readLaunch(out).configurations.map((c) => c.name), ['Run', 'Run (1)', 'Older']);
assert.ok(out.includes('"name": "Run", // the API'), 'the moved entries keep their comments');

// Folders of the dialog: presentation.group, the rest of presentation stays.
assert.equal(groupName({ name: 'A', presentation: { group: 'Servers', order: 2 } }), 'Servers');
assert.equal(groupName({ name: 'A', presentation: { group: 3 } }), '');
assert.deepEqual(withGroup({ name: 'A' }, 'Servers'), { name: 'A', presentation: { group: 'Servers' } });
assert.deepEqual(withGroup({ name: 'A', presentation: { group: 'Servers', order: 2 } }, ''), { name: 'A', presentation: { order: 2 } });
assert.deepEqual(withGroup({ name: 'A', presentation: { group: 'Servers' } }, ''), { name: 'A' });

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
// A binary with subcommands, as Find Configurations in Project adds a package outside the root (the user's
// FleetFoot server): its subcommand after `--`, or right after the options, as `cargo run` takes it.
const ff = {
  name: 'Run fleetfoot-server', type: 'lldb', request: 'launch',
  cargo: { args: ['build', '--bin=fleetfoot-server', '--manifest-path=${workspaceFolder}/server/Cargo.toml'], filter: { name: 'fleetfoot-server', kind: 'bin' } },
  args: [], cwd: '${workspaceFolder}', sourceLanguages: ['rust'],
};
same('cargo', ff);
assert.equal(read('cargo', ff).command, 'run --bin=fleetfoot-server --manifest-path=${workspaceFolder}/server/Cargo.toml');
assert.deepEqual(edit('cargo', ff, { command: `${read('cargo', ff).command} -- serve --config dev.toml` }), { ...ff, args: ['serve', '--config', 'dev.toml'] });
assert.deepEqual(edit('cargo', ff, { command: `${read('cargo', ff).command} serve --config dev.toml` }), { ...ff, args: ['serve', '--config', 'dev.toml'] },
  'without --: the program\'s arguments too, not a build of "serve"');
assert.equal(read('cargo', { ...ff, args: ['serve', '--config', 'dev.toml'] }).command, `${read('cargo', ff).command} -- serve --config dev.toml`);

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

// ---------------------------------------------------------------- JetBrains run configurations (src/shared/jetbrains.ts)
{
  const doc = parseXml('<?xml version="1.0"?><a x="&quot;q&quot; &amp; &#10;&#x41;"><b/><!-- <d/> --><c y=\'1\'>text</c><e z="2"></a>');
  const a = doc.children[0];
  assert.deepEqual([a.tag, a.attrs.x, a.children.map((e) => e.tag), a.children[1].attrs.y], ['a', '"q" & \nA', ['b', 'c', 'e'], '1'], 'XML: entities, comments, unclosed');

  const W = '/w/Shop';
  // As in the user's .idea/workspace.xml (SalePortal: FastAPI, twice; ForgeVis: Cargo), with other values.
  const workspaceXml = `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="ChangeListManager"><list default="true" id="1" name="Changes" comment="" /></component>
  <component name="RunManager" selected="Python.FastAPI.Run">
    <configuration name="Run" type="Python.FastAPI">
      <option name="additionalOptions" value="--host 0.0.0.0 --reload" />
      <option name="file" value="$PROJECT_DIR$/app/main.py" />
      <module name="Shop" />
      <option name="ENV_FILES" value="" />
      <option name="INTERPRETER_OPTIONS" value="" />
      <option name="PARENT_ENVS" value="true" />
      <envs><env name="DB_URL" value="postgres://localhost/shop" /></envs>
      <option name="SDK_HOME" value="$PROJECT_DIR$/venv/bin/python" />
      <option name="SDK_NAME" value="Python 3.11 (Shop)" />
      <option name="WORKING_DIRECTORY" value="" />
      <option name="IS_MODULE_SDK" value="false" />
      <option name="ADD_CONTENT_ROOTS" value="true" />
      <option name="ADD_SOURCE_ROOTS" value="true" />
      <option name="DEBUG_JUST_MY_CODE" value="false" />
      <EXTENSION ID="PythonCoverageRunConfigurationExtension" runner="coverage.py" />
      <option name="RUN_TOOL" value="" />
      <option name="launchJavascriptDebuger" value="false" />
      <method v="2" />
    </configuration>
    <configuration name="Run" type="Python.FastAPI">
      <option name="file" value="$PROJECT_DIR$/other.py" />
    </configuration>
    <configuration name="Run forgevis" type="CargoCommandRunConfiguration" factoryName="Cargo Command">
      <option name="buildProfileId" value="dev" />
      <option name="command" value="run --package forgevis --bin forgevis" />
      <option name="workingDirectory" value="file://$PROJECT_DIR$" />
      <envs />
      <option name="emulateTerminal" value="true" />
      <option name="channel" value="DEFAULT" />
      <option name="backtrace" value="SHORT" />
      <method v="2"><option name="CARGO.BUILD_TASK_PROVIDER" enabled="true" /></method>
    </configuration>
    <configuration name="Test forgevis" type="CargoCommandRunConfiguration" factoryName="Cargo Command">
      <option name="command" value="test --workspace" />
      <option name="workingDirectory" value="file://$PROJECT_DIR$" />
    </configuration>
    <configuration name="dev" type="js.build_tools.npm" nameIsGenerated="true">
      <package-json value="$PROJECT_DIR$/web/package.json" />
      <command value="run" />
      <scripts><script value="dev" /></scripts>
      <node-interpreter value="project" />
      <envs />
      <method v="2" />
    </configuration>
    <configuration name="seed" type="PythonConfigurationType" factoryName="Python" temporary="true">
      <option name="SCRIPT_NAME" value="$PROJECT_DIR$/seed.py" />
    </configuration>
    <configuration default="true" type="PythonConfigurationType" factoryName="Python">
      <option name="SCRIPT_NAME" value="" />
    </configuration>
    <configuration name="migrate" type="PythonConfigurationType" factoryName="Python">
      <option name="SCRIPT_NAME" value="alembic" />
      <option name="MODULE_MODE" value="true" />
      <option name="PARAMETERS" value="upgrade head" />
      <option name="SDK_HOME" value="$PROJECT_DIR$/gone/bin/python" />
      <option name="WORKING_DIRECTORY" value="$PROJECT_DIR$/db" />
    </configuration>
    <configuration name="Docker" type="docker-deploy" factoryName="dockerfile" server-name="Docker" />
    <configuration name="All" type="CompoundRunConfigurationType">
      <toRun name="Run" type="Python.FastAPI" />
      <toRun name="dev" type="js.build_tools.npm" />
      <toRun name="Docker" type="docker-deploy" />
      <method v="2" />
    </configuration>
    <list><item itemvalue="Python.FastAPI.Run" /></list>
  </component>
</project>`;
  const shared = `<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="Billing" type="Application" factoryName="Application">
    <option name="MAIN_CLASS_NAME" value="com.shop.Billing" />
    <module name="billing" />
    <option name="VM_PARAMETERS" value="-Xmx512m" />
    <method v="2"><option name="Make" enabled="true" /></method>
  </configuration>
  <configuration name="server" type="NodeJSConfigurationType" path-to-js-file="src/server.js" working-dir="$PROJECT_DIR$/api" node-parameters="--inspect" application-parameters="--port 3000">
    <envs><env name="NODE_ENV" value="dev" /></envs>
  </configuration>
  <configuration name="Front" type="JavascriptDebugType" uri="http://localhost:5173" />
  <configuration name="JVM" type="Remote">
    <option name="HOST" value="box" />
    <option name="PORT" value="5006" />
    <option name="SERVER_MODE" value="false" />
  </configuration>
  <configuration name="Listen" type="Remote"><option name="PORT" value="5007" /><option name="SERVER_MODE" value="true" /></configuration>
  <configuration name="go build server" type="GoApplicationRunConfiguration" factoryName="Go Application">
    <module name="shop" />
    <working_directory value="$PROJECT_DIR$" />
    <kind value="PACKAGE" />
    <package value="shop/cmd/server" />
    <directory value="$PROJECT_DIR$/cmd/server" />
    <filePath value="$PROJECT_DIR$/cmd/server/main.go" />
    <parameters value="--port 8080" />
  </configuration>
  <configuration name="pytest in tests" type="tests" factoryName="py.test">
    <option name="_new_keywords" value="&quot;smoke&quot;" />
    <option name="_new_parameters" value="&quot;&quot;" />
    <option name="_new_additionalArguments" value="&quot;-x&quot;" />
    <option name="_new_target" value="&quot;$PROJECT_DIR$/tests&quot;" />
    <option name="_new_targetType" value="&quot;PATH&quot;" />
  </configuration>
  <configuration name="Unittests" type="tests" factoryName="Unittests"><option name="_new_targetType" value="&quot;PATH&quot;" /></configuration>
  <configuration name="shop" type="Python.DjangoServer" factoryName="Django server">
    <option name="host" value="0.0.0.0" />
    <option name="port" value="8000" />
    <option name="runNoReload" value="true" />
  </configuration>
  <configuration name="hooks" type="Python.FlaskServer">
    <option name="target" value="$PROJECT_DIR$/hooks/app.py" />
    <option name="targetType" value="PATH" />
    <option name="flaskDebug" value="true" />
  </configuration>
</component>`;
  const configs = jbConfigurations([workspaceXml, shared]);
  assert.deepEqual(configs.map((c) => c.name), ['Run', 'Run forgevis', 'Test forgevis', 'dev', 'migrate', 'Docker', 'All', 'Billing',
    'server', 'Front', 'JVM', 'Listen', 'go build server', 'pytest in tests', 'Unittests', 'shop', 'hooks'], 'no templates, temporary ones or repeats');
  const jctx: JbContext = {
    folder: W, home: '/Users/me',
    read: (p) => (p === `${W}/app/main.py` ? 'from fastapi import FastAPI\napi = FastAPI()\n' : undefined),
    exists: (p) => [`${W}/venv/bin/python`, `${W}/manage.py`].includes(p),
  };
  const conv = Object.fromEntries(configs.map((c) => [c.name, convertJb(c, jctx)]));
  const cfg = (name: string) => conv[name]?.config;
  assert.deepEqual(cfg('Run'), {
    name: 'FastAPI Run (from JB)', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:api', '--host', '0.0.0.0', '--reload'],
    python: '${workspaceFolder}/venv/bin/python', env: { DB_URL: 'postgres://localhost/shop', PYTHONPATH: '${workspaceFolder}' }, justMyCode: false, jinja: true,
  }, 'FastAPI: the app found in its file, the venv, content roots on PYTHONPATH');
  assert.deepEqual(cfg('Run forgevis'), {
    name: 'Cargo Run forgevis (from JB)', type: 'lldb', request: 'launch',
    cargo: { args: ['build', '--package', 'forgevis', '--bin', 'forgevis'], filter: { name: 'forgevis', kind: 'bin' } },
    cwd: '${workspaceFolder}', sourceLanguages: ['rust'], env: { RUST_BACKTRACE: '1' },
  }, 'Cargo: RustRover\'s command is the form\'s Command');
  assert.equal(conv['Test forgevis'], undefined, 'cargo test of the whole workspace: several executables, the debugger runs one');
  assert.deepEqual(cfg('dev'), {
    name: 'npm dev (from JB)', type: 'node', request: 'launch', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'],
    cwd: '${workspaceFolder}/web', console: 'integratedTerminal', skipFiles: ['<node_internals>/**'],
  });
  assert.deepEqual(cfg('migrate'), {
    name: 'Python migrate (from JB)', type: 'debugpy', request: 'launch', module: 'alembic', args: ['upgrade', 'head'],
    console: 'integratedTerminal', cwd: '${workspaceFolder}/db',
  }, 'a module; the interpreter that is gone is left out');
  assert.equal(conv.Docker, undefined);
  assert.deepEqual(conv.All, {
    kind: 'compound', name: 'Compound All (from JB)', section: 'compounds', config: { name: 'Compound All (from JB)', configurations: [] },
    members: [jbKey({ type: 'Python.FastAPI', name: 'Run' }), jbKey({ type: 'js.build_tools.npm', name: 'dev' }), jbKey({ type: 'docker-deploy', name: 'Docker' })],
  });
  assert.deepEqual(cfg('Billing'), { name: 'Application Billing (from JB)', type: 'java', request: 'launch', mainClass: 'com.shop.Billing', projectName: 'billing', vmArgs: '-Xmx512m' });
  assert.deepEqual(cfg('server'), {
    name: 'Node.js server (from JB)', type: 'node', request: 'launch', program: '${workspaceFolder}/api/src/server.js', runtimeArgs: ['--inspect'],
    args: ['--port', '3000'], cwd: '${workspaceFolder}/api', env: { NODE_ENV: 'dev' }, skipFiles: ['<node_internals>/**'],
  });
  assert.deepEqual(cfg('Front'), { name: 'JavaScript Debug Front (from JB)', type: 'chrome', request: 'launch', url: 'http://localhost:5173', webRoot: '${workspaceFolder}' });
  assert.deepEqual(cfg('JVM'), { name: 'Remote JVM Debug JVM (from JB)', type: 'java', request: 'attach', hostName: 'box', port: 5006 });
  assert.equal(conv.Listen, undefined, 'a JVM debugger that listens has no counterpart');
  assert.deepEqual(cfg('go build server'), {
    name: 'go build server (from JB)', type: 'go', request: 'launch', mode: 'auto', program: '${workspaceFolder}/cmd/server', args: ['--port', '8080'],
  });
  assert.deepEqual(cfg('pytest in tests'), {
    name: 'pytest in tests (from JB)', type: 'debugpy', request: 'launch', module: 'pytest', args: ['${workspaceFolder}/tests', '-k', 'smoke', '-x'],
  });
  assert.equal(conv.Unittests, undefined);
  assert.deepEqual(cfg('shop'), {
    name: 'Django Server shop (from JB)', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/manage.py',
    args: ['runserver', '0.0.0.0:8000', '--noreload'], django: true, autoStartBrowser: false,
  });
  assert.deepEqual(cfg('hooks'), {
    name: 'Flask Server hooks (from JB)', type: 'debugpy', request: 'launch', module: 'flask', env: { FLASK_APP: 'hooks/app.py', FLASK_DEBUG: '1' },
    args: ['run'], jinja: true, autoStartBrowser: false,
  });
  for (const [name, imp] of Object.entries(conv)) {
    if (imp && imp.section === 'configurations') assert.equal(kindOf(imp.config), imp.kind, `${name} opens in the ${imp.kind} form`);
  }
  assert.equal(jbImportName('django', 'Django: shop'), 'Django: shop (from JB)');
  assert.equal(jbImportName('gobuild', 'Google sync'), 'Go Build Google sync (from JB)', 'a whole word only');
  assert.equal(jbImportName('node', 'node server'), 'node server (from JB)');
  assert.equal(convertJb(configs.find((c) => c.name === 'shop')!, { ...jctx, exists: () => false }), undefined, 'Django without manage.py');
  // The folder of the IDE's dialog is the folder of ours: presentation.group.
  const foldered = jbConfigurations([`<component name="RunManager">
    <configuration name="api" type="Python.FastAPI" folderName="Servers"><option name="file" value="$PROJECT_DIR$/app/main.py" /></configuration>
    <configuration name="Both" type="CompoundRunConfigurationType" folderName="Sets"><toRun name="api" type="Python.FastAPI" /></configuration>
  </component>`]).map((c) => convertJb(c, jctx));
  assert.deepEqual(foldered.map((x) => [x?.kind, x?.config.presentation]), [['fastapi', { group: 'Servers' }], ['compound', { group: 'Sets' }]]);
}

// ---------------------------------------------------------------- console output (src/shared/ansi.ts)
{
  const p = new AnsiParser();
  const red = 'var(--vscode-terminal-ansiRed)';
  assert.deepEqual(p.feed('plain \x1b[31mred\x1b[0m done'), [{ text: 'plain ', style: {} }, { text: 'red', style: { fg: red } }, { text: ' done', style: {} }]);
  assert.deepEqual(p.feed('a\x1b[1;3'), [{ text: 'a', style: {} }], 'an escape sequence cut by the end of a chunk…');
  assert.deepEqual(p.feed('2mb'), [{ text: 'b', style: { bold: true, fg: 'var(--vscode-terminal-ansiGreen)' } }], '…is completed by the next one');
  assert.deepEqual(p.feed('\x1b[38;5;208mo\x1b[38;2;1;2;3mt\x1b[39;22m'), [
    { text: 'o', style: { bold: true, fg: 'rgb(255, 135, 0)' } }, { text: 't', style: { bold: true, fg: 'rgb(1, 2, 3)' } }]);
  assert.deepEqual(p.feed('\x1b]0;title\x07x\x1b[2Ky'), [{ text: 'xy', style: {} }], 'titles and cursor movement are dropped');
  assert.deepEqual(new AnsiParser().feed('\x1b[91mbright\x1b[m'), [{ text: 'bright', style: { fg: 'var(--vscode-terminal-ansiBrightRed)' } }]);

  const links = (s: string) => findLinks(s).map((l) => [s.slice(l.start, l.end), l.url ?? `${l.path}:${l.line}${l.col ? `:${l.col}` : ''}`]);
  assert.deepEqual(links('INFO:     Uvicorn running on http://127.0.0.1:8001 (Press CTRL+C to quit)'), [['http://127.0.0.1:8001', 'http://127.0.0.1:8001']]);
  const pkey = '/Users/me/venv/lib/python3.9/site-packages/paramiko/pkey.py';
  assert.deepEqual(links(`${pkey}:82: CryptographyDeprecationWarning: TripleDES`), [[`${pkey}:82`, `${pkey}:82`]]);
  assert.deepEqual(links('  File "/app/main.py", line 12, in <module>'), [['/app/main.py', '/app/main.py:12']]);
  assert.deepEqual(links('    at Object.<anonymous> (/srv/app.js:10:15)'), [['/srv/app.js:10:15', '/srv/app.js:10:15']]);
  assert.deepEqual(links('  --> src/main.rs:10:5'), [['src/main.rs:10:5', 'src/main.rs:10:5']]);
  assert.deepEqual(links('see app.py:7 and file:///home/u/x.mjs:3:7'), [['app.py:7', 'app.py:7'], ['/home/u/x.mjs:3:7', '/home/u/x.mjs:3:7']]);
  assert.deepEqual(links('debugpy listening on 127.0.0.1:54382 at 12:30:45, Django version 4.2.16, settings.base:1'), [], 'addresses, times, versions');
  assert.deepEqual(links('docs (https://x.dev/a_(b)), more: https://y.dev/c.'), [['https://x.dev/a_(b)', 'https://x.dev/a_(b)'], ['https://y.dev/c', 'https://y.dev/c']]);
}

// ---------------------------------------------------------------- ⌃⇧R: what the caret is on (src/shared/context.ts)
{
  const P = '/w/app';
  const at = (file: string, text: string, line: number, cargo?: { dir: string; name: string; member: boolean }) =>
    contextConfiguration({ file: `${P}/${file}`, text, line, folder: P, cargo });
  const lineOf = (text: string, what: string) => text.split('\n').findIndex((l) => l.includes(what));

  // Python script: its folder and the project on PYTHONPATH, as PyCharm does; at the root, as it is.
  assert.deepEqual(at('tools/seed.py', 'print(1)\n', 0), { kind: 'python', name: 'seed', config: {
    name: 'seed', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/tools/seed.py', console: 'integratedTerminal',
    cwd: '${workspaceFolder}/tools', env: { PYTHONPATH: '${workspaceFolder}' } } });
  assert.deepEqual(at('main.py', 'x = 1\n', 0)?.config, { name: 'main', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/main.py', console: 'integratedTerminal' });
  assert.equal(at('checks.py', 'def test_db():\n    pass\n', 1)?.kind, 'python', 'test functions in a file pytest wouldn\'t pick up: a script');

  // pytest: the test under the caret, its class, the class, the whole file.
  const tests = [
    'import pytest', '', 'def helper():', '    return 1', '', 'def test_login():', '    assert helper()', '',
    'class TestCart:', '    def setup_method(self):', '        pass', '', '    def test_add(self):', '        assert True', '',
  ].join('\n');
  const pt = (line: number) => at('tests/test_shop.py', tests, line);
  assert.deepEqual([pt(lineOf(tests, 'assert helper()'))?.name, pt(lineOf(tests, 'assert helper()'))?.config.args], ['pytest for test_shop.test_login', ['${workspaceFolder}/tests/test_shop.py::test_login']]);
  assert.deepEqual(pt(lineOf(tests, 'assert True'))?.config.args, ['${workspaceFolder}/tests/test_shop.py::TestCart::test_add']);
  assert.equal(pt(lineOf(tests, 'pass'))?.name, 'pytest for test_shop.TestCart', 'a helper method of a test class: the class');
  assert.equal(pt(lineOf(tests, 'return 1'))?.name, 'pytest in test_shop.py', 'a helper function: the file');
  assert.equal(pt(0)?.name, 'pytest in test_shop.py');

  // JavaScript and TypeScript files; not tests or declarations.
  assert.deepEqual(at('src/server.ts', 'console.log(1)\n', 0)?.config, { name: 'server.ts', type: 'node', request: 'launch', program: '${workspaceFolder}/src/server.ts', skipFiles: ['<node_internals>/**'] });
  assert.equal(at('src/a.test.ts', '', 0), undefined);
  assert.equal(at('src/types.d.ts', '', 0), undefined);

  // Go: the main package, the test under the caret, all the tests of the package.
  assert.deepEqual(at('cmd/server/main.go', 'package main\n\nfunc main() {\n}\n', 3)?.config, { name: 'go build server', type: 'go', request: 'launch', mode: 'auto', program: '${workspaceFolder}/cmd/server' });
  assert.equal(at('lib/util.go', 'package lib\n\nfunc main() {}\n', 0), undefined);
  const gotests = 'package auth\n\nimport "testing"\n\nfunc TestLogin(t *testing.T) {\n\tt.Log(1)\n}\n\nfunc helper() {}\n';
  assert.deepEqual(at('auth/auth_test.go', gotests, lineOf(gotests, 't.Log'))?.config, {
    name: 'TestLogin in auth', type: 'go', request: 'launch', mode: 'test', program: '${workspaceFolder}/auth', args: ['-test.run', '^TestLogin$'] });
  assert.equal(at('auth/auth_test.go', gotests, lineOf(gotests, 'helper'))?.name, 'go test auth');

  // Rust: a binary, the test under the caret, the tests of the library; the package of a workspace.
  const cargo = { dir: P, name: 'engine', member: false };
  const cargoArgs = (r: ReturnType<typeof at>) => [r?.name, (r?.config.cargo as { args: string[] } | undefined)?.args, r?.config.args];
  assert.deepEqual(cargoArgs(at('src/main.rs', 'fn main() {\n}\n', 0, cargo)), ['Run engine', ['build', '--package', 'engine', '--bin', 'engine'], undefined]);
  const rust = 'pub fn add(a: i32) -> i32 { a }\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn adds() {\n        assert_eq!(1, 1);\n    }\n}\n';
  assert.deepEqual(cargoArgs(at('src/math.rs', rust, lineOf(rust, 'assert_eq')!, cargo)), ['Test adds', ['test', '--no-run', '--package', 'engine', '--lib'], ['adds']]);
  assert.deepEqual(cargoArgs(at('src/math.rs', rust, 0, cargo)), ['Test math', ['test', '--no-run', '--package', 'engine', '--lib'], undefined]);
  assert.deepEqual(cargoArgs(at('svc/src/bin/migrate.rs', 'fn main() {}\n', 0, { dir: `${P}/svc`, name: 'svc', member: false })),
    ['Run migrate', ['build', '--manifest-path', '${workspaceFolder}/svc/Cargo.toml', '--bin', 'migrate'], undefined], 'a package outside the root: its manifest');
  assert.equal(at('src/main.rs', 'fn main() {}\n', 0), undefined, 'no Cargo package');
  for (const r of [at('src/main.rs', 'fn main() {\n}\n', 0, cargo), at('tools/seed.py', '', 0), pt(6)]) assert.equal(kindOf(r!.config), r!.kind);

  // "▷ Run | Debug" lines.
  assert.deepEqual(entryPoints('a.py', 'import x\n\nif __name__ == "__main__":\n    main()\n'), [2]);
  assert.deepEqual(entryPoints('cmd/main.go', 'package main\n\nfunc main() {\n}\n'), [2]);
  assert.deepEqual(entryPoints('lib.go', 'package lib\nfunc main() {}\n'), []);
}

// ---------------------------------------------------------------- errors in the form (src/shared/validate.ts)
{
  const P = '/w/app';
  const files: Record<string, string> = {
    [`${P}/venv/bin/python`]: '', [`${P}/app/main.py`]: 'app = FastAPI()', [`${P}/manage.py`]: '', [`${P}/tests/test_a.py`]: '',
    [`${P}/web/package.json`]: JSON.stringify({ scripts: { dev: 'vite' } }), [`${P}/src/index.js`]: '',
  };
  const dirs = new Set([P, `${P}/tests`, `${P}/web`, `${P}/cmd/server`, `${P}/app`]);
  const fsys: FileSystem = { isFile: (p) => p in files, isDir: (p) => dirs.has(p), read: (p) => files[p], home: '/Users/me' };
  const check = (kind: Kind, c: LaunchConfig) => validateConfiguration(kind, c, P, fsys);
  const py = { type: 'debugpy', request: 'launch' };
  assert.deepEqual(check('python', { ...py, program: '${file}' }), {}, '${file} is known only when it runs');
  assert.deepEqual(check('python', { ...py, program: '${workspaceFolder}/gone.py' }), { error: `Script file not found: ${P}/gone.py` });
  assert.deepEqual(check('python', { ...py, module: 'alembic', python: '${workspaceFolder}/venv/bin/python' }), {});
  assert.deepEqual(check('python', { ...py, module: 'alembic', python: '${workspaceFolder}/.venv/bin/python' }), { error: `Python interpreter not found: ${P}/.venv/bin/python` });
  assert.deepEqual(check('python', { ...py, module: 'x', cwd: '${workspaceFolder}/nope', envFile: '${workspaceFolder}/.env' }),
    { error: `Working directory not found: ${P}/nope`, warning: `Env file not found: ${P}/.env` });
  assert.deepEqual(check('fastapi', { ...py, module: 'uvicorn', args: ['app.main:app'] }), {});
  assert.deepEqual(check('fastapi', { ...py, module: 'uvicorn', args: ['api.main:app'] }), { error: `Application file not found: ${P}/api/main.py` });
  assert.deepEqual(check('fastapi', { ...py, module: 'uvicorn', args: ['--reload'] }), { error: 'Specify the application file' });
  assert.deepEqual(check('django', { ...py, program: '${workspaceFolder}/manage.py', args: ['runserver'] }), {});
  assert.deepEqual(check('pytest', { ...py, module: 'pytest', args: ['${workspaceFolder}/tests/test_a.py::test_x'] }), {}, 'a test in a file that is there');
  assert.deepEqual(check('pytest', { ...py, module: 'pytest', args: ['${workspaceFolder}/spec'] }), { error: `Test target not found: ${P}/spec` });
  const npmc = { type: 'node', request: 'launch', runtimeExecutable: 'npm', cwd: '${workspaceFolder}/web' };
  assert.deepEqual(check('npm', { ...npmc, runtimeArgs: ['run', 'dev'] }), {});
  assert.deepEqual(check('npm', { ...npmc, runtimeArgs: ['run', 'start'] }), { error: "No script 'start' in web/package.json" });
  assert.deepEqual(check('npm', { ...npmc, cwd: '${workspaceFolder}/api', runtimeArgs: ['run', 'dev'] }).error, `Working directory not found: ${P}/api`);
  assert.deepEqual(check('node', { type: 'node', request: 'launch', program: '${workspaceFolder}/src/index.js', runtimeExecutable: 'nodemon' }), {}, 'a runtime on PATH');
  assert.deepEqual(check('node', { type: 'node', request: 'launch', program: '${workspaceFolder}/src/main.js' }), { error: `JavaScript file not found: ${P}/src/main.js` });
  assert.deepEqual(check('gobuild', { type: 'go', request: 'launch', mode: 'auto', program: '${workspaceFolder}/cmd/server' }), {});
  assert.deepEqual(check('gotest', { type: 'go', request: 'launch', mode: 'test', program: '${workspaceFolder}/pkg' }), { error: `Directory not found: ${P}/pkg` });
  assert.deepEqual(check('java', { type: 'java', request: 'launch' }), { error: 'Specify the main class' });
  assert.deepEqual(check('other', { type: 'cppdbg', request: 'launch', cwd: '${workspaceFolder}' }), {});
}

// ---------------------------------------------------------------- the start order of a compound (src/shared/compound.ts)
{
  const platform = {
    name: 'Platform', stopAll: true,
    configurations: ['Core', { name: 'Migrate', folder: 'db' }, 'Backend', 'Web'],
    waitFor: { Core: { port: 7000 }, Migrate: { exit: true }, Backend: { output: 'Application startup complete' }, Web: { port: '5173' }, Gone: { port: 1 } },
  };
  const members = compoundMembers(platform);
  assert.deepEqual(members, [
    { name: 'Core', wait: { port: 7000 } },
    { name: 'Migrate', folder: 'db', wait: { exit: true } },
    { name: 'Backend', wait: { output: 'Application startup complete' } },
    { name: 'Web', wait: { port: 5173 } },
  ], 'members in order, with their folder and what they are waited for; a wait for a name not in the list is dropped');
  // What isn't a wait is nothing to wait for.
  assert.deepEqual(compoundMembers({ configurations: ['A', 'B', '', 7], waitFor: { A: { port: 'x' }, B: 'port 1' } }), [{ name: 'A' }, { name: 'B' }]);
  assert.deepEqual(compoundMembers({ configurations: ['toString'], waitFor: {} }), [{ name: 'toString' }], 'names that are Object properties');
  assert.deepEqual([portNumber(7000), portNumber(' 8000 '), portNumber(':80'), portNumber('localhost:5432'), portNumber('0'), portNumber('70000'), portNumber('80a')],
    [7000, 8000, 80, 5432, undefined, undefined, undefined]);
  // Written back: the folder's member as an object, the last one's wait left out (nothing starts after it).
  const written = writeCompound(platform, members);
  assert.deepEqual(written.configurations, platform.configurations);
  assert.deepEqual(written.waitFor, { Core: { port: 7000 }, Migrate: { exit: true }, Backend: { output: 'Application startup complete' } });
  assert.equal(written.stopAll, true, 'the rest of the compound stays');
  assert.deepEqual(Object.keys(written), ['name', 'stopAll', 'configurations', 'waitFor'], 'in its place');
  const reordered = writeCompound(platform, [members[2], members[0]]);
  assert.deepEqual([reordered.configurations, reordered.waitFor], [['Backend', 'Core'], { Backend: { output: 'Application startup complete' } }]);
  assert.equal('waitFor' in writeCompound(platform, [{ name: 'A' }, { name: 'B', wait: { port: 1 } }]), false, 'no waits, no waitFor');
  // Started in turn only when someone waits; groups end with the member the next ones wait for.
  assert.equal(inTurn(members), true);
  assert.equal(inTurn([{ name: 'A' }, { name: 'B', wait: { port: 1 } }]), false, "the last one's wait changes nothing");
  assert.deepEqual(waves([{ name: 'A' }, { name: 'B', wait: { port: 1 } }, { name: 'C' }, { name: 'D', wait: { exit: true } }, { name: 'E' }, { name: 'F' }]).map((w) => w.map((m) => m.name)),
    [['A', 'B'], ['C', 'D'], ['E', 'F']]);
  assert.deepEqual(waves(members).map((w) => w.map((m) => m.name)), [['Core'], ['Migrate'], ['Backend'], ['Web']]);
  assert.deepEqual(waves([{ name: 'A' }, { name: 'B' }]).length, 1);
  assert.equal(waitingFor(members[0]), 'waiting for port 7000 (Core)');
  assert.equal(waitingFor(members[1]), 'waiting for Migrate to finish');
  assert.equal(waitingFor(members[2]), 'waiting for “Application startup complete” in Backend');
  assert.equal(endedBeforeReady(members[0], 1), "'Core' ended with exit code 1 before port 7000 opened");
  assert.equal(endedBeforeReady(members[1], 2), "'Migrate' finished with exit code 2");
  assert.equal(endedBeforeReady(members[2]), "'Backend' ended before printing “Application startup complete”");
  // The text to wait for, the program's colors aside.
  assert.equal(outputHas('\x1b[32mINFO\x1b[0m:     Application startup \x1b[1mcomplete\x1b[0m.\n', 'INFO:     Application startup complete'), true);
  assert.equal(outputHas('Application startup', 'Application startup complete'), false);
}

// ---------------------------------------------------------------- icons of types (src/shared/icons.ts)
{
  const icons = JSON.parse(fs.readFileSync('package.json', 'utf8')).contributes.icons as Record<string, { default: { fontCharacter: string } }>;
  for (const name of TYPE_ICONS) assert.ok(fs.existsSync(`resources/types/${name}.svg`), `resources/types/${name}.svg`);
  // The font is built from a glyph for every icon package.json contributes, each at a code point of its own.
  for (const id of Object.keys(icons)) assert.ok(fs.existsSync(`resources/glyphs/${id.replace(/^jbrw-/, '')}.svg`), id);
  assert.equal(new Set(Object.values(icons).map((i) => i.default.fontCharacter)).size, Object.keys(icons).length);
  // Every type has its icon in the status bar: ours from the font, or a codicon.
  for (const kind of [...TYPES.map((t) => t.kind), 'compound', 'other'] as Kind[]) {
    const id = statusIcon(kind);
    assert.ok(!id.startsWith('jbrw-') || id in icons, `${kind}: ${id}`);
  }
  assert.equal(statusIcon('fastapi'), 'jbrw-fastapi');
  assert.equal(statusIcon('pyremote'), 'jbrw-python');
  assert.equal(statusIcon('other', 'pwa-node'), 'jbrw-node');
  assert.equal(statusIcon('other', 'cppdbg', true), 'plug');
  assert.deepEqual(typeIcon('compound'), { codicon: 'layers' });
  assert.deepEqual(typeIcon('other', 'msedge'), { codicon: 'globe' });
}

// ---------------------------------------------------------------- the first line of a tab: the command (src/shared/commandLine.ts)
{
  const onPath: Record<string, string> = { node: '/usr/local/bin/node', npm: '/opt/homebrew/bin/npm', cargo: '/Users/me/.cargo/bin/cargo', go: '/usr/local/go/bin/go' };
  const which = (n: string) => onPath[n];
  const py = '/Users/me/Backend/.venv/bin/python';
  // FastAPI as PyCharm prints it, from the resolved configuration: the Python Debugger fills in `python`.
  assert.equal(commandLine({ type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:app', '--reload'], python: py }, { which }),
    `${py} -m uvicorn app.main:app --reload`);
  // Django: the interpreter options, the script and its arguments.
  assert.equal(commandLine({ type: 'debugpy', request: 'launch', program: '/Users/me/shop/manage.py', args: ['runserver', '0.0.0.0:8000'], python: py, pythonArgs: ['-X', 'dev'] }),
    `${py} -X dev /Users/me/shop/manage.py runserver 0.0.0.0:8000`);
  // A path with a space is quoted; arguments written as a string stay as written.
  assert.equal(commandLine({ type: 'debugpy', request: 'launch', program: '/Users/me/My App/run.py', args: '--port 1 "a b"', python: py }),
    `${py} "/Users/me/My App/run.py" --port 1 "a b"`);
  assert.equal(commandLine({ type: 'debugpy', request: 'launch', module: 'pytest' }, { which: () => '/usr/bin/python' }), '/usr/bin/python -m pytest');
  // Node.js and npm, with the program from PATH, as JetBrains IDEs show it.
  assert.equal(commandLine({ type: 'pwa-node', request: 'launch', program: '/w/app.js', runtimeArgs: ['--inspect-brk'], args: ['x'] }, { which }),
    '/usr/local/bin/node --inspect-brk /w/app.js x');
  assert.equal(commandLine({ type: 'node', request: 'launch', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'] }, { which }), '/opt/homebrew/bin/npm run dev');
  assert.equal(commandLine({ type: 'node', request: 'launch', runtimeExecutable: 'yarn', runtimeArgs: ['dev'] }, { which }), 'yarn dev', 'not on PATH: the name');
  // Cargo as RustRover writes it, whatever CodeLLDB builds; a plain executable.
  assert.equal(commandLine({ type: 'lldb', request: 'launch', cargo: { args: ['build', '--bin=core'], filter: { name: 'core', kind: 'bin' } }, args: ['--port', '7000'] }, { which }),
    '/Users/me/.cargo/bin/cargo run --bin=core -- --port 7000');
  assert.equal(commandLine({ type: 'lldb', request: 'launch', program: '/w/target/debug/core', args: ['-v'] }), '/w/target/debug/core -v');
  // Go: a package, a test, a test file.
  assert.equal(commandLine({ type: 'go', request: 'launch', mode: 'auto', program: '/w/cmd/server', args: ['-p', '1'] }, { which }), '/usr/local/go/bin/go run /w/cmd/server -p 1');
  assert.equal(commandLine({ type: 'go', request: 'launch', mode: 'test', program: '/w/pkg', args: ['-test.run', '^TestX$'] }, { which }),
    '/usr/local/go/bin/go test /w/pkg -test.run ^TestX$');
  assert.equal(commandLine({ type: 'go', request: 'launch', program: '/w/pkg/x_test.go' }), 'go test /w/pkg/x_test.go');
  // Java, with the class path the Java Debugger resolved.
  assert.equal(commandLine({ type: 'java', request: 'launch', mainClass: 'app.Main', vmArgs: '-Xmx1g', classPaths: ['$Auto', '/w/bin', '/w/lib/a.jar'], javaExec: '/jdk/bin/java' }),
    '/jdk/bin/java -Xmx1g -cp /w/bin:/w/lib/a.jar app.Main');
  // Nothing to show: attaching, a browser, a debugger it doesn't know.
  assert.equal(commandLine({ type: 'debugpy', request: 'attach', connect: { port: 5678 } }), undefined);
  assert.equal(commandLine({ type: 'node', request: 'launch' }), undefined);
  assert.equal(commandLine({ type: 'chrome', request: 'launch', url: 'http://localhost:8080' }), undefined);
  assert.equal(commandLine({ type: 'php', request: 'launch', program: '/w/index.php' }), undefined);
}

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
