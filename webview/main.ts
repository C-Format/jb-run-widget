// Run/Debug Configurations dialog (JetBrains-style): configurations tree on the left, the form of the
// selected one on the right, Run / Debug / Cancel / Apply / OK at the bottom.
import '@vscode/codicons/dist/codicon.css';
import './style.css';
import { compoundMembers, portNumber, type Wait, writeCompound } from '../src/shared/compound';
import { type Candidate, signature } from '../src/shared/detect';
import { type EnvRow, groupName, joinArgs, type LaunchConfig, splitArgs, uniqueName, withGroup } from '../src/shared/forms';
import type { DebuggerInfo, DetectedFolder, DialogState, FromDialog, Interpreter, PropSchema, SaveChange, Section, ToDialog } from '../src/shared/protocol';
import { canRun, type Ctx, type Field, type Kind, kindOf, MENU, typeDef, type TypeDef, type Values } from '../src/shared/types';
import { kindIconHtml } from './icons';

const vscode = acquireVsCodeApi();
const post = (m: FromDialog) => vscode.postMessage(m);

interface Item {
  id: string;
  folderPath: string;
  folderName: string;
  section: Section;
  index?: number;
  origName?: string;
  original: string;
  config: LaunchConfig;
  kind: Kind;
  readOnly: boolean;
  allowMultiple: boolean;
  origAllowMultiple: boolean;
  running: boolean;
  isNew: boolean;
  deleted: boolean;
}

/** A folder of the tree, as JetBrains has them under a type: `presentation.group` of its configurations. */
interface FolderRef {
  /** The key of its type (typeOf). */
  type: string;
  /** '' for the type's own configurations, outside any folder. */
  name: string;
}

let state: DialogState | null = null;
let lastConfigs = '';
/** The configurations; their order is that of launch.json (moving them in the tree moves them here). */
let items: Item[] = [];
/** The configuration whose form is shown. */
let selectedId: string | undefined;
/** The configurations selected with it (⌘-click, ⇧-click): moved into a folder, dragged or removed together. */
let selectedIds = new Set<string>();
/** Where ⇧-click selects from. */
let anchorId: string | undefined;
/** A folder selected instead of configurations: its name is edited on the right. */
let selectedFolder: FolderRef | undefined;
/**
 * The folders of each type in the order the tree shows them. A folder made empty, or made and not
 * filled yet, stays until the dialog closes (it isn't saved: a folder is its configurations' group).
 */
const folderLists = new Map<string, string[]>();
/** The configurations of the folder being renamed, as they were when it was selected. */
let folderMembers: string[] = [];
/** What is wrong with the name typed for the selected folder (it isn't applied then). */
let folderError = '';
let newSeq = 0;
let jsonMode = false;
let jsonError = '';
const collapsed = new Set<string>(vscode.getState<{ collapsed?: string[] }>()?.collapsed ?? []);
const collapsedSections = new Set<string>();
/** FastAPI instance found in a file (null: none found). */
const detected = new Map<string, string | null>();
/** The FastAPI form of an item was edited: don't redo "detect automatically" on it. */
const touched = new Set<string>();
/** Script names by package.json path (null: there is no such file). */
const scripts = new Map<string, string[] | null>();
/**
 * The values of each item's form while the dialog is open: choices stay as made (an empty "Module name"
 * would read back from launch.json as "Script path"), and fields hidden by a choice keep their text.
 */
const formCache = new Map<string, Values>();
let browseSeq = 0;
const browseTargets = new Map<number, (path: string, interpreter?: Interpreter) => void>();
/** The right side shows the form of the selected configuration, or what was found in the project. */
let paneMode: 'form' | 'detect' = 'form';
/** What the scan found; null while it runs. */
let detectResult: DetectedFolder[] | null = null;
/** Checkboxes the user changed in the found list, by folder and key. */
const detectChecked = new Map<string, boolean>();
let detectCompound = true;
let detectCompoundName = 'All';
let firstState = true;

// ---------------------------------------------------------------- helpers

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const icon = (name: string, cls = '') => `<span class="codicon codicon-${name} ${cls}"></span>`;
const selected = () => items.find((i) => i.id === selectedId && !i.deleted);
const live = () => items.filter((i) => !i.deleted);
const dirty = (i: Item) => i.isNew || i.deleted || JSON.stringify(i.config) !== i.original || i.allowMultiple !== i.origAllowMultiple;
/** Unsaved edits: changed configurations, or ones moved (launch.json's order changes). */
const anyDirty = () => items.some(dirty) || movedSections().length > 0;
/** Hint text: `code` in backticks. */
const hintHtml = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const fieldsOf = (def: TypeDef) => def.sections.flatMap((s) => s.fields);

function debuggerOf(type: unknown): DebuggerInfo | undefined {
  return state?.debuggers.find((d) => d.type === type);
}

/** The node of the tree a configuration is under: its type (by language, as the "+" list), Compound, or its debugger. */
function typeOf(i: Pick<Item, 'kind' | 'config'>): { key: string; label: string; order: number } {
  const def = typeDef(i.kind);
  if (def) return { key: def.kind, label: def.label, order: MENU.indexOf(def) };
  if (i.kind === 'compound') return { key: 'compound', label: 'Compound', order: 1000 };
  const type = String(i.config.type ?? '?');
  return { key: `t:${type}`, label: debuggerOf(type)?.label ?? type, order: 500 };
}

/** Debuggers offered as they are (with a form from their schema): those without a form of their own here. */
function isOtherDebugger(d: DebuggerInfo): boolean {
  return !!d.launch && !/^pwa-/.test(d.type)
    && !['node', 'node-terminal', 'chrome', 'msedge', 'editor-browser', 'debugpy', 'python', 'go', 'java'].includes(d.type);
}

function selectionKey(i: Item): string {
  return `${i.folderPath}\u0000${i.section}\u0000${String(i.config.name ?? '')}`;
}

function ctxFor(i: Item, forRead = false): Ctx {
  return {
    folder: i.folderPath,
    // Once the FastAPI form was edited, the app name it shows stays as typed.
    detectedApp: forRead && touched.has(i.id) ? undefined : (file) => detected.get(file) ?? undefined,
    scripts: (file) => scripts.get(file) ?? undefined,
  };
}

// ---------------------------------------------------------------- layout

/** JetBrains' Sort Configurations: an arrow down, then a and z. */
const SORT_ICON = '<svg class="svg-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M5.5 2.5v11M2.5 10.5l3 3 3-3"/>'
  + '<path d="M10.2 3.3c.3-.6.9-.9 1.7-.9 1 0 1.6.6 1.6 1.5V7M13.5 4.9h-1.6c-1.1 0-1.9.5-1.9 1.2 0 .7.6 1.1 1.3 1.1 1 0 1.7-.6 2.2-1.4"/>'
  + '<path d="M10.5 9.5h3l-3 4h3"/></svg>';

document.getElementById('app')!.innerHTML = `
<div class="dlg">
  <div class="body">
    <aside class="side" id="side">
      <div class="side-toolbar">
        <button class="tb" id="addBtn" title="Add New Configuration">${icon('add')}</button>
        <button class="tb" id="removeBtn" title="Remove Configuration (⌫)">${icon('remove')}</button>
        <button class="tb" id="copyBtn" title="Copy Configuration (⌘D)">${icon('copy')}</button>
        <button class="tb" id="folderBtn" title="Create New Folder">${icon('new-folder')}</button>
        <button class="tb" id="sortBtn" title="Sort Configurations">${SORT_ICON}</button>
        <span class="tb-sep"></span>
        <button class="tb" id="findBtn" title="Find Configurations in the Project">${icon('wand')}</button>
      </div>
      <div class="tree" id="tree" tabindex="0"></div>
    </aside>
    <div class="vsplit" id="vsplit"></div>
    <div class="right">
      <main class="pane" id="pane"></main>
      <div class="problem" id="problem" hidden></div>
    </div>
  </div>
  <footer class="footer">
    <span class="footer-msg" id="footerMsg"></span>
    <span class="spacer"></span>
    <button class="btn secondary" id="runBtn" title="Apply and run">${icon('play', 'green')}Run</button>
    <button class="btn secondary" id="debugBtn" title="Apply and debug">${icon('debug-alt', 'green')}Debug</button>
    <span class="gap"></span>
    <button class="btn secondary" id="cancelBtn">Cancel</button>
    <button class="btn secondary" id="applyBtn">Apply</button>
    <button class="btn primary" id="okBtn">OK</button>
  </footer>
  <div class="menu" id="addMenu" hidden></div>
  <div class="menu combo-menu" id="comboMenu" hidden></div>
  <div class="menu" id="memberMenu" hidden></div>
</div>`;

const tree = $('tree');
const pane = $('pane');

// ---------------------------------------------------------------- tree

interface TypeNode {
  key: string;
  label: string;
  order: number;
  first: Item;
  folders: { name: string; items: Item[] }[];
  /** Its configurations outside folders. */
  loose: Item[];
}

const sameFolder = (a: FolderRef | undefined, b: FolderRef | undefined) => !!a && !!b && a.type === b.type && a.name === b.name;
/** The key of a folder in the set of collapsed nodes (never in HTML: attributes can't carry the NUL). */
const folderKey = (f: FolderRef) => `f:${f.type}\u0000${f.name}`;
const inFolder = (i: Item, f: FolderRef) => typeOf(i).key === f.type && groupName(i.config) === f.name;
/** The configurations of a folder (or of a type outside folders, name ''), in launch.json order. */
const membersOf = (f: FolderRef) => live().filter((i) => inFolder(i, f));

/** The folders of a type as the tree shows them: those kept here, then any other its configurations name. */
function foldersOf(type: string, list = live()): string[] {
  const names = [...(folderLists.get(type) ?? [])];
  for (const i of list) {
    const g = groupName(i.config);
    if (g && !names.includes(g) && typeOf(i).key === type) names.push(g);
  }
  return names;
}

/** Types, their folders first (as JetBrains has them), then their other configurations. */
function buildTree(): TypeNode[] {
  const all = live();
  const types = new Map<string, TypeNode>();
  for (const i of all) {
    const t = typeOf(i);
    let node = types.get(t.key);
    if (!node) {
      node = { ...t, first: i, folders: [], loose: [] };
      types.set(t.key, node);
    }
    if (!groupName(i.config)) node.loose.push(i);
  }
  for (const node of types.values()) {
    node.folders = foldersOf(node.key, all).map((name) => ({ name, items: all.filter((i) => inFolder(i, { type: node.key, name })) }));
  }
  return [...types.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

/** The configurations in the order of the tree (folded ones too). */
const treeOrder = () => buildTree().flatMap((t) => [...t.folders.flatMap((f) => f.items), ...t.loose]);

function renderTree(): void {
  const multiRoot = (state?.folders.length ?? 0) > 1;
  const showSelection = paneMode === 'form';
  const itemRow = (i: Item, level: number) => {
    const cls = ['row', 'item', showSelection && selectedIds.has(i.id) ? 'selected' : '', dirty(i) ? 'dirty' : '', i.running ? 'running' : ''].join(' ');
    return `<div class="${cls}" data-id="${esc(i.id)}" style="--level:${level}"${i.readOnly ? '' : ' draggable="true"'}>`
      + `<span class="twisty"></span>${kindIconHtml(i.kind, String(i.config.type))}<span class="name">${esc(i.config.name || 'Unnamed')}</span>`
      + `${multiRoot ? `<span class="hint">${esc(i.folderName)}</span>` : ''}${i.readOnly ? icon('lock', 'hint') : ''}</div>`;
  };
  let html = '';
  for (const t of buildTree()) {
    const open = !collapsed.has(t.key);
    html += `<div class="row group" data-group="${esc(t.key)}" style="--level:0">${icon(open ? 'chevron-down' : 'chevron-right', 'twisty')}`
      + `${kindIconHtml(t.first.kind, String(t.first.config.type))}<span class="name">${esc(t.label)}</span></div>`;
    if (!open) continue;
    for (const f of t.folders) {
      const ref = { type: t.key, name: f.name };
      const fOpen = !collapsed.has(folderKey(ref));
      const cls = ['row', 'folder', showSelection && sameFolder(selectedFolder, ref) ? 'selected' : '', f.items.some(dirty) ? 'dirty' : ''].join(' ');
      html += `<div class="${cls}" data-type="${esc(t.key)}" data-folder="${esc(f.name)}" style="--level:1">`
        + `${f.items.length ? icon(fOpen ? 'chevron-down' : 'chevron-right', 'twisty') : '<span class="twisty"></span>'}`
        + `${icon('folder', 'ticon')}<span class="name">${esc(f.name)}</span></div>`;
      if (fOpen) html += f.items.map((i) => itemRow(i, 2)).join('');
    }
    html += t.loose.map((i) => itemRow(i, 1)).join('');
  }
  tree.innerHTML = html || '<div class="empty">No configurations.<br>Click + to add one.</div>';
  currentRow()?.scrollIntoView({ block: 'nearest' });
}

/** The row of the configuration whose form is shown, or of the selected folder. */
function currentRow(): HTMLElement | undefined {
  return [...tree.querySelectorAll<HTMLElement>('.row.item, .row.folder')].find((r) => isCurrent(r));
}

function isCurrent(row: HTMLElement): boolean {
  if (row.dataset.id) return !selectedFolder && row.dataset.id === selectedId;
  return sameFolder(selectedFolder, rowFolder(row));
}

const rowFolder = (row: HTMLElement): FolderRef | undefined => (row.dataset.folder !== undefined ? { type: row.dataset.type!, name: row.dataset.folder } : undefined);

/** Shows the form of a configuration; `ids`: the configurations selected with it. */
function select(id: string | undefined, ids?: Iterable<string>): void {
  if (jsonMode && jsonError) return; // fix the JSON first
  selectedId = id;
  selectedIds = new Set(ids ?? (id ? [id] : []));
  selectedFolder = undefined;
  folderError = '';
  jsonMode = false;
  paneMode = 'form';
  renderTree();
  renderPane();
}

/** Selects a folder: its name on the right; `rename` puts the caret there (a new folder). */
function selectFolder(f: FolderRef, rename = false): void {
  if (jsonMode && jsonError) return;
  if (!sameFolder(selectedFolder, f) || paneMode !== 'form') {
    selectedFolder = f;
    selectedId = undefined;
    selectedIds = new Set();
    folderMembers = membersOf(f).map((i) => i.id);
    folderError = '';
    jsonMode = false;
    paneMode = 'form';
    renderTree();
    renderPane();
  }
  if (rename) {
    const input = $('folderName') as HTMLInputElement | null;
    input?.focus();
    input?.select();
  }
}

/** ⌘-click: adds a configuration to the selection, or takes it out. */
function toggleSelected(id: string): void {
  anchorId = id;
  if (selectedFolder || !selectedId) return select(id);
  const ids = new Set(selectedIds);
  if (ids.has(id) && ids.size > 1) {
    ids.delete(id);
    select(id === selectedId ? [...ids].pop() : selectedId, ids);
  } else {
    ids.add(id);
    select(id, ids);
  }
}

/** ⇧-click: the configurations from the last one clicked to this one, as the tree shows them. */
function selectRange(id: string): void {
  const rows = [...tree.querySelectorAll<HTMLElement>('.row.item')].map((r) => r.dataset.id!);
  const a = rows.indexOf(anchorId ?? selectedId ?? '');
  const b = rows.indexOf(id);
  if (a < 0 || b < 0) return select(id);
  select(id, rows.slice(Math.min(a, b), Math.max(a, b) + 1));
}

function toggle(key: string): void {
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  vscode.setState({ collapsed: [...collapsed] });
  renderTree();
}

tree.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const row = target.closest<HTMLElement>('.row');
  if (!row) return;
  const folder = rowFolder(row);
  if (row.dataset.group) {
    toggle(row.dataset.group);
  } else if (folder) {
    if (target.closest('.twisty')) toggle(folderKey(folder));
    else selectFolder(folder);
  } else if (row.dataset.id) {
    if (e.metaKey || e.ctrlKey) toggleSelected(row.dataset.id);
    else if (e.shiftKey) selectRange(row.dataset.id);
    else {
      anchorId = row.dataset.id;
      select(row.dataset.id);
    }
  }
});

// A double click opens or closes a folder, as in JetBrains' tree.
tree.addEventListener('dblclick', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.row.folder');
  const folder = row && rowFolder(row);
  if (folder && !(e.target as HTMLElement).closest('.twisty')) toggle(folderKey(folder));
});

tree.addEventListener('keydown', (e) => {
  const rows = [...tree.querySelectorAll<HTMLElement>('.row.item, .row.folder')];
  const at = rows.findIndex(isCurrent);
  const activate = (row: HTMLElement | undefined) => {
    const folder = row && rowFolder(row);
    if (folder) selectFolder(folder);
    else if (row?.dataset.id) {
      anchorId = row.dataset.id;
      select(row.dataset.id);
    }
  };
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    activate(rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]);
  } else if (e.key === 'ArrowLeft') {
    // A folder closes; from a configuration in a folder, to the folder.
    const i = selected();
    if (selectedFolder && !collapsed.has(folderKey(selectedFolder)) && membersOf(selectedFolder).length) toggle(folderKey(selectedFolder));
    else if (!selectedFolder && i && groupName(i.config)) selectFolder({ type: typeOf(i).key, name: groupName(i.config) });
  } else if (e.key === 'ArrowRight') {
    if (selectedFolder && collapsed.has(folderKey(selectedFolder))) toggle(folderKey(selectedFolder));
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    removeSelected();
  } else return;
  e.preventDefault();
});

// ---- dragging configurations into folders, out of them, and between others (their order in launch.json)

/** What is dragged: the selected configurations if one of them was picked up, else that one. */
let dragIds: string[] = [];

type Drop = { into: FolderRef } | { before: Item } | { after: Item };

tree.addEventListener('dragstart', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('.row.item')?.dataset.id;
  const item = items.find((i) => i.id === id);
  if (!id || !item || item.readOnly || !e.dataTransfer) {
    e.preventDefault();
    return;
  }
  dragIds = selectedIds.has(id) ? treeOrder().filter((i) => selectedIds.has(i.id) && !i.readOnly).map((i) => i.id) : [id];
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(item.config.name ?? ''));
});

/** Where the dragged configurations would go: only within their type, as in JetBrains. */
function dropAt(e: DragEvent): { row: HTMLElement; drop: Drop } | undefined {
  const dragged = items.filter((i) => dragIds.includes(i.id));
  const type = dragged[0] && typeOf(dragged[0]).key;
  if (!type || dragged.some((i) => typeOf(i).key !== type)) return undefined;
  const row = (e.target as HTMLElement).closest<HTMLElement>('.row');
  if (!row) return undefined;
  const folder = rowFolder(row);
  // Onto its type: out of the folder; onto a folder: into it.
  if (row.dataset.group !== undefined) return row.dataset.group === type ? { row, drop: { into: { type, name: '' } } } : undefined;
  if (folder) return folder.type === type ? { row, drop: { into: folder } } : undefined;
  const target = items.find((i) => i.id === row.dataset.id);
  if (!target || target.readOnly || typeOf(target).key !== type || dragIds.includes(target.id)) return undefined;
  const r = row.getBoundingClientRect();
  return { row, drop: e.clientY > r.top + r.height / 2 ? { after: target } : { before: target } };
}

function clearDropMarks(): void {
  tree.querySelectorAll('.drop-into, .drop-before, .drop-after').forEach((r) => r.classList.remove('drop-into', 'drop-before', 'drop-after'));
}

tree.addEventListener('dragover', (e) => {
  const at = dragIds.length ? dropAt(e) : undefined;
  clearDropMarks();
  if (!at || !e.dataTransfer) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  at.row.classList.add('into' in at.drop ? 'drop-into' : 'before' in at.drop ? 'drop-before' : 'drop-after');
});

tree.addEventListener('dragleave', (e) => {
  if (!tree.contains(e.relatedTarget as Node | null)) clearDropMarks();
});

tree.addEventListener('drop', (e) => {
  const at = dragIds.length ? dropAt(e) : undefined;
  clearDropMarks();
  if (!at) return;
  e.preventDefault();
  moveTo(items.filter((i) => dragIds.includes(i.id)), at.drop);
  dragIds = [];
});

tree.addEventListener('dragend', () => {
  dragIds = [];
  clearDropMarks();
});

/** Configurations into a folder (out of folders: name ''), or next to another one: then launch.json gets them there too. */
function moveTo(moving: Item[], drop: Drop): void {
  const dragged = treeOrder().filter((i) => moving.includes(i));
  const target = 'before' in drop ? drop.before : 'after' in drop ? drop.after : undefined;
  const group = 'into' in drop ? drop.into.name : groupName(target!.config);
  for (const i of dragged) if (groupName(i.config) !== group) i.config = withGroup(i.config, group);
  if (target) {
    items = items.filter((i) => !dragged.includes(i));
    items.splice(items.indexOf(target) + ('after' in drop ? 1 : 0), 0, ...dragged);
  }
  if ('into' in drop && drop.into.name) collapsed.delete(folderKey(drop.into));
  renderTree();
  if (jsonMode && !jsonError) renderPane();
  updateButtons();
}

// ---- 📁 and ↓a

/** The configurations selected, as the tree shows them. */
const selectedItems = () => treeOrder().filter((i) => selectedIds.has(i.id));

/** Where 📁 makes a folder: the type of the selected folder, or of the selected configurations (all of one type). */
function newFolderType(): string | undefined {
  if (selectedFolder) return selectedFolder.type;
  const sel = selectedItems();
  const type = sel[0] && typeOf(sel[0]).key;
  return type && sel.every((i) => !i.readOnly && typeOf(i).key === type) ? type : undefined;
}

/** Create New Folder, or Move Into New Folder with configurations selected, as in JetBrains: "New Folder", its name ready to type. */
function createFolder(): void {
  const type = newFolderType();
  if (!type) return;
  const list = foldersOf(type);
  const name = uniqueName('New Folder', list);
  folderLists.set(type, [...list, name]);
  if (!selectedFolder) for (const i of selectedItems()) i.config = withGroup(i.config, name);
  collapsed.delete(type);
  selectFolder({ type, name }, true);
  updateButtons();
}

/** Renames the selected folder as its name is typed; a name that is empty or another folder's isn't applied. */
function renameFolder(name: string): void {
  const f = selectedFolder;
  if (!f) return;
  const others = foldersOf(f.type).filter((n) => n !== f.name);
  folderError = !name.trim() ? "Folder name shouldn't be empty" : others.includes(name) ? `There is another folder named '${name}'` : '';
  if (!folderError && name !== f.name) {
    folderLists.set(f.type, foldersOf(f.type).map((n) => (n === f.name ? name : n)));
    for (const i of items) if (folderMembers.includes(i.id) && !i.deleted) i.config = withGroup(i.config, name);
    const renamed = { type: f.type, name };
    if (collapsed.delete(folderKey(f))) collapsed.add(folderKey(renamed));
    selectedFolder = renamed;
    renderTree();
  }
  showProblem();
}

/** − on a folder: its configurations go up to their type, as in JetBrains. */
function removeFolder(f: FolderRef): void {
  const members = membersOf(f).filter((i) => !i.readOnly);
  for (const i of members) i.config = withGroup(i.config, '');
  folderLists.set(f.type, foldersOf(f.type).filter((n) => n !== f.name));
  selectedFolder = undefined;
  select(members[0]?.id);
}

/** What ↓a sorts: the selected folder, or the folder (or type) of the selected configuration. */
function sortTarget(): FolderRef | undefined {
  if (selectedFolder) return selectedFolder;
  const i = selected();
  return i ? { type: typeOf(i).key, name: groupName(i.config) } : undefined;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Sort Configurations: by name, in their places in launch.json (the folders stay where they are). */
function sortConfigurations(): void {
  const t = sortTarget();
  if (!t) return;
  const members = membersOf(t).filter((i) => !i.readOnly);
  const sorted = [...members].sort((a, b) => byName.compare(String(a.config.name ?? ''), String(b.config.name ?? '')));
  const places = members.map((m) => items.indexOf(m));
  places.forEach((place, k) => {
    items[place] = sorted[k];
  });
  renderTree();
  updateButtons();
}

// ---------------------------------------------------------------- form building blocks

function field(label: string, control: string, opts: { title?: string; hint?: string; id?: string } = {}): string {
  return `<label class="lbl" ${opts.id ? `for="${opts.id}"` : ''} title="${esc(opts.title ?? '')}">${esc(label)}:</label>`
    + `<div class="ctl">${control}${opts.hint ?? ''}</div>`;
}

type Browse = 'file' | 'folder' | 'any';

function textInput(id: string, value: unknown, opts: { placeholder?: string; browse?: Browse; mono?: boolean; attrs?: string } = {}): string {
  const input = `<input class="inp${opts.mono ? ' mono' : ''}" id="${id}" value="${esc(value)}" placeholder="${esc(opts.placeholder ?? '')}" spellcheck="false" ${opts.attrs ?? ''}>`;
  if (!opts.browse) return input;
  const title = opts.browse === 'folder' ? 'Choose a folder…' : 'Browse…';
  return `<div class="inp-wrap">${input}<button class="inp-btn" data-browse="${opts.browse}" data-target="${id}" title="${title}">${icon('folder')}</button></div>`;
}

function checkbox(id: string, label: string, checked: boolean, title = ''): string {
  return `<label class="chk" title="${esc(title)}"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''}><span>${esc(label)}</span></label>`;
}

function selectBox(id: string, options: [string, string][], value: string, cls = 'sel'): string {
  return `<select class="${cls}" id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
}

function section(key: string, title: string, body: string): string {
  const open = !collapsedSections.has(key);
  return `<div class="section"><div class="section-head" data-section="${key}">${icon(open ? 'chevron-down' : 'chevron-right')}<span>${esc(title)}</span><span class="rule"></span></div>`
    + `<div class="section-body" ${open ? '' : 'hidden'}>${body}</div></div>`;
}

const ENV_TABLE = { key: 'NAME', value: 'value', sep: '=', add: 'Add variable' };

function tableRow([k, v]: EnvRow, t: typeof ENV_TABLE): string {
  return `<div class="env-row"><input class="inp mono env-k" value="${esc(k)}" placeholder="${esc(t.key)}" spellcheck="false">`
    + `<span class="env-eq">${esc(t.sep)}</span><input class="inp mono env-v" value="${esc(v)}" placeholder="${esc(t.value)}" spellcheck="false">`
    + `<button class="tb env-del" title="Remove">${icon('close')}</button></div>`;
}

/** Name = value rows (environment variables, path mappings). */
function tableHtml(id: string, rows: EnvRow[], t = ENV_TABLE, attrs = ''): string {
  return `<div class="env" id="${id}" data-key="${esc(t.key)}" data-value="${esc(t.value)}" data-sep="${esc(t.sep)}" ${attrs}>`
    + `${rows.map((r) => tableRow(r, t)).join('')}<button class="link env-add">${icon('add')} ${esc(t.add)}</button></div>`;
}

function readTable(box: HTMLElement): EnvRow[] {
  return [...box.querySelectorAll<HTMLElement>('.env-row')].map((r) => [
    (r.querySelector('.env-k') as HTMLInputElement).value,
    (r.querySelector('.env-v') as HTMLInputElement).value,
  ]);
}

const val = (id: string) => ($(id) as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';
const checked = (id: string) => !!($(id) as HTMLInputElement | null)?.checked;

// ---------------------------------------------------------------- the form

function renderPane(): void {
  closeCombo();
  closeMemberMenu();
  if (paneMode === 'detect') {
    const scroll = pane.querySelector('.detect-list')?.scrollTop ?? 0;
    pane.innerHTML = detectPane();
    const list = pane.querySelector('.detect-list');
    if (list) list.scrollTop = scroll;
    updateButtons();
    return;
  }
  if (selectedFolder) {
    pane.innerHTML = folderPane(selectedFolder);
    updateButtons();
    showProblem();
    return;
  }
  const i = selected();
  if (!i) {
    pane.innerHTML = live().length
      ? '<div class="pane-empty">Select a configuration, or click + to add one.</div>'
      : `<div class="pane-empty"><p>No run/debug configurations yet.</p><button class="btn primary" id="emptyFind">${icon('wand')}Find in the Project</button>`
        + '<p class="muted">or click + to add one</p></div>';
    updateButtons();
    return;
  }
  const def = typeDef(i.kind);
  const banners: string[] = [];
  if (i.readOnly) banners.push(`<div class="banner">${icon('lock')}Defined in the .code-workspace file — edit it there.</div>`);
  if (state?.brokenFiles.includes(i.folderPath)) {
    banners.push(`<div class="banner error">${icon('error')}launch.json of ${esc(i.folderName)} has syntax errors; fix it before saving here.`
      + ` <button class="link" id="openLaunch">Open launch.json</button></div>`);
  }
  if (def?.extension && !debuggerOf(def.debugType)) {
    banners.push(`<div class="banner warn">${icon('warning')}${esc(def.label)} configurations need the ${esc(def.extension.name)} extension (${esc(def.extension.id)}).`
      + ` <button class="link" data-install="${esc(def.extension.id)}">Install</button></div>`);
  }
  const head = `<div class="pane-head">
      <label class="lbl" for="f-name">Name:</label>
      <input class="inp name" id="f-name" value="${esc(i.config.name)}" spellcheck="false" ${i.readOnly ? 'readonly' : ''}>
      ${i.section === 'configurations' ? checkbox('f-multi', 'Allow multiple instances', i.allowMultiple, 'Start another instance instead of asking to stop the running one') : ''}
      <button class="link json-toggle" id="jsonToggle">${jsonMode ? 'Edit as Form' : 'Edit as JSON'}</button>
    </div>`;
  let body: string;
  if (jsonMode) {
    body = `<textarea class="json mono" id="f-json" spellcheck="false">${esc(JSON.stringify(i.config, null, 4))}</textarea>`
      + `<div class="json-error" id="jsonError">${esc(jsonError)}</div>`;
  } else if (def) {
    body = typedForm(i, def);
  } else if (i.kind === 'compound') {
    body = compoundForm(i);
  } else {
    body = genericForm(i);
  }
  pane.innerHTML = `${head}${banners.join('')}<div class="form ${i.readOnly ? 'readonly' : ''}">${body}</div>`;
  if (i.readOnly) pane.querySelectorAll<HTMLInputElement>('.form input, .form select, .form textarea, .form button').forEach((el) => (el.disabled = true));
  if (!jsonMode && i.kind === 'fastapi') requestDetection(i);
  if (!jsonMode && i.kind === 'npm') requestScripts(i);
  updateButtons();
  showProblem();
  requestValidation();
}

/** A folder: its name, as in JetBrains. */
function folderPane(f: FolderRef): string {
  const label = buildTree().find((t) => t.key === f.type)?.label ?? 'configurations';
  const count = membersOf(f).length;
  return `<div class="pane-head"><label class="lbl" for="folderName">Folder name:</label>`
    + `<input class="inp name" id="folderName" value="${esc(f.name)}" spellcheck="false"></div>`
    + '<div class="folder-info">'
    + `<p>${count ? `${count} ${label} configuration${count === 1 ? '' : 's'}. ` : ''}Drag ${esc(label)} configurations into the folder, or out of it.</p>`
    + '<p class="muted">The Run widget lists them under its name. In launch.json the folder is <code>presentation.group</code>, which VS Code groups its own list by too.</p>'
    + "<p class=\"muted\">Note: empty folders aren't saved.</p></div>";
}

/** Re-renders the form and puts the focus back where it was (a radio button, a select…). */
function rerenderPane(): void {
  const el = document.activeElement as HTMLInputElement | null;
  const focus = el?.id ? `#${CSS.escape(el.id)}` : el?.name ? `input[name="${CSS.escape(el.name)}"][value="${CSS.escape(el.value)}"]` : '';
  renderPane();
  if (focus) pane.querySelector<HTMLElement>(focus)?.focus();
}

function taskOf(i: Item): string {
  return typeof i.config.preLaunchTask === 'string' ? i.config.preLaunchTask : '';
}

function beforeLaunch(i: Item, task: string): string {
  const tasks = state?.tasks[i.folderPath] ?? [];
  const options: [string, string][] = [['', 'None'], ...tasks.map((t): [string, string] => [t, t])];
  if (task && !tasks.includes(task)) options.push([task, `${task} (not found)`]);
  return section('before', 'Before launch', `<div class="grid">${field('Run task', selectBox('f-task', options, task),
    { hint: '<div class="hint-line">A task from tasks.json (preLaunchTask)</div>' })}</div>`);
}

// ---- forms of the configuration types (src/shared/types.ts)

function formValues(i: Item, def: TypeDef): Values {
  const v = def.read(i.config, ctxFor(i, true));
  const cached = formCache.get(i.id);
  if (cached) {
    for (const f of fieldsOf(def)) {
      if (f.labelSelect && f.labelSelect.id in cached) v[f.labelSelect.id] = cached[f.labelSelect.id];
      if (f.rerender && f.id in cached) v[f.id] = cached[f.id];
    }
    for (const f of fieldsOf(def)) if (f.when && !f.when(v) && f.id in cached) v[f.id] = cached[f.id];
  }
  return v;
}

function typedForm(i: Item, def: TypeDef): string {
  const v = formValues(i, def);
  formCache.set(i.id, v);
  const ctx = ctxFor(i);
  const html = def.sections.map((s) => {
    const body = `<div class="grid">${s.fields.filter((f) => !f.when || f.when(v)).map((f) => fieldHtml(i, f, v, ctx)).join('')}</div>`;
    return s.title ? section(s.key, s.title, body) : body;
  }).join('');
  return html + beforeLaunch(i, taskOf(i));
}

const hintOf = (f: Field, v: Values) => (typeof f.hint === 'function' ? f.hint(v) : f.hint ?? '');

function comboList(f: Field, v: Values, ctx: Ctx): string[] {
  return [...new Set([...(f.options ?? []).map(([o]) => o), ...(f.suggest?.(v, ctx) ?? [])])];
}

function fieldHtml(i: Item, f: Field, v: Values, ctx: Ctx): string {
  const id = `f-${f.id}`;
  const value = v[f.id];
  const placeholder = typeof f.placeholder === 'function' ? f.placeholder(v, ctx) : f.placeholder ?? '';
  const hintText = hintOf(f, v);
  let hint = f.hint ? `<div class="hint-line" id="h-${f.id}" ${hintText ? '' : 'hidden'}>${hintHtml(hintText)}</div>` : '';
  let control: string;
  switch (f.type) {
    case 'check':
      return `<span></span><div class="ctl">${checkbox(id, f.label, value === true, f.title)}${hint}</div>`;
    case 'file':
    case 'folder':
    case 'path':
      control = textInput(id, value, { placeholder, mono: f.mono, browse: f.type === 'path' ? 'any' : f.type });
      break;
    case 'combo':
      // An editable combo box: type anything, or pick from the list (↓ or the arrow).
      control = `<div class="inp-wrap">${textInput(id, value, { placeholder, mono: f.mono, attrs: 'autocomplete="off"' })}`
        + `<button class="inp-btn" data-combo="${esc(f.id)}" title="Choose…" tabindex="-1">${icon('chevron-down')}</button></div>`;
      break;
    case 'select': {
      const options = [...(f.options ?? [])];
      if (typeof value === 'string' && !options.some(([o]) => o === value)) options.push([value, value]);
      control = selectBox(id, options, String(value ?? ''));
      break;
    }
    case 'radio':
      control = `<div class="radios" id="${id}">${(f.options ?? []).map(([o, l]) => `<label class="radio"><input type="radio" name="${id}" value="${esc(o)}" ${o === value ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>`;
      break;
    case 'table':
      control = tableHtml(id, Array.isArray(value) ? value : [], f.table ?? ENV_TABLE);
      break;
    case 'python': {
      const interpreters = state?.interpreters[i.folderPath];
      const current = String(value ?? '');
      const options: [string, string][] = [['', 'Default interpreter (selected in VS Code, or python on PATH)']];
      for (const it of interpreters ?? []) options.push([it.path, `${it.label}  ${it.version ?? ''}`]);
      if (current && !options.some(([o]) => o === current)) options.push([current, current]);
      control = `<div class="sel-row">${selectBox(id, options, current)}`
        + `<button class="tb" data-browse="interpreter" data-target="${id}" title="Choose an interpreter or a virtual environment folder…">${icon('folder')}</button></div>`;
      if (interpreters === undefined) hint = `<div class="hint-line">${icon('loading', 'spin')} looking for interpreters…</div>`;
      break;
    }
    case 'static':
      control = `<div class="static-val" id="${id}"><span>${esc(f.text?.(v) ?? '')}</span>`
        + `<button class="tb" data-copy="${id}" title="Copy">${icon('copy')}</button></div>`;
      break;
    default:
      control = textInput(id, value, { placeholder, mono: f.mono });
  }
  if (f.labelSelect) {
    const ls = f.labelSelect;
    const label = `<div class="lbl">${selectBox(`f-${ls.id}`, ls.options, String(v[ls.id] ?? ls.options[0][0]), 'sel lbl-select')}</div>`;
    return `${label}<div class="ctl">${control}${hint}</div>`;
  }
  return field(f.label, control, { title: f.title, hint, id: f.type === 'radio' ? undefined : id });
}

function readTyped(i: Item, def: TypeDef): Values {
  const v: Values = { ...(formCache.get(i.id) ?? formValues(i, def)) };
  for (const f of fieldsOf(def)) {
    if (f.labelSelect) {
      const sel = $(`f-${f.labelSelect.id}`) as HTMLSelectElement | null;
      if (sel) v[f.labelSelect.id] = sel.value;
    }
    const el = $(`f-${f.id}`);
    if (!el || f.type === 'static') continue;
    if (f.type === 'check') v[f.id] = (el as HTMLInputElement).checked;
    else if (f.type === 'radio') v[f.id] = el.querySelector<HTMLInputElement>('input:checked')?.value ?? '';
    else if (f.type === 'table') v[f.id] = readTable(el);
    else v[f.id] = (el as HTMLInputElement).value;
  }
  formCache.set(i.id, v);
  return v;
}

/** Hints and read-only fields that follow other fields (a port in a command line…). */
function updateLive(i: Item, def: TypeDef): void {
  const v = formCache.get(i.id);
  if (!v) return;
  for (const f of fieldsOf(def)) {
    const h = $(`h-${f.id}`);
    if (h && typeof f.hint === 'function') {
      const t = f.hint(v);
      h.innerHTML = hintHtml(t);
      h.hidden = !t;
    }
    if (f.type === 'static' && f.text) {
      const el = $(`f-${f.id}`)?.querySelector('span');
      if (el) el.textContent = f.text(v);
    }
  }
}

function requestDetection(i: Item): void {
  const file = (val('f-appFile') || String(formCache.get(i.id)?.appFile ?? '')).trim();
  if (file && !detected.has(file)) post({ type: 'detectApp', file });
}

function packageJsonOf(i: Item): string {
  return (val('f-packageJson') || String(formCache.get(i.id)?.packageJson ?? '')).trim() || `${i.folderPath}/package.json`;
}

function requestScripts(i: Item): void {
  const file = packageJsonOf(i);
  if (!scripts.has(file)) post({ type: 'readScripts', file });
}

// ---- Compound: its configurations in the order they start, and when each is ready for the ones below
// it (src/shared/compound.ts). A list with + − ↑ ↓, as JetBrains lists have.

type How = 'started' | 'port' | 'output' | 'exit';

interface MemberRow {
  name: string;
  /** Another workspace folder's configuration (by folder name). */
  folder?: string;
  how: How;
  /** As typed: written to launch.json once it is a port number. */
  port: string;
  text: string;
}

const HOWS: [How, string][] = [['started', 'started'], ['port', 'port is open'], ['output', 'output has'], ['exit', 'finished']];

/**
 * The members of each compound while the dialog is open. The last one's wait isn't written (nothing
 * starts after it) but stays here, should it move up again.
 */
const memberRows = new Map<string, MemberRow[]>();
/** The selected row of each compound's list. */
const memberSel = new Map<string, number>();

function rowsOf(i: Item): MemberRow[] {
  let rows = memberRows.get(i.id);
  if (!rows) {
    rows = compoundMembers(i.config).map((m) => {
      const w = m.wait;
      return {
        name: m.name, folder: m.folder,
        how: !w ? 'started' : 'port' in w ? 'port' : 'output' in w ? 'output' : 'exit',
        port: w && 'port' in w ? String(w.port) : '',
        text: w && 'output' in w ? w.output : '',
      };
    });
    memberRows.set(i.id, rows);
  }
  return rows;
}

function waitOf(r: MemberRow): Wait | undefined {
  if (r.how === 'port') {
    const port = portNumber(r.port);
    return port ? { port } : undefined;
  }
  if (r.how === 'output') return r.text ? { output: r.text } : undefined;
  return r.how === 'exit' ? { exit: true } : undefined;
}

function setRows(i: Item, rows: MemberRow[]): void {
  memberRows.set(i.id, rows);
  i.config = writeCompound(i.config, rows.map((r) => {
    const wait = waitOf(r);
    return { name: r.name, ...(r.folder ? { folder: r.folder } : {}), ...(wait ? { wait } : {}) };
  }));
}

/** The configuration a member names: in the folder it names, in the compound's own, or the only one so named (as VS Code finds it). */
function memberItem(i: Item, r: { name: string; folder?: string }): Item | undefined {
  const named = live().filter((o) => o.section === 'configurations' && String(o.config.name) === r.name);
  if (r.folder) return named.find((o) => o.folderName === r.folder);
  return named.find((o) => o.folderPath === i.folderPath) ?? (named.length === 1 ? named[0] : undefined);
}

function compoundForm(i: Item): string {
  const rows = rowsOf(i);
  const sel = Math.min(memberSel.get(i.id) ?? 0, rows.length - 1);
  const tb = (id: string, codicon: string, title: string, off: boolean) => `<button class="tb" id="${id}" title="${title}" ${off ? 'disabled' : ''}>${icon(codicon)}</button>`;
  const toolbar = `<div class="mlist-toolbar">${tb('mAdd', 'add', 'Add Configuration', false)}${tb('mRemove', 'remove', 'Remove (⌫)', sel < 0)}`
    + `${tb('mUp', 'arrow-up', 'Move Up (⌥↑)', sel <= 0)}${tb('mDown', 'arrow-down', 'Move Down (⌥↓)', sel < 0 || sel >= rows.length - 1)}</div>`;
  const body = rows.length
    ? (rows.length > 1 ? '<div class="mlist-head"><span>Configuration</span><span>Ready when</span></div>' : '')
      + rows.map((r, n) => memberRowHtml(i, r, n, n === sel, n === rows.length - 1)).join('')
    : '<div class="mlist-empty">No configurations yet: click + to add them.</div>';
  const hint = '<div class="hint-line">They start from the top down: each one starts when the ones above it are ready.</div>';
  return `<div class="grid">${field('Configurations', `<div class="mlist" id="mlist" tabindex="0">${toolbar}<div class="mlist-rows">${body}</div></div>${hint}`)}`
    + `<span></span><div class="ctl">${checkbox('f-stopall', 'Stop all of them when one is stopped', i.config.stopAll === true)}</div></div>`
    + beforeLaunch(i, taskOf(i));
}

function memberRowHtml(i: Item, r: MemberRow, n: number, selected: boolean, last: boolean): string {
  const target = memberItem(i, r);
  const iconHtml = target ? kindIconHtml(target.kind, String(target.config.type)) : icon('warning', 'ticon');
  const where = r.folder && r.folder !== i.folderName ? `<span class="hint">${esc(r.folder)}</span>` : '';
  let wait = '';
  // Nothing starts after the last one: nothing waits for it.
  if (!last) {
    wait = `<select class="sel m-how${r.how === 'started' ? ' none' : ''}" data-m="${n}" title="When the configurations below it start">`
      + HOWS.map(([v, l]) => `<option value="${v}" ${v === r.how ? 'selected' : ''}>${l}</option>`).join('') + '</select>';
    if (r.how === 'port') wait += `<input class="inp m-port" data-m="${n}" value="${esc(r.port)}" placeholder="port" spellcheck="false" title="A port on this machine, open once it accepts connections">`;
    if (r.how === 'output') wait += `<input class="inp mono m-text" data-m="${n}" value="${esc(r.text)}" placeholder="text it prints when ready" spellcheck="false">`;
  }
  return `<div class="mrow${selected ? ' selected' : ''}${target ? '' : ' missing'}" data-m="${n}" ${target ? '' : `title="No configuration named '${esc(r.name)}'"`}>`
    + `<span class="mname">${iconHtml}<span class="name">${esc(r.name)}</span>${where}</span><span class="mwait">${wait}</span></div>`;
}

/** The selected row, without building the form again (the focus stays where it is). */
function selectMember(i: Item, n: number): void {
  const rows = rowsOf(i);
  if (!rows.length) return;
  n = Math.max(0, Math.min(rows.length - 1, n));
  memberSel.set(i.id, n);
  pane.querySelectorAll<HTMLElement>('.mrow').forEach((r) => r.classList.toggle('selected', Number(r.dataset.m) === n));
  ($('mRemove') as HTMLButtonElement).disabled = false;
  ($('mUp') as HTMLButtonElement).disabled = n <= 0;
  ($('mDown') as HTMLButtonElement).disabled = n >= rows.length - 1;
}

/** Members added, removed or moved: the form again, the list focused. */
function membersChanged(i: Item, rows: MemberRow[], sel: number): void {
  setRows(i, rows);
  memberSel.set(i.id, sel);
  renderPane();
  $('mlist')?.focus();
  markDirty();
}

function moveMember(i: Item, by: number): void {
  const rows = [...rowsOf(i)];
  const at = memberSel.get(i.id) ?? 0;
  const to = at + by;
  if (at < 0 || at >= rows.length || to < 0 || to >= rows.length) return;
  [rows[at], rows[to]] = [rows[to], rows[at]];
  membersChanged(i, rows, to);
}

function removeMember(i: Item): void {
  const rows = [...rowsOf(i)];
  const at = memberSel.get(i.id) ?? 0;
  if (at < 0 || at >= rows.length) return;
  rows.splice(at, 1);
  membersChanged(i, rows, Math.min(at, rows.length - 1));
}

/** What + offers: the configurations of the folder not in the list yet, then those of the other folders. */
function memberCandidates(i: Item): { item: Item; folder?: string }[] {
  const inList = new Set(rowsOf(i).map((r) => memberItem(i, r)));
  const free = live().filter((o) => o.section === 'configurations' && !inList.has(o) && String(o.config.name ?? '').trim());
  return [
    ...free.filter((o) => o.folderPath === i.folderPath).map((item) => ({ item })),
    ...free.filter((o) => o.folderPath !== i.folderPath && o.folderPath && !o.readOnly).map((item) => ({ item, folder: item.folderName })),
  ];
}

function showMemberMenu(i: Item): void {
  const menu = $('memberMenu');
  const list = memberCandidates(i);
  menu.innerHTML = '<div class="menu-title">Add Configuration</div>' + (list.length
    ? list.map(({ item, folder }, n) => `<div class="menu-item" data-member="${n}">${kindIconHtml(item.kind, String(item.config.type))}`
      + `<span>${esc(item.config.name)}</span>${folder ? `<span class="menu-hint">${esc(folder)}</span>` : ''}</div>`).join('')
    : `<div class="menu-empty">${live().some((o) => o.section === 'configurations') ? 'All of them are in the list' : 'No configurations yet'}</div>`);
  const r = $('mAdd').getBoundingClientRect();
  menu.style.left = `${r.left}px`;
  menu.style.top = `${r.bottom + 4}px`;
  menu.hidden = false;
}

const closeMemberMenu = () => ($('memberMenu').hidden = true);

$('memberMenu').addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('[data-member]');
  const i = selected();
  if (!row || !i) return;
  const picked = memberCandidates(i)[Number(row.dataset.member)];
  closeMemberMenu();
  if (!picked) return;
  const rows = [...rowsOf(i), { name: String(picked.item.config.name), ...(picked.folder ? { folder: picked.folder } : {}), how: 'started' as How, port: '', text: '' }];
  membersChanged(i, rows, rows.length - 1);
});

/** Typed into a row: what it waits for. */
function memberInput(i: Item, el: HTMLInputElement | HTMLSelectElement): void {
  const n = Number(el.dataset.m);
  const rows = rowsOf(i).map((r) => ({ ...r }));
  const r = rows[n];
  if (!r) return;
  if (el.classList.contains('m-how')) {
    r.how = el.value as How;
    setRows(i, rows);
    memberSel.set(i.id, n);
    renderPane();
    pane.querySelector<HTMLElement>(`.m-port[data-m="${n}"], .m-text[data-m="${n}"]`)?.focus();
    return;
  }
  if (el.classList.contains('m-port')) r.port = el.value;
  else r.text = el.value;
  setRows(i, rows);
}

/**
 * A configuration renamed: the compounds that run it follow (their lists name it). Not when the name
 * is ambiguous: another configuration of the folder has the old name or the new one.
 */
function renameInCompounds(i: Item, from: string | undefined, to: string): void {
  if (i.section !== 'configurations' || !from || !to || from === to) return;
  const others = live().filter((o) => o !== i && o.section === 'configurations' && o.folderPath === i.folderPath);
  if (others.some((o) => [from, to].includes(String(o.config.name)))) return;
  let any = false;
  for (const c of live().filter((o) => o.section === 'compounds' && !o.readOnly)) {
    const rows = rowsOf(c);
    const refers = (r: MemberRow) => r.name === from && (r.folder ? r.folder === i.folderName : c.folderPath === i.folderPath);
    if (!rows.some(refers)) continue;
    setRows(c, rows.map((r) => (refers(r) ? { ...r, name: to } : r)));
    any = true;
  }
  if (any) renderTree();
}

// ---- Any other debugger type: a form from the debugger's schema

const PRIMARY = ['program', 'module', 'args', 'runtimeExecutable', 'runtimeArgs', 'cwd', 'env', 'envFile', 'console',
  'url', 'webRoot', 'port', 'host', 'processId', 'stopOnEntry', 'sourceMaps', 'outFiles', 'skipFiles'];
const HIDDEN = new Set(['name', 'type', 'request', 'preLaunchTask', 'postDebugTask', 'presentation', 'internalConsoleOptions', 'debugServer', '__configurationTarget']);
const PATHS = new Set(['program', 'cwd', 'envFile', 'webRoot', 'runtimeExecutable', 'miDebuggerPath', 'sourceFileMap', 'localRoot']);

function schemaProps(i: Item): Record<string, PropSchema> {
  const d = debuggerOf(i.config.type);
  const request = i.config.request === 'attach' ? 'attach' : 'launch';
  return d?.[request]?.properties ?? {};
}

function genericForm(i: Item): string {
  const props = schemaProps(i);
  const d = debuggerOf(i.config.type);
  const keys = Object.keys(props).filter((k) => !HIDDEN.has(k) && !props[k].deprecationMessage);
  const primary = PRIMARY.filter((k) => keys.includes(k) || k in i.config);
  const extra = Object.keys(i.config).filter((k) => !HIDDEN.has(k) && !keys.includes(k) && !primary.includes(k));
  const rest = keys.filter((k) => !primary.includes(k)).sort();
  const info = field('Type', `<span class="static">${esc(d?.label ?? i.config.type)} <span class="muted">(${esc(i.config.type)}, ${esc(i.config.request ?? 'launch')})</span></span>`);
  const primaryHtml = primary.map((k) => propField(i, k, props[k])).join('');
  const moreHtml = [...rest, ...extra].map((k) => propField(i, k, props[k])).join('');
  const missing = !d ? `<div class="banner warn">${icon('warning')}No installed extension provides the "${esc(i.config.type)}" debugger.</div>` : '';
  return `${missing}<div class="grid">${info}${primaryHtml}</div>`
    + (moreHtml ? section(`more:${i.config.type}`, `More options (${rest.length + extra.length})`, `<div class="grid">${moreHtml}</div>`) : '')
    + beforeLaunch(i, taskOf(i));
}

function typesOf(p: PropSchema | undefined): string[] {
  if (!p?.type) return [];
  return Array.isArray(p.type) ? p.type : [p.type];
}

const LABELS: Record<string, string> = {
  cwd: 'Working directory', env: 'Environment variables', envFile: 'Env file', args: 'Arguments',
  runtimeArgs: 'Runtime arguments', url: 'URL', webRoot: 'Web root', processId: 'Process ID', outFiles: 'Output files',
  miDebuggerPath: 'Debugger path', MIMode: 'MI mode',
};

/** "runtimeExecutable" → "Runtime executable" (the raw name stays in the tooltip). */
function humanize(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().split(/\s+/);
  return words.map((w, n) => (n === 0 ? w[0].toUpperCase() + w.slice(1) : /^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(' ');
}

function propField(i: Item, key: string, p: PropSchema | undefined): string {
  const value = i.config[key];
  const title = p?.markdownDescription ?? p?.description ?? '';
  const id = `p-${key}`;
  const types = typesOf(p);
  const attrs = `data-prop="${esc(key)}"`;
  let control: string;
  if (p?.enum && p.enum.every((e) => typeof e === 'string')) {
    const options = ['', ...(p.enum as string[])];
    const current = typeof value === 'string' ? value : '';
    control = `<select class="sel" id="${id}" ${attrs} data-kind="string">${options.map((o) => `<option value="${esc(o)}" ${o === current ? 'selected' : ''}>${esc(o || `(default${p.default !== undefined ? `: ${p.default}` : ''})`)}</option>`).join('')}</select>`;
  } else if (types.includes('boolean') && (value === undefined || typeof value === 'boolean')) {
    // Not a checkbox: "not set" is a state of its own (schema defaults are often only completion hints).
    const current = value === true ? 'true' : value === false ? 'false' : '';
    control = `<select class="sel short" id="${id}" ${attrs} data-kind="boolean">${([['', '(default)'], ['true', 'Yes'], ['false', 'No']] as const)
      .map(([v, l]) => `<option value="${v}" ${v === current ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  } else if (types.includes('object') && key === 'env') {
    control = tableHtml(id, Object.entries((value as Record<string, string>) ?? {}).map(([k, v]) => [k, String(v)]), ENV_TABLE, `${attrs} data-kind="env"`);
  } else if ((types.includes('array') && (!p?.items || typesOf(p.items).includes('string'))) && (value === undefined || Array.isArray(value) || typeof value === 'string')) {
    control = textInput(id, joinArgs(value), { mono: true, attrs: `${attrs} data-kind="args"` });
  } else if ((types.includes('string') || types.length === 0) && (value === undefined || typeof value === 'string') && types.every((t) => t === 'string' || t === 'null')) {
    control = textInput(id, value ?? '', {
      browse: PATHS.has(key) ? (key === 'cwd' || key === 'webRoot' ? 'folder' : 'file') : undefined,
      placeholder: p?.default !== undefined ? String(p.default) : '',
      attrs: `${attrs} data-kind="string"`,
    });
  } else if ((types.includes('number') || types.includes('integer')) && (value === undefined || typeof value === 'number')) {
    control = `<input class="inp" type="number" id="${id}" ${attrs} data-kind="number" value="${esc(value ?? '')}" placeholder="${esc(p?.default ?? '')}">`;
  } else {
    control = `<input class="inp mono" id="${id}" ${attrs} data-kind="json" value="${esc(value === undefined ? '' : JSON.stringify(value))}" placeholder="${esc(p?.default !== undefined ? JSON.stringify(p.default) : 'JSON value')}" spellcheck="false">`;
  }
  return field(humanize(key), control, { title: `${key}${title ? ` — ${title}` : ''}`, id });
}

function applyPropInput(i: Item, el: HTMLElement): void {
  const key = el.dataset.prop!;
  const kind = el.dataset.kind;
  const c = { ...i.config };
  const input = el as HTMLInputElement;
  if (kind === 'boolean') {
    if (input.value === '') delete c[key];
    else c[key] = input.value === 'true';
  } else if (kind === 'string') {
    if (input.value === '') delete c[key];
    else c[key] = input.value;
  } else if (kind === 'number') {
    if (input.value === '') delete c[key];
    else c[key] = Number(input.value);
  } else if (kind === 'args') {
    const list = splitArgs(input.value);
    if (!list.length) delete c[key];
    else c[key] = list;
  } else if (kind === 'json') {
    if (input.value.trim() === '') delete c[key];
    else {
      try {
        c[key] = JSON.parse(input.value);
        input.classList.remove('invalid');
      } catch {
        input.classList.add('invalid');
        return;
      }
    }
  }
  i.config = c;
}

// ---------------------------------------------------------------- reading the form back

function syncFromForm(): void {
  const i = selected();
  if (!i || i.readOnly || jsonMode) return;
  const def = typeDef(i.kind);
  if (def) {
    i.config = def.write(i.config, readTyped(i, def), ctxFor(i));
    setTask(i);
    updateLive(i, def);
  } else if (i.kind === 'compound') {
    // (Its configurations change through the list: setRows.)
    const c = { ...i.config };
    if (checked('f-stopall')) c.stopAll = true;
    else delete c.stopAll;
    i.config = c;
    setTask(i);
  } else {
    setTask(i);
  }
}

function setTask(i: Item): void {
  if (!$('f-task')) return;
  const task = val('f-task');
  const c = { ...i.config };
  if (task) c.preLaunchTask = task;
  else delete c.preLaunchTask;
  i.config = c;
}

function markDirty(): void {
  const i = selected();
  const row = i && tree.querySelector(`.row.item[data-id="${CSS.escape(i.id)}"]`);
  if (i && row) {
    row.classList.toggle('dirty', dirty(i));
    row.querySelector('.name')!.textContent = String(i.config.name || 'Unnamed');
  }
  updateButtons();
  requestValidation();
}

// ---- what is wrong with the selected configuration, at the bottom of the form, as in JetBrains

/** By item: an error keeps it from running, a warning doesn't. */
const problems = new Map<string, { error?: string; warning?: string }>();
let validateTimer: number | undefined;

function requestValidation(): void {
  clearTimeout(validateTimer);
  validateTimer = window.setTimeout(() => {
    const i = selected();
    if (!i || paneMode !== 'form') return;
    if (i.kind === 'compound') {
      // Checked here: the extension doesn't know the unsaved configurations.
      const rows = rowsOf(i);
      const waiting = rows.slice(0, -1);
      const missing = rows.find((r) => !memberItem(i, r));
      const noPort = waiting.find((r) => r.how === 'port' && !portNumber(r.port));
      const noText = waiting.find((r) => r.how === 'output' && !r.text);
      problems.set(i.id, missing ? { error: `No configuration named '${missing.name}'` }
        : noPort ? { error: noPort.port.trim() ? `'${noPort.name}': ${noPort.port.trim()} isn't a port` : `'${noPort.name}': type the port to wait for` }
        : noText ? { error: `'${noText.name}': type the text to wait for` }
        : rows.length ? {} : { warning: 'Add the configurations to run together' });
      showProblem();
      return;
    }
    post({ type: 'validate', id: i.id, folderPath: i.folderPath, kind: i.kind, config: i.config });
  }, 250);
}

function showProblem(): void {
  const i = paneMode === 'form' ? selected() : undefined;
  const p = selectedFolder && paneMode === 'form' ? { error: folderError || undefined } : i ? problems.get(i.id) : undefined;
  const el = $('problem');
  const text = p?.error ? `Error: ${p.error}` : p?.warning ? `Warning: ${p.warning}` : '';
  el.hidden = !text;
  el.className = `problem ${p?.error ? 'error' : 'warning'}`;
  el.innerHTML = text ? `${icon(p?.error ? 'error' : 'warning')}<span>${esc(text)}</span>` : '';
  updateButtons();
}

pane.addEventListener('input', (e) => {
  if (detectEvent(e)) return;
  if ((e.target as HTMLElement).id === 'folderName') {
    renameFolder((e.target as HTMLInputElement).value);
    updateButtons();
    return;
  }
  const i = selected();
  if (!i || i.readOnly) return;
  const el = e.target as HTMLElement;
  if (el.id === 'f-name') {
    i.config = { ...i.config, name: (el as HTMLInputElement).value };
  } else if (el.id === 'f-json') {
    try {
      const parsed = JSON.parse((el as HTMLTextAreaElement).value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('A configuration is a JSON object');
      const moved = groupName(parsed) !== groupName(i.config);
      i.config = parsed;
      jsonError = '';
      formCache.delete(i.id);
      memberRows.delete(i.id);
      ($('f-name') as HTMLInputElement).value = String(parsed.name ?? '');
      // Another presentation.group: it is in another folder now.
      if (moved) renderTree();
    } catch (err) {
      jsonError = (err as Error).message;
    }
    $('jsonError').textContent = jsonError;
  } else if (el.id === 'f-multi') {
    i.allowMultiple = (el as HTMLInputElement).checked;
  } else if (el.closest('.mlist')) {
    memberInput(i, el as HTMLInputElement);
  } else if (el.dataset.prop) {
    if (el.dataset.kind === 'env') return; // env rows of a generic form: handled below
    applyPropInput(i, el);
  } else if (el.closest('[data-kind="env"]')) {
    const box = el.closest<HTMLElement>('[data-kind="env"]')!;
    const env = Object.fromEntries(readTable(box).filter(([k]) => k.trim()));
    const c = { ...i.config };
    if (Object.keys(env).length) c[box.dataset.prop!] = env;
    else delete c[box.dataset.prop!];
    i.config = c;
  } else {
    if (el.id === 'f-appName' || el.id === 'f-appFile') touched.add(i.id);
    syncFromForm();
  }
  markDirty();
});

/** The name of the selected configuration before it was edited (to rename it in compounds). */
let nameBefore: string | undefined;
pane.addEventListener('focusin', (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'f-name') nameBefore = String(selected()?.config.name ?? '');
  // A field of a compound's row selects the row.
  const row = el.closest<HTMLElement>('.mrow');
  const i = selected();
  if (row && i) selectMember(i, Number(row.dataset.m));
});

pane.addEventListener('change', (e) => {
  if (detectEvent(e)) return;
  const i = selected();
  const el = e.target as HTMLInputElement;
  if (!i || i.readOnly || jsonMode) return;
  if (el.id === 'f-name') {
    renameInCompounds(i, nameBefore, el.value);
    nameBefore = el.value;
    return;
  }
  const def = typeDef(i.kind);
  const id = (el.type === 'radio' ? el.name : el.id).replace(/^f-/, '');
  // Choices that show other fields rebuild the form.
  if (def && fieldsOf(def).some((f) => (f.id === id && f.rerender) || f.labelSelect?.id === id)) {
    syncFromForm();
    rerenderPane();
    markDirty();
  } else if (el.id === 'f-appFile') {
    requestDetection(i);
  } else if (el.id === 'f-packageJson') {
    requestScripts(i);
    updateScripts(i);
  }
});

/** New suggestions for the npm Scripts field, if its list is open. */
function updateScripts(i: Item): void {
  if (!$('comboMenu').hidden && comboFor?.id === 'f-script') openCombo(i, 'script');
}

// ---- the list of an editable combo box

let comboFor: HTMLInputElement | null = null;
let comboActive = 0;

function openCombo(i: Item, fieldId: string): void {
  const def = typeDef(i.kind);
  const f = def && fieldsOf(def).find((x) => x.id === fieldId);
  const input = $(`f-${fieldId}`) as HTMLInputElement | null;
  if (!def || !f || !input) return;
  const options = comboList(f, readTyped(i, def), ctxFor(i));
  const menu = $('comboMenu');
  comboFor = input;
  comboActive = Math.max(0, options.indexOf(input.value));
  menu.innerHTML = options.length
    ? options.map((o, n) => `<div class="menu-item${n === comboActive ? ' active' : ''}" data-value="${esc(o)}"><span>${esc(o)}</span></div>`).join('')
    : `<div class="menu-empty">${fieldId === 'script' ? 'No scripts in this package.json' : 'Nothing to choose from'}</div>`;
  const r = input.getBoundingClientRect();
  menu.style.left = `${r.left}px`;
  menu.style.top = `${r.bottom + 2}px`;
  menu.style.minWidth = `${r.width}px`;
  menu.hidden = false;
  menu.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
}

function closeCombo(): void {
  $('comboMenu').hidden = true;
  comboFor = null;
}

function pickCombo(value: string): void {
  const input = comboFor;
  closeCombo();
  if (!input) return;
  input.value = value;
  input.focus();
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Keys while a combo list is open; true when handled. */
function comboKey(e: KeyboardEvent): boolean {
  const rows = [...$('comboMenu').querySelectorAll<HTMLElement>('.menu-item')];
  if (e.key === 'Escape') closeCombo();
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
    rows[comboActive]?.classList.remove('active');
    comboActive = (comboActive + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows[comboActive].classList.add('active');
    rows[comboActive].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && rows[comboActive]) pickCombo(rows[comboActive].dataset.value ?? '');
  else if (e.key === 'Tab') {
    closeCombo();
    return false;
  } else return false;
  return true;
}

$('comboMenu').addEventListener('mousedown', (e) => {
  e.preventDefault(); // keep the focus in the input
  const row = (e.target as HTMLElement).closest<HTMLElement>('.menu-item');
  if (row) pickCombo(row.dataset.value ?? '');
});

// The keys of a compound's list: ↑ ↓ select, ⌥↑ ⌥↓ move, Delete removes.
pane.addEventListener('keydown', (e) => {
  const i = selected();
  if ((e.target as HTMLElement).id !== 'mlist' || !i || i.readOnly) return;
  const at = memberSel.get(i.id) ?? 0;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const by = e.key === 'ArrowUp' ? -1 : 1;
    if (e.altKey) moveMember(i, by);
    else selectMember(i, at + by);
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    removeMember(i);
  } else return;
  e.preventDefault();
});

pane.addEventListener('keydown', (e) => {
  const input = e.target as HTMLInputElement;
  const i = selected();
  if (!i || !$('comboMenu').hidden || e.key !== 'ArrowDown' || !input.closest('.inp-wrap')?.querySelector('[data-combo]')) return;
  e.preventDefault();
  e.stopPropagation(); // the same ↓ would move through the list just opened
  openCombo(i, input.id.replace(/^f-/, ''));
});

// Enter in a folder's name: back to the tree, as in JetBrains.
pane.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).id !== 'folderName' || e.key !== 'Enter' || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  tree.focus();
});

pane.addEventListener('scroll', closeCombo);

pane.addEventListener('click', (e) => {
  if (detectEvent(e)) return;
  const el = e.target as HTMLElement;
  if (el.closest('#emptyFind')) {
    startDetect();
    return;
  }
  const i = selected();
  const head = el.closest<HTMLElement>('.section-head');
  if (head) {
    const key = head.dataset.section!;
    if (collapsedSections.has(key)) collapsedSections.delete(key);
    else collapsedSections.add(key);
    renderPane();
    return;
  }
  if (!i) return;
  // A compound's list.
  if (el.closest('#mAdd')) {
    if ($('memberMenu').hidden) showMemberMenu(i);
    else closeMemberMenu();
    return;
  }
  if (el.closest('#mRemove')) return removeMember(i);
  if (el.closest('#mUp')) return moveMember(i, -1);
  if (el.closest('#mDown')) return moveMember(i, 1);
  const mrow = el.closest<HTMLElement>('.mrow');
  if (mrow && !el.closest('select, input')) {
    selectMember(i, Number(mrow.dataset.m));
    $('mlist').focus();
    return;
  }
  if (el.closest('#jsonToggle')) {
    if (jsonMode && jsonError) return;
    jsonMode = !jsonMode;
    jsonError = '';
    renderPane();
  } else if (el.closest('[data-combo]')) {
    const id = el.closest<HTMLElement>('[data-combo]')!.dataset.combo!;
    if (!$('comboMenu').hidden && comboFor?.id === `f-${id}`) closeCombo();
    else openCombo(i, id);
  } else if (el.closest('[data-copy]')) {
    const text = $(el.closest<HTMLElement>('[data-copy]')!.dataset.copy!).textContent ?? '';
    void navigator.clipboard.writeText(text).then(() => setMessage('Copied'), () => setMessage('Select the text and copy it', true));
  } else if (el.closest('[data-install]')) {
    post({ type: 'installExtension', id: el.closest<HTMLElement>('[data-install]')!.dataset.install! });
    setMessage('Installing… the form is ready as soon as the extension is.');
  } else if (el.closest('#openLaunch')) {
    post({ type: 'openLaunchJson', folderPath: i.folderPath });
  } else if (el.closest('.env-add')) {
    const box = el.closest<HTMLElement>('.env')!;
    const row = document.createElement('div');
    row.innerHTML = tableRow(['', ''], { key: box.dataset.key ?? 'NAME', value: box.dataset.value ?? 'value', sep: box.dataset.sep ?? '=', add: '' });
    const added = row.firstElementChild as HTMLElement;
    box.insertBefore(added, el.closest('.env-add'));
    (added.querySelector('.env-k') as HTMLInputElement).focus();
  } else if (el.closest('.env-del')) {
    const row = el.closest('.env-row')!;
    const box = row.closest<HTMLElement>('.env')!;
    row.remove();
    box.querySelector('input')?.dispatchEvent(new Event('input', { bubbles: true }));
    if (!box.querySelector('input')) {
      // Last row removed: sync directly.
      if (box.dataset.kind === 'env') {
        const c = { ...i.config };
        delete c[box.dataset.prop!];
        i.config = c;
      } else {
        syncFromForm();
      }
      markDirty();
    }
  } else if (el.closest('[data-browse]')) {
    const btn = el.closest<HTMLElement>('[data-browse]')!;
    const target = $(btn.dataset.target!) as HTMLInputElement | HTMLSelectElement;
    const requestId = ++browseSeq;
    browseTargets.set(requestId, (p, interpreter) => {
      // A picked interpreter joins the list of the folder's interpreters.
      if (interpreter && state) {
        const list = (state.interpreters[i.folderPath] ??= []);
        if (!list.some((x) => x.path === p)) list.push(interpreter);
      }
      if (target instanceof HTMLSelectElement && ![...target.options].some((o) => o.value === p)) {
        target.add(new Option(interpreter ? `${interpreter.label}  ${interpreter.version ?? ''}` : p, p));
      }
      target.value = p;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
    });
    post({ type: 'browse', requestId, kind: btn.dataset.browse as Browse | 'interpreter', current: target.value, folderPath: i.folderPath });
  }
});

// ---------------------------------------------------------------- add / remove / copy

function folderForNew(): { path: string; name: string } | undefined {
  const i = selected() ?? (selectedFolder ? membersOf(selectedFolder)[0] : undefined);
  if (i && !i.readOnly) return { path: i.folderPath, name: i.folderName };
  return state?.folders[0];
}

/** A new configuration in the list (saved with OK or Apply), named apart from the others of its folder. */
function newItem(section: Section, config: LaunchConfig, folder: { path: string; name: string }): Item {
  const taken = live().filter((o) => o.folderPath === folder.path && o.section === section).map((o) => String(o.config.name));
  config.name = uniqueName(String(config.name || 'Unnamed'), taken);
  const item: Item = {
    id: `n${++newSeq}`, folderPath: folder.path, folderName: folder.name, section,
    original: '', config, kind: kindOf(config, section), readOnly: false,
    allowMultiple: false, origAllowMultiple: false, running: false, isNew: true, deleted: false,
  };
  items.push(item);
  collapsed.delete(typeOf(item).key);
  const group = groupName(config);
  if (group) collapsed.delete(folderKey({ type: typeOf(item).key, name: group }));
  return item;
}

/**
 * A new configuration, selected with its name ready to type. It goes into the folder at hand when it
 * is of its type, as JetBrains does: the selected folder, or that of the selected configuration.
 */
function addItem(section: Section, config: LaunchConfig, folder = folderForNew()): Item | undefined {
  if (!folder) return undefined;
  const at = selectedFolder ?? (selected() ? { type: typeOf(selected()!).key, name: groupName(selected()!.config) } : undefined);
  if (at?.name && typeOf({ kind: kindOf(config, section), config }).key === at.type) config = withGroup(config, at.name);
  const item = newItem(section, config, folder);
  select(item.id);
  ($('f-name') as HTMLInputElement | null)?.select();
  return item;
}

// ---- what was found in the project (src/shared/detect.ts)

const detectId = (folder: string, key: string) => `${folder}\u0000${key}`;

/** A configuration of the folder already runs the same thing: the found one isn't added twice. */
function alreadyThere(folder: string, c: Candidate): boolean {
  return live().some((i) => i.folderPath === folder && i.kind === c.kind && signature(i.kind, i.config, folder) === c.key);
}

function isChecked(folder: string, c: Candidate): boolean {
  return !alreadyThere(folder, c) && (detectChecked.get(detectId(folder, c.key)) ?? c.checked);
}

function checkedCandidates(): { folder: DetectedFolder; c: Candidate }[] {
  return (detectResult ?? []).flatMap((f) => f.candidates.filter((c) => isChecked(f.path, c)).map((c) => ({ folder: f, c })));
}

function detectPane(): string {
  const head = `<div class="detect-head"><span class="detect-title">${icon('wand')}Found in the Project</span>`
    + `${detectResult ? `<button class="link" id="detectRescan">${icon('refresh')}Scan again</button>` : ''}</div>`;
  if (!detectResult) return `<div class="detect">${head}<div class="detect-empty">${icon('loading', 'spin')} Looking for what can be run…</div></div>`;
  const multiRoot = detectResult.length > 1;
  let rows = '';
  for (const [fi, f] of detectResult.entries()) {
    if (multiRoot && f.candidates.length) rows += `<div class="detect-folder">${esc(f.name)}</div>`;
    for (const [ci, c] of f.candidates.entries()) {
      const def = typeDef(c.kind);
      const done = alreadyThere(f.path, c);
      const needs = def?.extension && !debuggerOf(def.debugType) ? `needs ${def.extension.name}` : '';
      // Indexes, not the key: HTML attributes can't carry the NUL that separates its parts.
      rows += `<label class="detect-row${done ? ' done' : ''}">`
        + `<input type="checkbox" data-detect="${fi}:${ci}" ${isChecked(f.path, c) ? 'checked' : ''} ${done ? 'disabled' : ''}>`
        + `${kindIconHtml(c.kind)}<span class="name">${esc(c.name)}</span><span class="detect-what">${esc(def?.label ?? c.kind)} · ${esc(c.where || '.')}</span>`
        + (done ? '<span class="detect-note">already in launch.json</span>' : needs ? `<span class="detect-note warn">${esc(needs)}</span>` : '')
        + '</label>';
    }
  }
  if (!rows) {
    return `<div class="detect">${head}<div class="detect-empty">Nothing to run was found: no package.json scripts, FastAPI, Flask or Django apps, `
      + 'Cargo binaries or Go programs.<br>Click + to add a configuration.</div></div>';
  }
  const count = checkedCandidates().length;
  const many = count >= 2;
  const foot = '<div class="detect-foot">'
    + `<label class="chk" title="A compound starts them all with one click"><input type="checkbox" id="detectCompound" ${detectCompound && many ? 'checked' : ''} ${many ? '' : 'disabled'}>`
    + '<span>Also add a Compound of them:</span></label>'
    + `<input class="inp detect-compound-name" id="detectCompoundName" value="${esc(detectCompoundName)}" spellcheck="false" ${many && detectCompound ? '' : 'disabled'}>`
    + '<span class="spacer"></span><button class="btn secondary" id="detectCancel">Cancel</button>'
    + `<button class="btn primary" id="detectAdd" ${count ? '' : 'disabled'}>${count ? `Add ${count}` : 'Add'}</button></div>`;
  return `<div class="detect">${head}<div class="detect-hint muted">Check what to add. OK or Apply saves the new configurations to launch.json, as usual.</div>`
    + `<div class="detect-list">${rows}</div>${foot}</div>`;
}

function startDetect(): void {
  paneMode = 'detect';
  detectResult = null;
  detectChecked.clear();
  closeMenu();
  renderTree();
  renderPane();
  post({ type: 'detect' });
}

function addDetected(): void {
  const added = checkedCandidates().map(({ folder, c }) =>
    newItem('configurations', JSON.parse(JSON.stringify(c.config)), { path: folder.path, name: folder.name }));
  if (!added.length) return;
  if (detectCompound) {
    // A compound starts configurations of its own folder: one per folder.
    for (const folder of new Set(added.map((i) => i.folderPath))) {
      const members = added.filter((i) => i.folderPath === folder);
      if (members.length < 2) continue;
      newItem('compounds', { name: detectCompoundName.trim() || 'All', configurations: members.map((i) => String(i.config.name)) },
        { path: folder, name: members[0].folderName });
    }
  }
  select(added[0].id);
  setMessage(`Added ${added.length}: OK or Apply saves ${added.length === 1 ? 'it' : 'them'} to launch.json`);
}

/** Clicks and changes in the found list; true when handled. */
function detectEvent(e: Event): boolean {
  if (paneMode !== 'detect') return false;
  const el = e.target as HTMLInputElement;
  if (e.type === 'click') {
    if (el.closest('#detectAdd')) addDetected();
    else if (el.closest('#detectCancel')) {
      paneMode = 'form';
      renderTree();
      renderPane();
    } else if (el.closest('#detectRescan')) startDetect();
    return true;
  }
  if (el.dataset.detect !== undefined && e.type === 'change') {
    const [fi, ci] = el.dataset.detect.split(':').map(Number);
    const f = detectResult?.[fi];
    const c = f?.candidates[ci];
    if (f && c) detectChecked.set(detectId(f.path, c.key), el.checked);
    renderPane();
  } else if (el.id === 'detectCompound' && e.type === 'change') {
    detectCompound = el.checked;
    renderPane();
  } else if (el.id === 'detectCompoundName') {
    detectCompoundName = el.value;
  }
  return true;
}

function add(action: string): void {
  const folder = folderForNew();
  if (!folder) return;
  if (action === 'compound') addItem('compounds', { name: 'Unnamed', configurations: [] }, folder);
  else if (action.startsWith('type:')) addItem('configurations', { name: 'Unnamed', type: action.slice(5), request: 'launch' }, folder);
  else {
    const def = typeDef(action as Kind);
    if (def) addItem('configurations', def.create('Unnamed', { folder: folder.path, scripts: (f) => scripts.get(f) ?? undefined }), folder);
  }
}

// ---- the "+" popup: the types by language, then the other debuggers and the types that need an extension.
// Typing filters it, like JetBrains' speed search.

interface MenuEntry {
  action: string;
  label: string;
  iconHtml: string;
  hint?: string;
}

let menuFilter = '';
let menuActive = 0;
const menuOpenBlocks = new Set<string>();

function menuModel(): { ready: MenuEntry[][]; compound: MenuEntry; other: MenuEntry[]; missing: MenuEntry[] } {
  const ready: MenuEntry[][] = [];
  const missing: MenuEntry[] = [];
  let lang = '';
  for (const def of MENU) {
    const entry: MenuEntry = { action: def.kind, label: def.label, iconHtml: kindIconHtml(def.kind) };
    if (def.extension && !debuggerOf(def.debugType)) {
      missing.push({ ...entry, hint: `needs ${def.extension.name}` });
      continue;
    }
    if (def.lang !== lang) ready.push([]);
    lang = def.lang;
    ready[ready.length - 1].push(entry);
  }
  const other = (state?.debuggers ?? []).filter(isOtherDebugger)
    .map((d): MenuEntry => ({ action: `type:${d.type}`, label: d.label, iconHtml: kindIconHtml('other', d.type) }));
  return { ready, compound: { action: 'compound', label: 'Compound', iconHtml: kindIconHtml('compound') }, other, missing };
}

const entryHtml = (e: MenuEntry) => `<div class="menu-item" data-add="${esc(e.action)}">${e.iconHtml}<span>${esc(e.label)}</span>`
  + `${e.hint ? `<span class="menu-hint">${esc(e.hint)}</span>` : ''}</div>`;

function blockHtml(key: string, label: string, entries: MenuEntry[]): string {
  if (!entries.length) return '';
  const open = menuOpenBlocks.has(key);
  return `<div class="menu-item menu-toggle" data-toggle="${key}">${icon(open ? 'chevron-down' : 'chevron-right')}<span>${esc(label)}</span></div>`
    + (open ? entries.map(entryHtml).join('') : '');
}

function renderMenu(): void {
  const menu = $('addMenu');
  const m = menuModel();
  let html: string;
  if (menuFilter) {
    const q = menuFilter.toLowerCase();
    const found = [...m.ready.flat(), m.compound, ...m.other, ...m.missing].filter((e) => e.label.toLowerCase().includes(q));
    html = `<div class="menu-title">${icon('search')}<span>${esc(menuFilter)}</span></div>`
      + (found.length ? found.map(entryHtml).join('') : '<div class="menu-empty">Nothing found</div>');
  } else {
    html = '<div class="menu-title">Add New Configuration</div>'
      + m.ready.map((g) => g.map(entryHtml).join('')).join('<div class="menu-sep"></div>')
      + '<div class="menu-sep"></div>' + entryHtml(m.compound)
      + (m.other.length || m.missing.length ? '<div class="menu-sep"></div>' : '')
      + blockHtml('other', `Other debuggers (${m.other.length})`, m.other)
      + blockHtml('missing', `${m.missing.length} more (need an extension)`, m.missing);
  }
  menu.innerHTML = html;
  const rows = [...menu.querySelectorAll<HTMLElement>('.menu-item')];
  menuActive = Math.max(0, Math.min(menuActive, rows.length - 1));
  rows[menuActive]?.classList.add('active');
  rows[menuActive]?.scrollIntoView({ block: 'nearest' });
}

function showAddMenu(): void {
  const menu = $('addMenu');
  menuFilter = '';
  menuActive = 0;
  renderMenu();
  const btn = $('addBtn').getBoundingClientRect();
  menu.style.left = `${btn.left}px`;
  menu.style.top = `${btn.bottom + 4}px`;
  menu.hidden = false;
}

const closeMenu = () => ($('addMenu').hidden = true);

function activateMenuRow(row: HTMLElement): void {
  if (row.dataset.toggle) {
    const key = row.dataset.toggle;
    if (menuOpenBlocks.has(key)) menuOpenBlocks.delete(key);
    else menuOpenBlocks.add(key);
    renderMenu();
  } else if (row.dataset.add) {
    closeMenu();
    add(row.dataset.add);
  }
}

$('addMenu').addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.menu-item');
  if (row) activateMenuRow(row);
});

$('addMenu').addEventListener('mousemove', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.menu-item');
  const rows = [...$('addMenu').querySelectorAll<HTMLElement>('.menu-item')];
  const at = row ? rows.indexOf(row) : -1;
  if (at < 0 || at === menuActive) return;
  rows[menuActive]?.classList.remove('active');
  menuActive = at;
  row!.classList.add('active');
});

/** Keys while the popup is open; true when handled. */
function menuKey(e: KeyboardEvent): boolean {
  const rows = [...$('addMenu').querySelectorAll<HTMLElement>('.menu-item')];
  if (e.key === 'Escape') {
    if (menuFilter) {
      menuFilter = '';
      renderMenu();
    } else {
      closeMenu();
    }
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    menuActive = (menuActive + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(rows.length, 1);
    renderMenu();
  } else if (e.key === 'Enter') {
    if (rows[menuActive]) activateMenuRow(rows[menuActive]);
  } else if (e.key === 'Backspace') {
    menuFilter = menuFilter.slice(0, -1);
    menuActive = 0;
    renderMenu();
  } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
    menuFilter += e.key;
    menuActive = 0;
    renderMenu();
  } else {
    return false;
  }
  return true;
}

document.addEventListener('mousedown', (e) => {
  const target = e.target as HTMLElement;
  const menu = $('addMenu');
  if (!menu.hidden && !menu.contains(target) && !$('addBtn').contains(target)) closeMenu();
  if (!$('comboMenu').hidden && !$('comboMenu').contains(target) && !target.closest('[data-combo]')) closeCombo();
  if (!$('memberMenu').hidden && !$('memberMenu').contains(target) && !target.closest('#mAdd')) closeMemberMenu();
});

/** − : the selected configurations, or the selected folder (its configurations stay, out of it). */
function removeSelected(): void {
  if (selectedFolder) return removeFolder(selectedFolder);
  const doomed = selectedItems().filter((i) => !i.readOnly);
  if (!doomed.length) return;
  const visible = [...tree.querySelectorAll<HTMLElement>('.row.item')].map((r) => r.dataset.id!);
  const gone = new Set(doomed.map((i) => i.id));
  const last = Math.max(...doomed.map((i) => visible.indexOf(i.id)));
  const next = visible.slice(last + 1).find((id) => !gone.has(id)) ?? visible.slice(0, last).reverse().find((id) => !gone.has(id));
  for (const i of doomed) i.deleted = true;
  jsonMode = false;
  jsonError = '';
  select(next);
}

/** ⧉: a copy right after it (in launch.json too), in the same folder. */
function copySelected(): void {
  const i = selected();
  if (!i) return;
  const copy = addItem(i.section, JSON.parse(JSON.stringify(i.config)));
  if (!copy || copy.folderPath !== i.folderPath) return;
  items = items.filter((x) => x !== copy);
  items.splice(items.indexOf(i) + 1, 0, copy);
  renderTree();
  updateButtons();
}

$('addBtn').addEventListener('click', () => ($('addMenu').hidden ? showAddMenu() : closeMenu()));
$('removeBtn').addEventListener('click', removeSelected);
$('copyBtn').addEventListener('click', copySelected);
$('folderBtn').addEventListener('click', createFolder);
$('sortBtn').addEventListener('click', sortConfigurations);
$('findBtn').addEventListener('click', startDetect);

// ---------------------------------------------------------------- saving

/**
 * The sections whose configurations were moved (sorted, dragged, a copy next to its original): their names
 * in the new order. Unmoved, launch.json has them as they were loaded, then the new ones.
 */
function movedSections(): { folderPath: string; section: Section; names: string[] }[] {
  const sections = new Map<string, Item[]>();
  for (const i of items) {
    if (i.deleted || i.readOnly) continue;
    const key = `${i.folderPath}\u0000${i.section}`;
    sections.set(key, [...(sections.get(key) ?? []), i]);
  }
  const seq = (i: Item) => Number(i.id.slice(1));
  const out: { folderPath: string; section: Section; names: string[] }[] = [];
  for (const list of sections.values()) {
    const natural = [...list.filter((i) => !i.isNew).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)), ...list.filter((i) => i.isNew).sort((a, b) => seq(a) - seq(b))];
    if (natural.every((i, k) => i === list[k])) continue;
    out.push({ folderPath: list[0].folderPath, section: list[0].section, names: list.map((i) => String(i.config.name ?? '').trim()) });
  }
  return out;
}

function validate(): string | null {
  if (jsonMode && jsonError) return `Fix the JSON: ${jsonError}`;
  if (selectedFolder && folderError) return folderError;
  const seen = new Map<string, Item>();
  for (const i of live()) {
    const name = String(i.config.name ?? '').trim();
    if (!name) {
      select(i.id);
      return 'A configuration needs a name';
    }
    const key = `${i.folderPath}\u0000${i.section}\u0000${name}`;
    if (seen.has(key)) {
      select(i.id);
      return `There are two configurations named "${name}"`;
    }
    seen.set(key, i);
    if (dirty(i) && state?.brokenFiles.includes(i.folderPath)) return `launch.json of ${i.folderName} has syntax errors`;
  }
  return null;
}

function save(close: boolean, run?: 'run' | 'debug'): void {
  // ⌘Enter in the Name field: its change (a rename the compounds follow) happens first.
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  const error = validate();
  if (error) {
    setMessage(error, true);
    return;
  }
  const changes: SaveChange[] = [];
  const allowMultiple: Record<string, boolean> = {};
  for (const i of items) {
    if (i.readOnly || (i.isNew && i.deleted)) continue;
    if (i.deleted) changes.push({ id: i.id, folderPath: i.folderPath, section: i.section, index: i.index, name: i.origName });
    else if (i.isNew) changes.push({ id: i.id, folderPath: i.folderPath, section: i.section, config: i.config });
    else if (JSON.stringify(i.config) !== i.original) {
      changes.push({ id: i.id, folderPath: i.folderPath, section: i.section, index: i.index, name: i.origName, config: i.config });
    }
    if (!i.deleted && i.allowMultiple !== i.origAllowMultiple) allowMultiple[selectionKey(i)] = i.allowMultiple;
  }
  const sel = selected();
  if (run && !sel) {
    setMessage('Select a configuration to run', true);
    return;
  }
  setMessage('Saving…');
  post({ type: 'save', changes, order: movedSections(), allowMultiple, selectedId: sel ? selectionKey(sel) : undefined, close, run });
}

function setMessage(text: string, error = false): void {
  const el = $('footerMsg');
  el.textContent = text;
  el.classList.toggle('error', error);
}

function updateButtons(): void {
  ($('applyBtn') as HTMLButtonElement).disabled = !anyDirty();
  // The found list on the right: nothing selected to run, copy or remove.
  const form = paneMode !== 'detect';
  const i = form ? selected() : undefined;
  // An error in it (a missing file…) keeps it from running; it can still be saved, as in JetBrains.
  const runnable = !!i && (i.kind === 'compound' || !!debuggerOf(i.config.type)) && !problems.get(i.id)?.error;
  // Attach configurations are debugged only, as in JetBrains.
  ($('runBtn') as HTMLButtonElement).disabled = !runnable || !canRun(i!.config, i!.section);
  ($('debugBtn') as HTMLButtonElement).disabled = !runnable;
  const removable = form && (!!selectedFolder || selectedItems().some((x) => !x.readOnly));
  ($('removeBtn') as HTMLButtonElement).disabled = !removable;
  $('removeBtn').title = selectedFolder ? 'Remove Folder (its configurations stay) (⌫)' : selectedIds.size > 1 ? 'Remove Configurations (⌫)' : 'Remove Configuration (⌫)';
  ($('copyBtn') as HTMLButtonElement).disabled = !i;
  const folderBtn = $('folderBtn') as HTMLButtonElement;
  folderBtn.disabled = !form || !newFolderType();
  folderBtn.title = form && !selectedFolder && selectedIds.size ? 'Move Into New Folder' : 'Create New Folder';
  const target = form ? sortTarget() : undefined;
  ($('sortBtn') as HTMLButtonElement).disabled = !target || membersOf(target).filter((x) => !x.readOnly).length < 2;
}

$('okBtn').addEventListener('click', () => save(true));
$('applyBtn').addEventListener('click', () => save(false));
$('runBtn').addEventListener('click', () => save(true, 'run'));
$('debugBtn').addEventListener('click', () => save(true, 'debug'));
$('cancelBtn').addEventListener('click', () => post({ type: 'cancel' }));

document.addEventListener('keydown', (e) => {
  if ((!$('comboMenu').hidden && comboKey(e)) || (!$('addMenu').hidden && menuKey(e))) {
    e.preventDefault();
    return;
  }
  if (!$('memberMenu').hidden && e.key === 'Escape') {
    closeMemberMenu();
    e.preventDefault();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape') {
    post({ type: 'cancel' });
    e.preventDefault();
  } else if (mod && e.key === 'Enter') {
    e.preventDefault();
    save(true);
  } else if (mod && e.key.toLowerCase() === 'd' && document.activeElement === tree) {
    // (No ⌘N for "+": VS Code receives keys pressed in webviews too and would open an untitled file.)
    e.preventDefault();
    copySelected();
  }
});

// Splitter between the tree and the form.
const vsplit = $('vsplit');
vsplit.addEventListener('pointerdown', (e) => {
  vsplit.setPointerCapture(e.pointerId);
  const side = $('side');
  const start = e.clientX;
  const width = side.getBoundingClientRect().width;
  const move = (ev: PointerEvent) => {
    side.style.width = `${Math.max(180, Math.min(innerWidth - 360, width + ev.clientX - start))}px`;
  };
  const up = () => {
    vsplit.removeEventListener('pointermove', move);
    vsplit.removeEventListener('pointerup', up);
  };
  vsplit.addEventListener('pointermove', move);
  vsplit.addEventListener('pointerup', up);
});

// The extension remembers the size the user resizes the modal window to.
const openedAt = Date.now();
let sizeTimer: number | undefined;
window.addEventListener('resize', () => {
  if (Date.now() - openedAt < 1500) return;
  clearTimeout(sizeTimer);
  sizeTimer = window.setTimeout(() => {
    const nearlyScreen = innerWidth >= screen.availWidth - 80 && innerHeight >= screen.availHeight - 160;
    if (!nearlyScreen) post({ type: 'dialogSize', width: innerWidth, height: innerHeight });
  }, 500);
});

// ---------------------------------------------------------------- messages

function onState(s: DialogState): void {
  const configsJson = JSON.stringify(s.configs.map((c) => [c.folderPath, c.section, c.index, c.config, c.allowMultiple, c.running]));
  const reload = configsJson !== lastConfigs || !anyDirty();
  state = s;
  for (const [file, list] of Object.entries(s.scripts)) scripts.set(file, list);
  if (reload) {
    lastConfigs = configsJson;
    const keepSelection = selected() && !selected()!.isNew ? selectionKey(selected()!) : undefined;
    const keepFolder = selectedFolder;
    items = s.configs.map((c) => ({
      id: c.id, folderPath: c.folderPath, folderName: c.folderName, section: c.section, index: c.index,
      origName: String(c.config.name ?? ''), original: JSON.stringify(c.config), config: c.config, kind: c.kind,
      readOnly: c.readOnly, allowMultiple: c.allowMultiple, origAllowMultiple: c.allowMultiple, running: c.running,
      isNew: false, deleted: false,
    }));
    formCache.clear();
    memberRows.clear();
    // A folder selected when Apply was pressed stays selected (empty ones stay listed until the dialog closes).
    if (keepFolder && !s.selectedId && foldersOf(keepFolder.type).includes(keepFolder.name) && buildTree().some((t) => t.key === keepFolder.type)) {
      selectedFolder = keepFolder;
      selectedId = undefined;
      folderMembers = membersOf(keepFolder).map((i) => i.id);
    } else {
      selectedFolder = undefined;
      selectedId = s.selectedId ?? items.find((i) => keepSelection && selectionKey(i) === keepSelection)?.id ?? items[0]?.id;
    }
    selectedIds = new Set(selectedId ? [selectedId] : []);
    anchorId = selectedId;
    folderError = '';
    jsonMode = false;
    jsonError = '';
    setMessage('');
    renderTree();
    renderPane();
  } else {
    // Only interpreters, tasks or debuggers arrived: refresh the form without losing edits.
    const focusedId = document.activeElement?.id;
    renderPane();
    if (focusedId) $(focusedId)?.focus();
  }
  if (!$('addMenu').hidden) renderMenu();
  // Opened by Find Configurations in Project…, or nothing configured yet: look for what can be run.
  if (s.detect || (firstState && !s.configs.length && s.folders.length)) startDetect();
  firstState = false;
}

window.addEventListener('message', (e: MessageEvent<ToDialog>) => {
  const m = e.data;
  switch (m.type) {
    case 'state':
      onState(m);
      break;
    case 'detectedApp': {
      const had = detected.get(m.file);
      detected.set(m.file, m.app);
      const i = selected();
      if (i?.kind === 'fastapi' && paneMode === 'form' && !jsonMode && had !== m.app) {
        // New placeholder text; an untouched form also re-reads "detect automatically".
        const focusedId = document.activeElement?.id;
        if (!touched.has(i.id)) renderPane();
        else {
          const input = $('f-appName') as HTMLInputElement | null;
          if (input) input.placeholder = m.app ? `<detect automatically: ${m.app}>` : '<detect automatically>';
          syncFromForm();
          markDirty();
        }
        if (focusedId) $(focusedId)?.focus();
      }
      break;
    }
    case 'scripts': {
      scripts.set(m.file, m.scripts);
      const i = selected();
      if (i?.kind === 'npm' && !jsonMode) updateScripts(i);
      break;
    }
    case 'browsed':
      browseTargets.get(m.requestId)?.(m.path, m.interpreter);
      browseTargets.delete(m.requestId);
      break;
    case 'detected':
      detectResult = m.folders;
      if (paneMode === 'detect') renderPane();
      break;
    case 'validated':
      problems.set(m.id, { error: m.error, warning: m.warning });
      if (m.id === selected()?.id) showProblem();
      break;
    case 'error':
      setMessage(m.message, true);
      break;
  }
});

pane.innerHTML = '<div class="pane-empty">Loading…</div>';
post({ type: 'ready' });
