// Renders the Run/Debug Configurations dialog outside VS Code for visual checks: HTML pages that load
// media/dialog.* with the PyCharm Dark theme colors, real debugger schemas and mock configurations.
// Run: npm run preview -- <outDir>, then screenshot <outDir>/preview-*.html with headless Chrome.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse } from 'jsonc-parser';
import { collectDebuggers } from '../src/debuggers';
import { detectConfigurations } from '../src/shared/detect';
import type { LaunchConfig } from '../src/shared/forms';
import type { Chunk, ToConsole } from '../src/shared/consoleProtocol';
import type { DetectedFolder, DialogState } from '../src/shared/protocol';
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
  // Two more FastAPI apps in a folder (presentation.group).
  ['fastapi-admin', { name: 'Admin API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['admin.main:app', '--port', '8001'], jinja: true,
    presentation: { group: 'Services' } }],
  ['fastapi-billing', { name: 'Billing API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['billing.main:app', '--port', '8002'], jinja: true,
    presentation: { group: 'Services' } }],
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
  // The engine first; the migration when its port is open; the API after the migration; the rest when the API is up.
  ['compound', { name: 'Platform', configurations: ['Run engine', 'Migrate', 'Run', 'Frontend: dev', 'Webhooks'], stopAll: true,
    waitFor: { 'Run engine': { port: 7000 }, Migrate: { exit: true }, Run: { output: 'Application startup complete' } } }, 'compounds'],
];
const at = (page: string) => entries.findIndex(([p]) => p === page);

const allDebuggers = collectDebuggers();
if (!allDebuggers.some((d) => d.type === 'debugpy')) allDebuggers.push({ type: 'debugpy', label: 'Python Debugger', launch: { properties: {} } });

/**
 * What "Find in the Project" finds in a product like the user's: fronts, Python backends, a Rust core.
 * The FastAPI app of "Run" and web's dev script are already configured.
 */
const DETECTED: DetectedFolder[] = [{
  path: folder,
  name: 'Backend',
  candidates: detectConfigurations({
    folder,
    files: {
      [`${folder}/pyproject.toml`]: '[project]\nname = "backend"\n',
      [`${folder}/app/asgi.py`]: 'from fastapi import FastAPI\napp = FastAPI()\n',
      [`${folder}/billing/app.py`]: 'from flask import Flask\napp = Flask(__name__)\n',
      [`${folder}/billing/requirements.txt`]: 'flask\n',
      [`${folder}/web/package.json`]: JSON.stringify({ scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' } }),
      [`${folder}/admin/package.json`]: JSON.stringify({ scripts: { dev: 'next dev', start: 'next start', test: 'jest' } }),
      [`${folder}/landing/package.json`]: JSON.stringify({ scripts: { start: 'astro dev' } }),
      [`${folder}/core/Cargo.toml`]: '[package]\nname = "core"\nversion = "0.1.0"\n',
    },
    paths: [`${folder}/venv/bin/python`, `${folder}/billing/.venv/bin/python`, `${folder}/core/src/main.rs`, `${folder}/tests/test_api.py`, `${folder}/pnpm-lock.yaml`],
  }),
}];

const state = (selected: number, debuggers = allDebuggers, withConfigs = true): DialogState => ({
  type: 'state',
  folders: [{ path: folder, name: 'Backend' }],
  configs: (withConfigs ? entries : []).map(([, config, section = 'configurations'], i) => ({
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

// The user's PyCharm Dark theme, whichever version is installed.
const extensionsDir = path.join(os.homedir(), '.vscode/extensions');
const themeDir = fs.existsSync(extensionsDir) ? fs.readdirSync(extensionsDir).filter((d) => d.startsWith('drformat.pycharm-dark-theme-')).sort().pop() : undefined;
const themeFile = themeDir ? path.join(extensionsDir, themeDir, 'themes/pycharm-dark-theme.json') : '';
const theme = themeFile && fs.existsSync(themeFile) ? parse(fs.readFileSync(themeFile, 'utf8'), [], { allowTrailingComma: true }) : { colors: {} };
if (!themeFile) console.warn('PyCharm Dark theme not found: the pages have no theme colors');
/** VS Code's dark defaults of colors a theme may leave out (VS Code fills them in, the stand has to). */
const DEFAULT_COLORS: Record<string, string> = {
  foreground: '#cccccc', 'icon.foreground': '#c5c5c5', descriptionForeground: '#ccccccb3', 'inputOption.activeBackground': '#007fd466',
  'toolbar.hoverBackground': '#5a5d5e50', 'debugIcon.breakpointForeground': '#e51400', 'textLink.foreground': '#3794ff',
};
const vars = Object.entries<string>({ ...DEFAULT_COLORS, ...theme.colors }).map(([k, v]) => `--vscode-${k.replace(/\./g, '-')}: ${v};`).join('\n');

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
  // (Renamed: the compound that runs it follows.)
  $('#f-name').focus();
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
  // Find in the Project: what is there already is marked; billing unchecked; the rest added with a compound.
  click('#findBtn'); await wait(60);
  const rows = () => [...document.querySelectorAll('.detect-row')];
  checks.found = rows().map((r) => (r.classList.contains('done') ? '= ' : r.querySelector('input').checked ? 'x ' : '  ') + r.querySelector('.name').textContent);
  const billing = rows().find((r) => r.querySelector('.name').textContent === 'billing').querySelector('input');
  billing.checked = false; fire(billing, 'change'); await wait(20);
  type('#detectCompoundName', 'Product');
  checks.addLabel = $('#detectAdd').textContent;
  click('#detectAdd'); await wait(30);
  checks.selectedAfterAdd = $('#f-name').value;
  click('#findBtn'); await wait(60);
  checks.foundAgain = rows().filter((r) => r.classList.contains('done')).map((r) => r.querySelector('.name').textContent);
  click('#detectCancel'); await wait(20);
  // Compound: the renamed FastAPI is in its list; Seed added, moved up above "Frontend: dev", waits for its port; Webhooks removed.
  click('.row.item[data-id="c${at('compound')}"]'); await wait(30);
  const memberRows = () => [...document.querySelectorAll('.mrow')].map((r) => [r.querySelector('.name').textContent,
    ...[...r.querySelectorAll('.mwait select, .mwait input')].map((x) => x.value)].join(' | '));
  checks.compoundBefore = memberRows();
  click('#mAdd'); await wait(20);
  const choices = [...document.querySelectorAll('#memberMenu .menu-item')];
  checks.memberChoices = choices.map((e) => e.textContent);
  click('#memberMenu [data-member="' + choices.findIndex((e) => e.textContent === 'Seed') + '"]'); await wait(20);
  click('#mUp'); await wait(20);
  click('#mUp'); await wait(20);
  type('.m-how[data-m="3"]', 'port'); await wait(20);
  type('.m-port[data-m="3"]', 'abc'); await wait(300);
  checks.badPort = $('#problem').textContent + ' / Run off: ' + $('#runBtn').disabled;
  type('.m-port[data-m="3"]', '9000'); await wait(300);
  checks.goodPort = $('#problem').hidden;
  click('.mrow[data-m="5"]'); await wait(10);
  click('#mRemove'); await wait(20);
  checks.compoundAfter = memberRows();
  click('#okBtn');
  await wait(100);
  document.getElementById('out').textContent = JSON.stringify({ checks, sent }, null, 1);
})();
`;

/**
 * Folders and order: ⌘-click two configurations, Move Into New Folder, rename it (another folder's name
 * isn't taken), drag one in front of another, Sort Configurations, drag one out onto its type; then OK.
 */
const FOLDERS = `${HELPERS}
const sent = [];
const checks = {};
window.__onPost = (m) => { if (m.type === 'save') sent.push(m); };
const rows = () => [...document.querySelectorAll('#tree .row')].map((r) => (r.classList.contains('group') ? '' : r.classList.contains('folder') ? '  [' : '    ')
  + r.textContent.trim() + (r.classList.contains('folder') ? ']' : '') + (r.classList.contains('selected') ? ' *' : '')).slice(0, 7);
const item = (page) => '.row.item[data-id="c' + ${JSON.stringify(Object.fromEntries(entries.map(([p], i) => [p, i])))}[page] + '"]';
const drag = (fromSel, toSel, where) => {
  const from = $(fromSel), to = $(toSel), dt = new DataTransfer();
  from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
  const r = to.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 30, clientY: where === 'before' ? r.top + 3 : where === 'after' ? r.bottom - 3 : r.top + r.height / 2 };
  to.dispatchEvent(new DragEvent('dragover', opts));
  checks['mark ' + where] = [...to.classList].filter((c) => c.startsWith('drop-')).join(' ');
  to.dispatchEvent(new DragEvent('drop', opts));
  from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
};
(async () => {
  await wait(400);
  checks.before = rows();
  click(item('fastapi'));
  $(item('fastapi-admin')).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
  checks.folderButton = $('#folderBtn').title;
  click('#folderBtn'); await wait(30);
  checks.nameFocused = document.activeElement?.id === 'folderName' && $('#folderName').value;
  type('#folderName', 'Services'); await wait(20);
  checks.taken = $('#problem').textContent;
  type('#folderName', 'Backends'); await wait(20);
  checks.inFolder = rows();
  drag(item('fastapi-billing'), item('fastapi'), 'before'); await wait(20);
  checks.dragged = rows();
  click(item('fastapi')); click('#sortBtn'); await wait(20);
  checks.sorted = rows();
  drag(item('fastapi'), '.row.group[data-group="fastapi"]', 'into'); await wait(20);
  checks.out = rows();
  checks.applyOn = !$('#applyBtn').disabled;
  click('#okBtn');
  await wait(100);
  document.getElementById('out').textContent = JSON.stringify({ checks, sent: sent.map((m) => ({ changes: m.changes.map((c) => [c.config?.name, c.config?.presentation]), order: m.order })) }, null, 1);
})();
`;

/** `problems`: what the extension answers about configurations, by name (errors under the form). */
function page(name: string, s: DialogState, script = '', problems: Record<string, { error?: string; warning?: string }> = {}): void {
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
    if (m.type === 'detect') setTimeout(() => window.postMessage({ type: 'detected', folders: ${JSON.stringify(DETECTED)} }, '*'), 20);
    if (m.type === 'validate') window.postMessage({ type: 'validated', id: m.id, ...(${JSON.stringify(problems)}[m.config.name] ?? {}) }, '*');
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
page('detect', state(at('fastapi')), `${HELPERS}(async () => { await wait(300); click('#findBtn'); })();`);
page('compound-menu', state(at('compound')), `${HELPERS}(async () => { await wait(300); click('#mAdd'); })();`);
page('fastapi-error', state(at('fastapi')), '', { Run: { error: `Application file not found: ${folder}/app/asgi.py` } });
// No configurations yet: the dialog looks for them by itself.
page('empty', state(0, allDebuggers, false));
page('interact', state(at('fastapi')), INTERACT);
page('folders-interact', state(at('fastapi')), FOLDERS);
// The folder selected: its name on the right, as in JetBrains.
page('folder', state(at('fastapi-admin')), `${HELPERS}(async () => { await wait(300); click('.row.folder'); })();`);
// Dragging: "Run" over the line between the two in the folder, and over the folder.
for (const [name, target, y] of [['drag-between', 'c2', 'top'], ['drag-into', '', 'middle']] as const) {
  page(`folders-${name}`, state(at('fastapi')), `${HELPERS}(async () => {
    await wait(300);
    const from = $('.row.item[data-id="c0"]'), to = ${target ? `$('.row.item[data-id="${target}"]')` : "$('.row.folder')"}, dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const r = to.getBoundingClientRect();
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 30, clientY: ${y === 'top' ? 'r.top + 3' : 'r.top + r.height / 2'} }));
  })();`);
}
// ---------------------------------------------------------------- the Run and Debug windows (media/console.*)

/** A window page: the extension's messages played to it, and `script` run after. */
function windowPage(name: string, mode: 'run' | 'debug', init: Extract<ToConsole, { type: 'init' }>, script = ''): void {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<link rel="stylesheet" href="file://${root}/media/console.css">
<style>:root{${vars}
--vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; --vscode-font-size: 13px;
--vscode-editor-font-family: "JetBrains Mono", Menlo, monospace; --vscode-editor-font-size: 13px;}</style>
</head><body class="vscode-dark" data-mode="${mode}"><div id="app"></div><pre id="out" style="display:none"></pre>
<script>
const INIT = ${JSON.stringify(init)};
const sent = [];
window.acquireVsCodeApi = () => ({
  getState: () => undefined,
  setState: () => {},
  postMessage: (m) => { sent.push(m); if (m.type === 'ready') window.postMessage(INIT, '*'); },
});
</script>
<script src="file://${root}/media/console.js"></script>
${script ? `<script>${script}</script>` : ''}
</body></html>`;
  fs.writeFileSync(path.join(outDir, `preview-${name}.html`), html);
}

const out = (text: string): Chunk => ({ text, cat: 'out' });
const err = (text: string): Chunk => ({ text, cat: 'err' });
/** The first line of a tab: the command (src/shared/commandLine.ts). */
const cmd = (text: string): Chunk => ({ text: `${text}\n`, cat: 'info' });
const uvicorn = (port: number): Chunk[] => [
  cmd(`${folder}/.venv/bin/python -m uvicorn app.asgi:app --reload --port ${port}`),
  err(`INFO:     Will watch for changes in these directories: ['${folder}']\n`),
  err(`INFO:     Uvicorn running on http://127.0.0.1:${port} (Press CTRL+C to quit)\n`),
  err('INFO:     Started reloader process [74712] using StatReload\nINFO:     Started server process [74714]\nINFO:     Waiting for application startup.\n'),
  err('2026-11-15 18:56:26,792 - INFO - Initializing API ...\n2026-11-15 18:56:26,792 - INFO - Open ClickHouse connection clickhouse:8123\n'),
  err('/Users/format/Projects/simdev/submarine/venv/lib/python3.9/site-packages/paramiko/pkey.py:82: CryptographyDeprecationWarning: TripleDES has been moved\n  "cipher": algorithms.TripleDES,\n'),
  out('\x1b[32mINFO\x1b[0m:     127.0.0.1:52144 - "\x1b[1mGET /api/health HTTP/1.1\x1b[0m" \x1b[32m200 OK\x1b[0m\n'),
  err('Traceback (most recent call last):\n'),
  err(`  File "${folder}/app/asgi.py", line 12, in <module>\n    app = create_app()\nKeyError: 'DB_URL'\n`),
];
windowPage('window-run', 'run', {
  type: 'init', mode: 'run', active: 'r2',
  tabs: [
    { id: 'r1', title: 'Run', kind: 'fastapi', type: 'debugpy', running: true, paused: false, pinned: true, config: 'saved' },
    { id: 'r2', title: 'Run (1)', kind: 'fastapi', type: 'debugpy', running: true, paused: false, pinned: false, config: 'saved' },
    { id: 'r3', title: 'web: dev', kind: 'npm', type: 'node', running: false, paused: false, pinned: false, config: 'temporary' },
  ],
  content: { r1: uvicorn(8000), r2: uvicorn(8001), r3: [cmd('/opt/homebrew/bin/npm run dev'), out('\n> web@0.1.0 dev\n> vite\n\n  VITE v5.4.2  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n'), { text: '\nProcess finished with exit code 0\n', cat: 'info' }] },
  muted: false,
});
windowPage('window-debug', 'debug', {
  type: 'init', mode: 'debug', active: 'd1',
  tabs: [{ id: 'd1', title: 'Admin', kind: 'django', type: 'debugpy', running: true, paused: true, pinned: false, config: 'saved' }],
  content: { d1: [cmd(`${folder}/.venv/bin/python ${folder}/manage.py runserver 0.0.0.0:8000`), err('Watching for file changes with StatReloader\n'),
    out('Performing system checks...\n\nSystem check identified no issues (0 silenced).\nNovember 15, 2026 - 18:53:15\nDjango version 4.2.16, using settings \'portal.settings\'\n')] },
  muted: true,
});
windowPage('window-empty', 'run', { type: 'init', mode: 'run', tabs: [], content: {}, muted: false });
// View Breakpoints and Mute Breakpoints: what they send, and the pressed Mute once the extension says so.
windowPage('window-debug-interact', 'debug', {
  type: 'init', mode: 'debug', active: 'd1',
  tabs: [{ id: 'd1', title: 'Admin', kind: 'django', type: 'debugpy', running: true, paused: false, pinned: false, config: 'saved' }],
  content: { d1: [cmd('/usr/bin/python3 manage.py runserver')] },
  muted: false,
}, `setTimeout(() => {
  const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const mute = document.getElementById('muteBreakpoints');
  const before = mute.classList.contains('on');
  click(document.getElementById('viewBreakpoints'));
  click(mute);
  window.postMessage({ type: 'muted', muted: true }, '*');
  setTimeout(() => {
    document.getElementById('out').textContent = JSON.stringify({ sent: sent.filter((m) => m.type !== 'ready').map((m) => m.type), before, after: mute.classList.contains('on') });
  }, 50);
}, 300);`);
// ⌘F, "INFO": every match lit, the current one apart, "1 of N".
windowPage('window-find', 'run', {
  type: 'init', mode: 'run', active: 'r1',
  tabs: [{ id: 'r1', title: 'Run', kind: 'fastapi', type: 'debugpy', running: true, paused: false, pinned: false, config: 'saved' }],
  content: { r1: uvicorn(8000) },
  muted: false,
}, `setTimeout(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true }));
  const input = document.getElementById('findInput');
  input.value = 'INFO';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  document.getElementById('out').textContent = document.getElementById('findCount').textContent;
}, 300);`);
// Clicks: a URL, a traceback file, Up to the previous file link, Rerun, the middle button on a tab.
windowPage('window-interact', 'run', {
  type: 'init', mode: 'run', active: 'r1',
  tabs: [{ id: 'r1', title: 'Run', kind: 'fastapi', type: 'debugpy', running: true, paused: false, pinned: false, config: 'saved' }],
  content: { r1: uvicorn(8000) },
  muted: false,
}, `setTimeout(() => {
  const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  click([...document.querySelectorAll('a.link')].find((a) => a.dataset.url));
  click([...document.querySelectorAll('a.link')].find((a) => a.dataset.line === '12'));
  click(document.getElementById('up'));
  click(document.getElementById('rerun'));
  // More output, cut in the middle of a color, then a progress bar that rewrites its line.
  window.postMessage({ type: 'append', id: 'r1', chunks: [{ text: 'tail \\x1b[3', cat: 'out' }, { text: '1mred\\x1b[0m\\n50%\\r100%\\n', cat: 'out' }] }, '*');
  setTimeout(() => {
    const lines = [...document.querySelectorAll('.out .line')].map((l) => l.textContent);
    document.getElementById('out').textContent = JSON.stringify({ sent: sent.filter((m) => m.type !== 'ready'), last: lines.slice(-2) });
  }, 100);
}, 300);`);

// ⋮ and the menu of a tab: "Run" is pinned, "web: dev" a temporary configuration.
const runTabs = (active: string): Extract<ToConsole, { type: 'init' }> => ({
  type: 'init', mode: 'run', active,
  tabs: [
    { id: 'r1', title: 'Run', kind: 'fastapi', type: 'debugpy', running: true, paused: false, pinned: true, config: 'saved' },
    { id: 'r2', title: 'Run (1)', kind: 'fastapi', type: 'debugpy', running: true, paused: false, pinned: false, config: 'saved' },
    { id: 'r3', title: 'web: dev', kind: 'npm', type: 'node', running: false, paused: false, pinned: false, config: 'temporary' },
  ],
  content: { r1: uvicorn(8000), r2: uvicorn(8001), r3: [cmd('/opt/homebrew/bin/npm run dev')] },
  muted: false,
});
const MENU_HELPERS = `const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
const tab = (id) => document.querySelector('.tab[data-id="' + id + '"]');
const menu = () => [...document.querySelectorAll('#menu .menu-item, #menu .menu-sep')].map((e) => (e.classList.contains('menu-sep') ? '---' : e.textContent + (e.classList.contains('off') ? ' (off)' : '')));
const pick = (label) => click([...document.querySelectorAll('#menu .menu-item')].find((e) => e.textContent === label));`;
windowPage('window-more', 'run', runTabs('r3'), `${MENU_HELPERS} setTimeout(() => click(document.getElementById('more')), 300);`);
windowPage('window-tab-menu', 'run', runTabs('r2'), `${MENU_HELPERS} setTimeout(() => {
  const r = tab('r2').getBoundingClientRect();
  tab('r2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 6 }));
}, 300);`);
windowPage('window-menu-interact', 'run', runTabs('r2'), `${MENU_HELPERS} setTimeout(() => {
  const out = {};
  tab('r2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }));
  out.tabMenu = menu();
  pick('Close Other Tabs');
  click(document.getElementById('more'));
  out.moreSaved = menu();
  pick('Pin Tab');
  click(tab('r3'));
  click(document.getElementById('more'));
  out.moreTemporary = menu();
  pick('Save Configuration');
  click(tab('r1').querySelector('[data-unpin]'));
  tab('r1').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
  document.getElementById('out').textContent = JSON.stringify({ ...out, sent: sent.filter((m) => !['ready', 'select'].includes(m.type)) });
}, 300);`);

console.log(`${outDir}: ${allDebuggers.length} debuggers (${allDebuggers.map((d) => d.type).join(', ')})`);
