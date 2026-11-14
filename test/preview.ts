// Renders the Run/Debug Configurations dialog outside VS Code for visual checks: HTML pages that load
// media/dialog.* with the PyCharm Dark theme colors, real debugger schemas and mock configurations.
// Run: npm run preview -- <outDir>, then screenshot <outDir>/preview-*.html with headless Chrome.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'jsonc-parser';
import { collectDebuggers } from '../src/debuggers';
import type { LaunchConfig } from '../src/shared/forms';
import type { DialogState } from '../src/shared/protocol';
import { kindOf } from '../src/shared/types';

const outDir = path.resolve(process.argv[2] ?? 'out/preview');
fs.mkdirSync(outDir, { recursive: true });
const root = path.resolve(__dirname, '..');
const folder = '/Users/format/Projects/AA-IT/Backend';

type Entry = [string, LaunchConfig, ('configurations' | 'compounds')?];
/** [page name, configuration]: one page per configuration, opened on it. */
const entries: Entry[] = [
  ['fastapi', { name: 'Run', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.asgi:app', '--host', '0.0.0.0', '--reload'],
    python: '${workspaceFolder}/venv/bin/python', env: { PYTHONPATH: '${workspaceFolder}' }, justMyCode: false, jinja: true }],
  ['python', { name: 'Migrate', type: 'debugpy', request: 'launch', module: 'alembic', args: ['upgrade', 'head'] }],
  ['current', { name: 'Current File', type: 'debugpy', request: 'launch', program: '${file}', console: 'integratedTerminal' }],
  ['django', { name: 'Admin', type: 'debugpy', request: 'launch', program: '${workspaceFolder}/manage.py', args: ['runserver', '0.0.0.0:8000'], django: true, autoStartBrowser: false }],
  ['flask', { name: 'Webhooks', type: 'debugpy', request: 'launch', module: 'flask', env: { FLASK_APP: 'hooks/app.py', FLASK_DEBUG: '1' },
    args: ['run', '--no-debugger', '--no-reload'], jinja: true, autoStartBrowser: false }],
  ['pytest', { name: 'Tests: smoke', type: 'debugpy', request: 'launch', module: 'pytest', args: ['${workspaceFolder}/tests', '-k', 'smoke', '-x'] }],
  ['pyremote', { name: 'API in Docker', type: 'debugpy', request: 'attach', connect: { host: 'localhost', port: 5678 },
    pathMappings: [{ localRoot: '${workspaceFolder}', remoteRoot: '/app' }] }],
  ['npm', { name: 'Frontend: dev', type: 'node', request: 'launch', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], cwd: '${workspaceFolder}/web', console: 'integratedTerminal' }],
  ['node', { name: 'Seed', type: 'node', request: 'launch', program: '${workspaceFolder}/scripts/seed.js', args: ['--count', '10'], skipFiles: ['<node_internals>/**'] }],
  ['browser', { name: 'Frontend in Chrome', type: 'chrome', request: 'launch', url: 'http://localhost:5173', webRoot: '${workspaceFolder}/web' }],
  ['nodeattach', { name: 'Attach to worker', type: 'node', request: 'attach', port: 9229, restart: true, skipFiles: ['<node_internals>/**'] }],
  ['cargo', { name: 'Run engine', type: 'lldb', request: 'launch', cargo: { args: ['build', '--bin=engine', '--package=engine'], filter: { name: 'engine', kind: 'bin' } },
    args: [], cwd: '${workspaceFolder}' }],
  ['gobuild', { name: 'Server', type: 'go', request: 'launch', mode: 'auto', program: '${workspaceFolder}/cmd/server', args: ['--port', '8080'] }],
  ['gotest', { name: 'Tests: auth', type: 'go', request: 'launch', mode: 'test', program: '${workspaceFolder}/auth', args: ['-test.run', '^TestLogin$'] }],
  ['java', { name: 'Billing', type: 'java', request: 'launch', mainClass: 'com.example.billing.Main', projectName: 'billing', vmArgs: '-Xmx512m' }],
  ['jvmremote', { name: 'Billing in Docker', type: 'java', request: 'attach', hostName: 'localhost', port: 5005 }],
  ['other', { name: 'Firmware simulator', type: 'cppdbg', request: 'launch', program: '${workspaceFolder}/build/sim', MIMode: 'lldb', cwd: '${workspaceFolder}' }],
  ['compound', { name: 'Backend + Frontend', configurations: ['Run', 'Frontend: dev'], stopAll: true }, 'compounds'],
];
const at = (page: string) => entries.findIndex(([p]) => p === page);

const allDebuggers = collectDebuggers();
if (!allDebuggers.some((d) => d.type === 'debugpy')) allDebuggers.push({ type: 'debugpy', label: 'Python Debugger', launch: { properties: {} } });

const state = (selected: number, debuggers = allDebuggers): DialogState => ({
  type: 'state',
  folders: [{ path: folder, name: 'Backend' }],
  configs: entries.map(([, config, section = 'configurations'], i) => ({
    id: `c${i}`, folderPath: folder, folderName: 'Backend', section, index: i, config,
    kind: kindOf(config, section), readOnly: false, allowMultiple: false, running: i === 0,
  })),
  selectedId: `c${selected}`,
  debuggers,
  interpreters: { [folder]: [{ path: `${folder}/venv/bin/python`, label: 'Python 3.11 virtualenv at ~/Projects/AA-IT/Backend/venv', version: '3.11.15' }] },
  tasks: { [folder]: ['Alembic: upgrade head', 'npm: build'] },
  scripts: { [`${folder}/package.json`]: ['build', 'dev', 'lint', 'test'], [`${folder}/web/package.json`]: ['dev', 'build', 'preview'] },
  brokenFiles: [],
});

const themeFile = path.join(os.homedir(), '.vscode/extensions/drformat.pycharm-dark-theme-0.0.4/themes/pycharm-dark-theme.json');
const theme = fs.existsSync(themeFile) ? parse(fs.readFileSync(themeFile, 'utf8'), [], { allowTrailingComma: true }) : { colors: {} };
const vars = Object.entries<string>(theme.colors ?? {}).map(([k, v]) => `--vscode-${k.replace(/\./g, '-')}: ${v};`).join('\n');

const HELPERS = `
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const fire = (el, ...types) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));
const type = (sel, value) => { const el = $(sel); el.value = value; fire(el, 'input', 'change'); };
const click = (sel) => $(sel).dispatchEvent(new MouseEvent('click', { bubbles: true }));
const choose = (name, value) => { const el = $('input[name="' + name + '"][value="' + value + '"]'); el.checked = true; fire(el, 'input', 'change'); };
const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
`;

/**
 * Drives the dialog like a user would and prints what it asks the extension to save into
 * <pre id="out"> (read back with `chrome --dump-dom`), with a few checks of the form along the way.
 */
const INTERACT = `${HELPERS}
const sent = [];
const checks = {};
window.__onPost = (m) => { if (m.type === 'save') sent.push(m); };
(async () => {
  await wait(400);
  // FastAPI "Run": app name, dev mode, options, no content roots, an env var, rename.
  type('#f-appName', 'api');
  choose('f-server', 'dev');
  await wait(50);
  type('#f-runOptions', '--port 8001');
  const roots = $('#f-contentRoots'); roots.checked = false; fire(roots, 'input');
  click('.env-add');
  type('.env-row:last-of-type .env-k', 'X');
  type('.env-row:last-of-type .env-v', '1');
  type('#f-name', 'API');
  // "Current File": Module name with nothing typed yet stays Module name; then remove it.
  click('.row.item[data-id="c${at('current')}"]'); await wait(30);
  type('#f-target', 'module'); await wait(30);
  checks.moduleStays = $('#f-target').value === 'module' && !!$('#f-module');
  click('#removeBtn');
  // A new Python configuration for a script.
  click('#addBtn'); await wait(30); click('[data-add="python"]'); await wait(30);
  type('#f-script', '${folder}/tools/seed.py');
  type('#f-parameters', '--count 10');
  // A new npm configuration: the dev script, the web package.json, arguments.
  click('#addBtn'); await wait(30);
  for (const k of 'np') key(k);
  await wait(30);
  checks.filter = [...document.querySelectorAll('#addMenu .menu-item')].map((e) => e.textContent.trim());
  key('Enter'); await wait(30);
  checks.npmScript = $('#f-script').value;
  click('[data-combo="script"]'); await wait(30);
  checks.scriptChoices = [...document.querySelectorAll('#comboMenu .menu-item')].map((e) => e.textContent);
  key('Escape'); await wait(10);
  checks.comboClosedDialogOpen = $('#comboMenu').hidden && !sent.length;
  // ↓ in the field opens the list on the current script.
  $('#f-script').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await wait(10);
  checks.arrowOpensOnCurrent = $('#comboMenu .menu-item.active')?.textContent;
  key('Escape'); await wait(10);
  type('#f-packageJson', '${folder}/web/package.json');
  type('#f-arguments', '--port 3000');
  // A new Flask configuration with a module target.
  click('#addBtn'); await wait(30); click('[data-add="flask"]'); await wait(30);
  choose('f-targetType', 'module'); await wait(30);
  type('#f-module', 'hooks.app');
  type('#f-app', 'create');
  // Cargo: a test with a name filter.
  click('.row.item[data-id="c${at('cargo')}"]'); await wait(30);
  type('#f-command', 'test --package engine parses -- --nocapture');
  type('#f-backtrace', 'full');
  // Remote JVM Debug: the JVM arguments follow the port.
  click('.row.item[data-id="c${at('jvmremote')}"]'); await wait(30);
  type('#f-port', '5006');
  checks.jvmArgs = $('#f-jvmArgs').textContent;
  checks.runDisabledForAttach = $('#runBtn').disabled;
  // A debugger without a form of its own: a boolean through the (default)/Yes/No select.
  click('.row.item[data-id="c${at('other')}"]'); await wait(30);
  type('select[data-prop="stopAtEntry"]', 'true');
  click('#okBtn');
  await wait(100);
  document.getElementById('out').textContent = JSON.stringify({ checks, sent }, null, 1);
})();
`;

function page(name: string, s: DialogState, script = ''): void {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<link rel="stylesheet" href="file://${root}/media/dialog.css">
<style>:root{${vars}
--vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; --vscode-font-size: 13px;
--vscode-editor-font-family: "JetBrains Mono", Menlo, monospace; --vscode-editor-font-size: 13px;}</style>
</head><body class="vscode-dark"><div id="app"></div><pre id="out" style="display:none"></pre>
<script>
const STATE = ${JSON.stringify(s)};
const api = {
  getState: () => undefined,
  setState: () => {},
  postMessage: (m) => {
    window.__onPost?.(m);
    if (m.type === 'ready') window.postMessage(STATE, '*');
    if (m.type === 'detectApp') window.postMessage({ type: 'detectedApp', file: m.file, app: 'app' }, '*');
    if (m.type === 'readScripts') window.postMessage({ type: 'scripts', file: m.file, scripts: STATE.scripts[m.file] ?? null }, '*');
  },
};
window.acquireVsCodeApi = () => api;
</script>
<script src="file://${root}/media/dialog.js"></script>
${script ? `<script>${script}</script>` : ''}
</body></html>`;
  fs.writeFileSync(path.join(outDir, `preview-${name}.html`), html);
}

for (const [name] of entries) page(name, state(at(name)));
page('fastapi-nodebugpy', state(at('fastapi'), allDebuggers.filter((d) => d.type !== 'debugpy')));
page('menu', state(at('fastapi')), `${HELPERS}(async () => { await wait(300); click('#addBtn'); })();`);
page('menu-more', state(at('fastapi')), `${HELPERS}(async () => { await wait(300); click('#addBtn'); await wait(30); click('[data-toggle="missing"]'); await wait(30); click('[data-toggle="other"]'); })();`);
page('menu-filter', state(at('fastapi')), `${HELPERS}(async () => { await wait(300); click('#addBtn'); await wait(30); key('t'); key('e'); key('s'); key('t'); })();`);
page('npm-combo', state(at('npm')), `${HELPERS}(async () => { await wait(300); click('[data-combo="script"]'); })();`);
page('interact', state(at('fastapi')), INTERACT);
console.log(`${outDir}: ${allDebuggers.length} debuggers (${allDebuggers.map((d) => d.type).join(', ')})`);
