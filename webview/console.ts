// The Run and Debug windows (JetBrains-style): a tab per started configuration with its output; Rerun and
// Stop above it (and resume, pause, steps in the Debug window); scrolling, soft wrap and Clear on the left.
import '@vscode/codicons/dist/codicon.css';
import './console.css';
import { AnsiParser, findLinks, type Style } from '../src/shared/ansi';
import type { Chunk, ConsoleMode, FromConsole, StepAction, TabInfo, ToConsole } from '../src/shared/consoleProtocol';
import { kindIconHtml } from './icons';

const vscode = acquireVsCodeApi();
const post = (m: FromConsole) => vscode.postMessage(m);
const mode = (document.body.dataset.mode ?? 'run') as ConsoleMode;
/** Lines kept on screen per tab. */
const MAX_LINES = 10_000;

interface Span {
  text: string;
  cls: string;
  css: string;
}

/** The output of one tab. */
interface Output {
  el: HTMLElement;
  parser: AnsiParser;
  /** The line being written and its spans: links are found once it ends. */
  line: HTMLElement | null;
  spans: Span[];
  lines: number;
  /** Keeps showing the end as output comes. */
  follow: boolean;
  /** The file link Up / Down went to. */
  current?: HTMLElement;
}

let tabs: TabInfo[] = [];
let active: string | undefined;
const outputs = new Map<string, Output>();
const saved = vscode.getState<{ wrap?: boolean }>() ?? {};
let wrap = saved.wrap ?? false;

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const $ = (id: string) => document.getElementById(id)!;
const icon = (name: string, cls = '') => `<span class="codicon codicon-${name} ${cls}"></span>`;
const button = (id: string, name: string, title: string, cls = '') => `<button class="tb" id="${id}" title="${esc(title)}">${icon(name, cls)}</button>`;
/** JetBrains' View Breakpoints (one breakpoint behind another) and Mute Breakpoints (a crossed-out one). */
const bpIcon = (body: string) => `<svg class="bp" viewBox="0 0 16 16" width="16" height="16">${body}</svg>`;
const VIEW_BREAKPOINTS = bpIcon('<mask id="bp-behind"><rect width="16" height="16" fill="#fff"/><circle cx="6" cy="10" r="5.3"/></mask>'
  + '<circle class="bp-dot" cx="10" cy="6" r="4" mask="url(#bp-behind)"/><circle class="bp-dot" cx="6" cy="10" r="4"/>');
const MUTE_BREAKPOINTS = bpIcon('<mask id="bp-cut"><rect width="16" height="16" fill="#fff"/><path d="M2 14 14 2" stroke="#000" stroke-width="3.4"/></mask>'
  + '<circle class="bp-dot" cx="8" cy="8" r="5" mask="url(#bp-cut)"/><path class="bp-slash" d="M2.6 13.4 13.4 2.6"/>');

$('app').innerHTML = `
<div class="win ${wrap ? 'wrap' : ''}" id="win">
  <div class="tabs" id="tabs"></div>
  <div class="toolbar">
    ${button('rerun', mode === 'run' ? 'debug-rerun' : 'debug-restart', mode === 'run' ? 'Rerun' : 'Rerun with the debugger', 'green')}
    ${button('stop', 'debug-stop', 'Stop', 'red')}
    ${mode === 'debug' ? `<span class="sep"></span>
    ${button('continue', 'debug-continue', 'Resume Program', 'green')}
    ${button('pause', 'debug-pause', 'Pause Program')}
    ${button('next', 'debug-step-over', 'Step Over')}
    ${button('stepIn', 'debug-step-into', 'Step Into')}
    ${button('stepOut', 'debug-step-out', 'Step Out')}
    <span class="sep"></span>
    <button class="tb" id="viewBreakpoints" title="View Breakpoints">${VIEW_BREAKPOINTS}</button>
    <button class="tb" id="muteBreakpoints" title="Mute Breakpoints">${MUTE_BREAKPOINTS}</button>
    ${button('more', 'kebab-vertical', 'More')}
    <span class="sep"></span>
    <button class="link" id="variables" title="Threads, variables and the call stack are in the Run and Debug view">${icon('variable-group')}Threads &amp; Variables</button>` : button('more', 'kebab-vertical', 'More')}
  </div>
  <div class="find" id="find" hidden>
    ${icon('search', 'find-icon')}<input class="find-input" id="findInput" placeholder="Find" spellcheck="false">
    <span class="find-count" id="findCount"></span>
    ${button('findPrev', 'arrow-up', 'Previous Occurrence (⇧Enter)')}
    ${button('findNext', 'arrow-down', 'Next Occurrence (Enter)')}
    ${button('findCase', 'case-sensitive', 'Match Case')}
    ${button('findRegex', 'regex', 'Regex')}
    ${button('findClose', 'close', 'Close (Esc)')}
  </div>
  <div class="main">
    <div class="side">
      ${button('up', 'arrow-up', 'Previous File Link')}
      ${button('down', 'arrow-down', 'Next File Link')}
      ${button('wrapBtn', 'word-wrap', 'Soft-Wrap')}
      ${button('end', 'fold-down', 'Scroll to the End')}
      ${button('clear', 'trash', 'Clear All')}
    </div>
    <div class="outs" id="outs"></div>
  </div>
  <div class="menu" id="menu" hidden></div>
</div>`;

// ---------------------------------------------------------------- tabs and buttons

function renderTabs(): void {
  // A pinned tab shows its pin where the others have ×: a click unpins it.
  $('tabs').innerHTML = tabs.map((t) => `<div class="tab ${t.id === active ? 'active' : ''} ${t.running ? 'running' : ''} ${t.pinned ? 'pinned' : ''}" data-id="${esc(t.id)}" title="${esc(t.title)}">`
    + `${kindIconHtml(t.kind, t.type)}<span class="title">${esc(t.title)}</span>`
    + (t.pinned
      ? `<button class="close pin" data-unpin="${esc(t.id)}" title="Unpin Tab">${icon('pinned')}</button></div>`
      : `<button class="close" data-close="${esc(t.id)}" title="Close">${icon('close')}</button></div>`)).join('');
  for (const [id, out] of outputs) out.el.hidden = id !== active;
  const empty = !tabs.length;
  $('outs').classList.toggle('empty', empty);
  if (empty) {
    $('outs').dataset.empty = mode === 'run'
      ? 'Nothing has run yet. Run a configuration with ▷ in the status bar or ⌃R.'
      : 'Nothing has been debugged yet. Debug a configuration with 🐞 in the status bar or ⌃D.';
  }
  updateButtons();
}

function updateButtons(): void {
  const t = tabs.find((x) => x.id === active);
  const set = (id: string, enabled: boolean) => {
    const el = document.getElementById(id) as HTMLButtonElement | null;
    if (el) el.disabled = !enabled;
  };
  set('rerun', !!t);
  set('stop', !!t?.running);
  set('more', !!t);
  set('continue', !!t?.running && t.paused);
  set('pause', !!t?.running && !t.paused);
  for (const id of ['next', 'stepIn', 'stepOut']) set(id, !!t?.running && t.paused);
  for (const id of ['up', 'down', 'clear']) set(id, !!t);
  $('wrapBtn').classList.toggle('on', wrap);
  const out = active ? outputs.get(active) : undefined;
  $('end').classList.toggle('on', !!out?.follow);
}

$('tabs').addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const close = target.closest<HTMLElement>('[data-close]');
  if (close) {
    post({ type: 'close', id: close.dataset.close! });
    return;
  }
  const unpin = target.closest<HTMLElement>('[data-unpin]');
  if (unpin) {
    post({ type: 'pin', id: unpin.dataset.unpin!, pinned: false });
    return;
  }
  const tab = target.closest<HTMLElement>('.tab');
  if (tab?.dataset.id) select(tab.dataset.id);
});

// The middle button closes a tab, as in JetBrains IDEs (a pinned one stays).
$('tabs').addEventListener('auxclick', (e) => {
  const tab = (e.target as HTMLElement).closest<HTMLElement>('.tab');
  if (e.button === 1 && tab?.dataset.id && !tab.classList.contains('pinned')) post({ type: 'close', id: tab.dataset.id });
});

// The menu of a tab: Close, Close Other Tabs, Close All Tabs, Pin Tab.
$('tabs').addEventListener('contextmenu', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('.tab')?.dataset.id;
  const t = tabs.find((x) => x.id === id);
  if (!t) return;
  e.preventDefault();
  if (t.id !== active) select(t.id);
  showMenu([
    { label: 'Close Tab', run: () => post({ type: 'close', id: t.id }) },
    { label: 'Close Other Tabs', run: () => post({ type: 'closeOthers', id: t.id }), off: !tabs.some((x) => x.id !== t.id && !x.pinned) },
    { label: 'Close All Tabs', run: () => post({ type: 'closeOthers' }), off: !tabs.some((x) => !x.pinned) },
    'sep',
    { label: t.pinned ? 'Unpin Tab' : 'Pin Tab', run: () => post({ type: 'pin', id: t.id, pinned: !t.pinned }) },
  ], e.clientX, e.clientY);
});

// ⋮: the configuration of the tab, and pinning it.
$('more').addEventListener('click', () => {
  const t = tabs.find((x) => x.id === active);
  if (!t) return;
  if (!$('menu').hidden) return closeMenu();
  const r = $('more').getBoundingClientRect();
  showMenu([
    { label: 'Modify Run Configuration…', run: () => post({ type: 'edit', id: t.id }), off: t.config !== 'saved' },
    ...(t.config === 'temporary' ? [{ label: 'Save Configuration', run: () => post({ type: 'save', id: t.id }) }] : []),
    'sep',
    { label: t.pinned ? 'Unpin Tab' : 'Pin Tab', run: () => post({ type: 'pin', id: t.id, pinned: !t.pinned }) },
  ], r.left, r.bottom + 2);
});

// ---------------------------------------------------------------- the menus (⋮, a tab's)

interface MenuEntry {
  label: string;
  run: () => void;
  /** Shown, not available. */
  off?: boolean;
}

let menuEntries: (MenuEntry | 'sep')[] = [];
let menuActive = -1;

function showMenu(entries: (MenuEntry | 'sep')[], x: number, y: number): void {
  const menu = $('menu');
  menuEntries = entries;
  menuActive = -1;
  menu.innerHTML = entries.map((e, n) => (e === 'sep' ? '<div class="menu-sep"></div>'
    : `<div class="menu-item${e.off ? ' off' : ''}" data-n="${n}">${esc(e.label)}</div>`)).join('');
  menu.hidden = false;
  menu.style.left = '0px';
  menu.style.top = '0px';
  // Inside the window, as close to the point as it fits.
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(2, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(2, y + r.height > innerHeight - 4 ? y - r.height : y)}px`;
}

function closeMenu(): void {
  $('menu').hidden = true;
}

function pickMenu(n: number): void {
  const e = menuEntries[n];
  if (!e || e === 'sep' || e.off) return;
  closeMenu();
  e.run();
}

$('menu').addEventListener('click', (e) => {
  const item = (e.target as HTMLElement).closest<HTMLElement>('.menu-item');
  if (item) pickMenu(Number(item.dataset.n));
});

$('menu').addEventListener('mousemove', (e) => {
  const item = (e.target as HTMLElement).closest<HTMLElement>('.menu-item');
  $('menu').querySelectorAll('.active').forEach((x) => x.classList.remove('active'));
  if (item && !item.classList.contains('off')) {
    item.classList.add('active');
    menuActive = Number(item.dataset.n);
  }
});

document.addEventListener('mousedown', (e) => {
  if (!$('menu').hidden && !$('menu').contains(e.target as Node) && !(e.target as HTMLElement).closest('#more')) closeMenu();
});
window.addEventListener('blur', closeMenu);

/** Keys while a menu is open: ↑ ↓ Enter Esc; true when handled. */
function menuKey(e: KeyboardEvent): boolean {
  if ($('menu').hidden) return false;
  const usable = menuEntries.map((x, n) => (x !== 'sep' && !x.off ? n : -1)).filter((n) => n >= 0);
  if (e.key === 'Escape') closeMenu();
  else if (e.key === 'Enter') pickMenu(menuActive);
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const at = usable.indexOf(menuActive);
    const next = e.key === 'ArrowDown' ? (at + 1) % usable.length : at <= 0 ? usable.length - 1 : at - 1;
    menuActive = usable[next] ?? -1;
    $('menu').querySelectorAll('.menu-item').forEach((x) => x.classList.toggle('active', Number((x as HTMLElement).dataset.n) === menuActive));
  } else return false;
  return true;
}

function select(id: string): void {
  active = id;
  post({ type: 'select', id });
  renderTabs();
  const out = outputs.get(id);
  if (out?.follow) scrollToEnd(out);
  if (!$('find').hidden) search();
}

const withActive = (fn: (id: string) => void) => () => {
  if (active) fn(active);
};
$('rerun').addEventListener('click', withActive((id) => post({ type: 'rerun', id })));
$('stop').addEventListener('click', withActive((id) => post({ type: 'stop', id })));
for (const action of ['continue', 'pause', 'next', 'stepIn', 'stepOut'] as StepAction[]) {
  document.getElementById(action)?.addEventListener('click', withActive((id) => post({ type: 'step', id, action })));
}
document.getElementById('variables')?.addEventListener('click', () => post({ type: 'variables' }));
document.getElementById('viewBreakpoints')?.addEventListener('click', () => post({ type: 'viewBreakpoints' }));
document.getElementById('muteBreakpoints')?.addEventListener('click', () => post({ type: 'muteBreakpoints' }));

function showMuted(muted: boolean): void {
  document.getElementById('muteBreakpoints')?.classList.toggle('on', muted);
}

$('wrapBtn').addEventListener('click', () => {
  wrap = !wrap;
  $('win').classList.toggle('wrap', wrap);
  vscode.setState({ ...saved, wrap });
  updateButtons();
});

$('end').addEventListener('click', withActive((id) => {
  const out = outputs.get(id)!;
  out.follow = true;
  scrollToEnd(out);
  updateButtons();
}));

$('clear').addEventListener('click', withActive((id) => {
  matches = [];
  paint();
  const out = outputs.get(id);
  if (out) {
    out.el.textContent = '';
    out.line = null;
    out.spans = [];
    out.lines = 0;
  }
  post({ type: 'clear', id });
}));

/** Up / Down: the previous or next file in the output (a traceback line), opened in the editor. */
function goToLink(step: 1 | -1): void {
  const out = active ? outputs.get(active) : undefined;
  if (!out) return;
  const links = [...out.el.querySelectorAll<HTMLElement>('a[data-path]')];
  if (!links.length) return;
  const at = out.current ? links.indexOf(out.current) : -1;
  const next = links[at < 0 ? (step > 0 ? 0 : links.length - 1) : Math.max(0, Math.min(links.length - 1, at + step))];
  out.current?.classList.remove('current');
  out.current = next;
  next.classList.add('current');
  next.scrollIntoView({ block: 'nearest' });
  openLink(next);
}
$('up').addEventListener('click', () => goToLink(-1));
$('down').addEventListener('click', () => goToLink(1));

// ---------------------------------------------------------------- output

function outputOf(id: string): Output {
  let out = outputs.get(id);
  if (!out) {
    const el = document.createElement('div');
    el.className = 'out';
    el.hidden = id !== active;
    $('outs').appendChild(el);
    out = { el, parser: new AnsiParser(), line: null, spans: [], lines: 0, follow: true };
    outputs.set(id, out);
  }
  return out;
}

function styleOf(s: Style): string {
  const fg = s.inverse ? s.bg ?? 'var(--console-bg)' : s.fg;
  const bg = s.inverse ? s.fg ?? 'var(--console-fg)' : s.bg;
  return [fg ? `color:${fg}` : '', bg ? `background:${bg}` : '', s.bold ? 'font-weight:bold' : '', s.dim ? 'opacity:.6' : '',
    s.italic ? 'font-style:italic' : '', s.underline || s.strike ? `text-decoration:${s.underline ? 'underline' : ''} ${s.strike ? 'line-through' : ''}` : '']
    .filter(Boolean).join(';');
}

function newLine(out: Output): HTMLElement {
  const line = document.createElement('div');
  line.className = 'line';
  out.el.appendChild(line);
  out.lines++;
  while (out.lines > MAX_LINES && out.el.firstChild) {
    out.el.firstChild.remove();
    out.lines--;
  }
  return line;
}

function write(out: Output, text: string, span: Omit<Span, 'text'>): void {
  out.line ??= newLine(out);
  const el = document.createElement('span');
  if (span.cls) el.className = span.cls;
  if (span.css) el.style.cssText = span.css;
  el.textContent = text;
  out.line.appendChild(el);
  out.spans.push({ ...span, text });
}

/** A line ended: its file names and URLs become links. */
function endLine(out: Output): void {
  if (!out.line) out.line = newLine(out);
  const text = out.spans.map((s) => s.text).join('');
  const links = findLinks(text);
  if (links.length) {
    out.line.textContent = '';
    let pos = 0;
    for (const s of out.spans) {
      const end = pos + s.text.length;
      let from = pos;
      while (from < end) {
        const link = links.find((l) => l.start <= from && from < l.end);
        const next = link ? Math.min(end, link.end) : Math.min(end, ...links.filter((l) => l.start > from).map((l) => l.start), end);
        const piece = document.createElement(link ? 'a' : 'span');
        if (s.cls) piece.className = s.cls;
        if (s.css) piece.style.cssText = s.css;
        piece.textContent = s.text.slice(from - pos, next - pos);
        if (link) {
          piece.classList.add('link');
          if (link.url) piece.dataset.url = link.url;
          else {
            piece.dataset.path = link.path!;
            if (link.line) piece.dataset.line = String(link.line);
            if (link.col) piece.dataset.col = String(link.col);
          }
        }
        out.line.appendChild(piece);
        from = next;
      }
      pos = end;
    }
  }
  out.line = null;
  out.spans = [];
}

function append(id: string, chunks: Chunk[]): void {
  const out = outputOf(id);
  const shown = id === active;
  const atEnd = out.el.scrollHeight - out.el.scrollTop - out.el.clientHeight < 4;
  for (const chunk of chunks) {
    const cls = chunk.cat === 'err' ? 'err' : chunk.cat === 'info' ? 'info' : '';
    for (const seg of out.parser.feed(chunk.text)) {
      const css = styleOf(seg.style);
      const parts = seg.text.replace(/\r\n/g, '\n').split('\n');
      parts.forEach((part, n) => {
        if (n > 0) endLine(out);
        // A carriage return starts the line over (progress bars).
        const cr = part.lastIndexOf('\r');
        if (cr >= 0) {
          out.line?.replaceChildren();
          out.spans = [];
          part = part.slice(cr + 1);
        }
        if (part) write(out, part, { cls: seg.style.fg ? cls.replace('err', '') : cls, css });
      });
    }
  }
  if (shown && (out.follow || atEnd)) scrollToEnd(out);
}

function scrollToEnd(out: Output): void {
  out.el.scrollTop = out.el.scrollHeight;
}

$('outs').addEventListener('scroll', (e) => {
  const out = active ? outputs.get(active) : undefined;
  if (!out || e.target !== out.el) return;
  const atEnd = out.el.scrollHeight - out.el.scrollTop - out.el.clientHeight < 4;
  if (out.follow !== atEnd) {
    out.follow = atEnd;
    updateButtons();
  }
}, true);

function openLink(a: HTMLElement): void {
  if (a.dataset.url) post({ type: 'openUrl', url: a.dataset.url });
  else if (a.dataset.path && active) {
    post({ type: 'open', id: active, path: a.dataset.path, line: Number(a.dataset.line) || undefined, col: Number(a.dataset.col) || undefined });
  }
}

$('outs').addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>('a.link');
  // Selecting text over a link doesn't open it.
  if (a && !String(window.getSelection() ?? '')) openLink(a);
});

// ---------------------------------------------------------------- ⌘F: find in the output, as in JetBrains' console

const findInput = $('findInput') as HTMLInputElement;
let matches: Range[] = [];
let current = -1;
let matchCase = false;
let regex = false;
type Registry = { set(name: string, h: unknown): void; delete(name: string): void };
const registry = (CSS as unknown as { highlights?: Registry }).highlights;
const HighlightType = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

function openFind(): void {
  $('find').hidden = false;
  const selected = String(window.getSelection() ?? '');
  if (selected && !selected.includes('\n')) findInput.value = selected;
  findInput.focus();
  findInput.select();
  search();
}

function closeFind(): void {
  $('find').hidden = true;
  matches = [];
  current = -1;
  paint();
}

/** Every match in the output of the active tab, as ranges over its text (they may cross colored spans). */
function search(): void {
  matches = [];
  current = -1;
  const out = active ? outputs.get(active) : undefined;
  const query = findInput.value;
  findInput.classList.remove('invalid');
  let re: RegExp | undefined;
  if (out && query) {
    try {
      re = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
    } catch {
      findInput.classList.add('invalid');
    }
  }
  if (out && re) {
    for (const line of out.el.children) {
      const nodes: Text[] = [];
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      const text = nodes.map((n) => n.data).join('');
      re.lastIndex = 0;
      for (let m = re.exec(text); m && matches.length < 5000; m = re.exec(text)) {
        if (!m[0]) {
          re.lastIndex++;
          continue;
        }
        matches.push(rangeOf(nodes, m.index, m.index + m[0].length));
      }
    }
    // The first match from what is on screen down, as the find of an editor starts at the caret.
    const top = out.el.getBoundingClientRect().top;
    current = matches.length ? Math.max(0, matches.findIndex((r) => r.getBoundingClientRect().top >= top)) : -1;
  }
  paint();
  reveal();
}

function rangeOf(nodes: Text[], start: number, end: number): Range {
  const range = document.createRange();
  let pos = 0;
  for (const n of nodes) {
    const next = pos + n.data.length;
    if (start >= pos && start <= next) range.setStart(n, start - pos);
    if (end >= pos && end <= next) {
      range.setEnd(n, end - pos);
      break;
    }
    pos = next;
  }
  return range;
}

function paint(): void {
  if (registry && HighlightType) {
    registry.set('find', new HighlightType(...matches));
    registry.set('find-current', current >= 0 ? new HighlightType(matches[current]) : new HighlightType());
  }
  const count = $('findCount');
  count.textContent = !findInput.value ? '' : matches.length ? `${current + 1} of ${matches.length}${matches.length >= 5000 ? '+' : ''}` : 'No results';
  count.classList.toggle('none', !!findInput.value && !matches.length);
  $('findCase').classList.toggle('on', matchCase);
  $('findRegex').classList.toggle('on', regex);
}

function reveal(): void {
  const out = active ? outputs.get(active) : undefined;
  const range = matches[current];
  if (!out || !range) return;
  const box = out.el.getBoundingClientRect();
  const at = range.getBoundingClientRect();
  if (at.top < box.top || at.bottom > box.bottom) out.el.scrollTop += at.top - box.top - out.el.clientHeight / 2;
  if (at.left < box.left || at.right > box.right) out.el.scrollLeft += at.left - box.left - out.el.clientWidth / 2;
  out.follow = false;
  updateButtons();
}

function step(by: 1 | -1): void {
  if (!matches.length) return;
  current = (current + by + matches.length) % matches.length;
  paint();
  reveal();
}

findInput.addEventListener('input', search);
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
$('findNext').addEventListener('click', () => step(1));
$('findPrev').addEventListener('click', () => step(-1));
$('findClose').addEventListener('click', closeFind);
$('findCase').addEventListener('click', () => {
  matchCase = !matchCase;
  search();
});
$('findRegex').addEventListener('click', () => {
  regex = !regex;
  search();
});

document.addEventListener('keydown', (e) => {
  if (menuKey(e)) {
    e.preventDefault();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    openFind();
  } else if (mod && e.key.toLowerCase() === 'g' && !$('find').hidden) {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape' && !$('find').hidden) {
    e.preventDefault();
    closeFind();
  }
});

// ---------------------------------------------------------------- messages

window.addEventListener('message', (e: MessageEvent<ToConsole>) => {
  const m = e.data;
  switch (m.type) {
    case 'init':
      tabs = m.tabs;
      active = m.active ?? tabs[tabs.length - 1]?.id;
      for (const out of outputs.values()) out.el.remove();
      outputs.clear();
      for (const t of tabs) append(t.id, m.content[t.id] ?? []);
      renderTabs();
      showMuted(m.muted);
      break;
    case 'muted':
      showMuted(m.muted);
      break;
    case 'tabs': {
      tabs = m.tabs;
      active = m.active && tabs.some((t) => t.id === m.active) ? m.active : tabs.some((t) => t.id === active) ? active : tabs[tabs.length - 1]?.id;
      for (const [id, out] of outputs) {
        if (!tabs.some((t) => t.id === id)) {
          out.el.remove();
          outputs.delete(id);
        }
      }
      for (const t of tabs) outputOf(t.id);
      renderTabs();
      break;
    }
    case 'append':
      append(m.id, m.chunks);
      break;
    case 'clear': {
      const out = outputs.get(m.id);
      if (out) {
        out.el.textContent = '';
        out.line = null;
        out.spans = [];
        out.lines = 0;
        out.parser = new AnsiParser();
        out.follow = true;
        out.current = undefined;
      }
      break;
    }
  }
});

renderTabs();
post({ type: 'ready' });
