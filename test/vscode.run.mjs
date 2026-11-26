// Smoke test of the built extension inside a real VS Code with a throwaway profile: the user's own
// settings, extensions and windows are not touched, but a VS Code window shows up for half a minute.
// The Python Debugger and Python extensions, if installed, are loaded from ~/.vscode/extensions as
// development extensions too, so the Python checks can run.
// Run: npm run test:vscode   (macOS, VS Code in /Applications)
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Short base path: VS Code puts an IPC socket into --user-data-dir and sockets are limited to ~103 chars.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jbrw-')));

// The Python Debugger and the Python extension it depends on, from the user's extensions (read only).
const extensions = path.join(os.homedir(), '.vscode', 'extensions');
const installed = (prefix) => (fs.existsSync(extensions) ? fs.readdirSync(extensions).filter((d) => d.startsWith(prefix)).sort().pop() : undefined);
const pythonExtensions = [installed('ms-python.debugpy-'), installed('ms-python.python-')];
const debugpy = pythonExtensions.every(Boolean);
const python = (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'python3')).find((p) => fs.existsSync(p));

function makeWorkspace(dir) {
  fs.mkdirSync(path.join(dir, '.vscode'), { recursive: true });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  // A small product for Find Configurations in Project: a front, a FastAPI backend with its venv, a Rust
  // core, a Go service, and dependencies that must not count.
  write('web/package.json', JSON.stringify({ scripts: { dev: 'node ../quick.js', build: 'echo build' } }));
  write('web/node_modules/dep/package.json', JSON.stringify({ scripts: { dev: 'x' } }));
  write('backend/pyproject.toml', '[project]\nname = "backend"\n');
  write('backend/app/main.py', 'from fastapi import FastAPI\n\napp = FastAPI()\n');
  write('backend/.venv/bin/python', '');
  write('backend/.venv/lib/python3.11/site-packages/x/main.py', 'app = FastAPI()\n');
  write('core/Cargo.toml', '[package]\nname = "core"\nversion = "0.1.0"\n');
  write('core/src/main.rs', 'fn main() {}\n');
  write('cmd/server/main.go', 'package main\n\nfunc main() {}\n');
  // Run configurations of PyCharm / WebStorm, to come over by themselves (see vscode.itest.cjs).
  write('.idea/workspace.xml', jetbrainsWorkspace(''));
  write('quick.js', "console.log('quick done');\n");
  // ⌃⇧R: a file without a configuration, and a Python entry point for "▷ Run".
  write('tools/hello.js', "console.log('hello from a temporary configuration');\n");
  write('tools/entry.py', "def main():\n    print('entry')\n\n\nif __name__ == \"__main__\":\n    main()\n");
  write('long.js', "setInterval(() => {}, 1000);\nconsole.log('long started');\n");
  // A breakpoint a while after the start (line 3).
  write('later.js', "setInterval(() => {}, 1000);\nsetTimeout(() => {\n  console.log('stopped here');\n}, 2500);\n");
  write('quick.py', "print('python done')\n");
  // Current File on a file with nothing to run.
  write('notes.md', '# Notes\n');
  // Compounds started in turn: a server that opens its port after a while, and a client to start after it.
  write('order/server.js', "const net = require('net');\nconsole.log('server starting');\n"
    + "setTimeout(() => net.createServer((s) => s.end()).listen(9471, '127.0.0.1', () => console.log('server ready on 9471')), 1500);\n");
  write('order/client.js', "console.log('client started');\n");
  write('package.json', JSON.stringify({ name: 'ws', private: true, scripts: { quick: 'node quick.js' } }, null, 2));
  const skipFiles = ['<node_internals>/**'];
  write('.vscode/launch.json', JSON.stringify({
    version: '0.2.0',
    configurations: [
      // As the dialog creates them (src/shared/types.ts), with the files filled in.
      { name: 'Node: quick', type: 'node', request: 'launch', program: '${workspaceFolder}/quick.js', skipFiles },
      { name: 'Node: long', type: 'node', request: 'launch', program: '${workspaceFolder}/long.js', skipFiles },
      { name: 'Node: later', type: 'node', request: 'launch', program: '${workspaceFolder}/later.js', skipFiles },
      { name: 'npm: quick', type: 'node', request: 'launch', runtimeExecutable: 'npm', runtimeArgs: ['run', 'quick'], console: 'integratedTerminal', skipFiles },
      { name: 'Attach', type: 'node', request: 'attach', port: 9339, skipFiles },
      // A file that isn't there: it doesn't start, it says so.
      { name: 'Broken', type: 'node', request: 'launch', program: '${workspaceFolder}/missing.js', skipFiles },
      // The interpreter as the form writes it when one is chosen: no waiting for interpreter discovery.
      { name: 'Python: quick', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/quick.py', console: 'integratedTerminal', python },
      // In a folder of the dialog (presentation.group): the widget lists them under it.
      { name: 'Order: server', type: 'node', request: 'launch', program: '${workspaceFolder}/order/server.js', skipFiles, presentation: { group: 'Servers' } },
      { name: 'Order: client', type: 'node', request: 'launch', program: '${workspaceFolder}/order/client.js', skipFiles, presentation: { group: 'Servers' } },
    ],
    // Members that wait for each other (src/shared/compound.ts), and one with a broken member.
    compounds: [
      { name: 'By port', configurations: ['Order: server', 'Order: client'], waitFor: { 'Order: server': { port: 9471 } } },
      { name: 'By output', configurations: ['Order: server', 'Order: client'], waitFor: { 'Order: server': { output: 'server ready' } } },
      { name: 'After exit', configurations: ['Node: quick', 'Order: client'], waitFor: { 'Node: quick': { exit: true } } },
      { name: 'Never ready', configurations: ['Node: quick', 'Order: client'], waitFor: { 'Node: quick': { port: 9472 } } },
      { name: 'Waiting', configurations: ['Node: long', 'Order: client'], waitFor: { 'Node: long': { port: 9473 } } },
      { name: 'Stop all', configurations: ['Order: server', 'Node: long'], stopAll: true, waitFor: { 'Order: server': { port: 9471 } } },
      { name: 'With broken', configurations: ['Order: client', 'Broken'] },
    ],
  }, null, 2));
  return dir;
}

/**
 * .idea/workspace.xml with a FastAPI app, an npm script, one launch.json has already (npm: quick), a
 * Docker one (no counterpart) and a compound of them. `more`: configurations added later.
 */
export function jetbrainsWorkspace(more) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="RunManager">
    <configuration name="Run" type="Python.FastAPI" folderName="Backends">
      <option name="additionalOptions" value="--reload" />
      <option name="file" value="$PROJECT_DIR$/backend/app/main.py" />
      <option name="SDK_HOME" value="$PROJECT_DIR$/backend/.venv/bin/python" />
      <option name="WORKING_DIRECTORY" value="$PROJECT_DIR$/backend" />
      <option name="IS_MODULE_SDK" value="false" />
      <option name="ADD_CONTENT_ROOTS" value="false" />
      <method v="2" />
    </configuration>
    <configuration name="dev" type="js.build_tools.npm">
      <package-json value="$PROJECT_DIR$/web/package.json" />
      <command value="run" />
      <scripts><script value="dev" /></scripts>
    </configuration>
    <configuration name="quick" type="js.build_tools.npm">
      <package-json value="$PROJECT_DIR$/package.json" />
      <command value="run" />
      <scripts><script value="quick" /></scripts>
    </configuration>
    <configuration name="Docker" type="docker-deploy" factoryName="dockerfile" />
    <configuration name="All" type="CompoundRunConfigurationType">
      <toRun name="Run" type="Python.FastAPI" />
      <toRun name="dev" type="js.build_tools.npm" />
      <toRun name="Docker" type="docker-deploy" />
    </configuration>${more}
  </component>
</project>
`;
}

// Started from a VS Code terminal or extension these would make Code run as plain Node / talk to that VS Code.
const env = { ...process.env };
for (const k of Object.keys(env)) if (k === 'ELECTRON_RUN_AS_NODE' || k.startsWith('VSCODE_')) delete env[k];

let failures = 0;
try {
  const userData = path.join(tmp, 'user');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({ 'debug.openDebug': 'neverOpen', 'debug.internalConsoleOptions': 'neverOpen' }));
  const out = path.join(tmp, 'results.json');
  const ws = makeWorkspace(path.join(tmp, 'ws'));
  const r = spawnSync(CODE, [
    `--user-data-dir=${userData}`, `--extensions-dir=${path.join(tmp, 'extensions')}`,
    `--extensionDevelopmentPath=${root}`,
    ...(debugpy && python ? pythonExtensions.map((d) => `--extensionDevelopmentPath=${path.join(extensions, d)}`) : []),
    `--extensionTestsPath=${path.join(root, 'test', 'vscode.itest.cjs')}`,
    '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', ws,
  ], { env: { ...env, JBRW_ITEST_OUT: out, JBRW_ITEST_PYTHON: debugpy && python ? '1' : '' }, stdio: 'ignore', timeout: 240_000 });
  if (!fs.existsSync(out)) {
    console.log(`FAIL VS Code finished without results (exit ${r.status}${r.error ? `, ${r.error.message}` : ''})`);
    failures++;
  } else {
    for (const c of JSON.parse(fs.readFileSync(out, 'utf8'))) {
      console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.label}${c.ok ? '' : `  → ${JSON.stringify(c.detail)}`}`);
      if (!c.ok) failures++;
    }
    if (!debugpy) console.log('skip Python: the Python Debugger and Python extensions (ms-python.debugpy, ms-python.python) are not installed');
    else if (!python) console.log('skip Python: no python3 on PATH');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
