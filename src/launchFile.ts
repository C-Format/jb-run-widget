// Reading and editing .vscode/launch.json text without losing comments or formatting.
// Pure code (no `vscode`): tested in Node.
import { applyEdits, findNodeAtLocation, type FormattingOptions, modify, type Node, parse, type ParseError, parseTree } from 'jsonc-parser';
import type { LaunchConfig } from './shared/forms';

export type Section = 'configurations' | 'compounds';

export interface LaunchFile {
  configurations: LaunchConfig[];
  compounds: LaunchConfig[];
  /** The text has syntax errors (what could be parsed is still returned). */
  broken: boolean;
}

export const EMPTY_LAUNCH = '{\n    "version": "0.2.0",\n    "configurations": []\n}\n';

export function readLaunch(text: string): LaunchFile {
  const errors: ParseError[] = [];
  const json = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') as LaunchConfig[] : []);
  return {
    configurations: list(json?.configurations),
    compounds: list(json?.compounds),
    broken: errors.length > 0,
  };
}

/** Indentation and line ending of an existing file, so edits look like the rest of it. */
export function detectFormatting(text: string): FormattingOptions {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indented = /^([ \t]+)\S/m.exec(text);
  if (indented?.[1].startsWith('\t')) return { insertSpaces: false, tabSize: 4, eol };
  const size = indented ? Math.min(indented[1].length, 8) : 4;
  return { insertSpaces: true, tabSize: size || 4, eol };
}

export interface Change {
  section: Section;
  /** Present for changes to existing entries: where the entry was and what it was called. */
  index?: number;
  name?: string;
  /** New content; undefined deletes the entry. */
  config?: LaunchConfig;
}

/** The order of the entries of a section after the changes, by their names (Sort Configurations, dragging in the dialog). */
export type Order = Partial<Record<Section, string[]>>;

/**
 * Applies changes to launch.json text. Existing entries are found by index, checked against their
 * name (the file may have changed since it was read) and edited property by property, so comments
 * inside them survive. Then the entries are put in `order`. Returns the new text.
 */
export function applyChanges(text: string, changes: Change[], order: Order = {}): string {
  let out = text.trim() ? text : EMPTY_LAUNCH;
  const formattingOptions = detectFormatting(out);
  const edit = (path: (string | number)[], value: unknown, isArrayInsertion = false) => {
    out = applyEdits(out, modify(out, path, value, { formattingOptions, isArrayInsertion }));
  };

  // Deletions last and from the end, so indexes of the other changes stay valid.
  const updates = changes.filter((c) => c.config && c.index !== undefined);
  const inserts = changes.filter((c) => c.config && c.index === undefined);
  const deletions = changes.filter((c) => !c.config && c.index !== undefined);

  for (const ch of updates) {
    const index = locate(out, ch);
    if (index < 0) {
      inserts.push({ section: ch.section, config: ch.config });
      continue;
    }
    const before = readLaunch(out)[ch.section][index] ?? {};
    const after = ch.config!;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!deepEqual(before[key], after[key])) edit([ch.section, index, key], after[key]);
    }
  }
  for (const ch of inserts) {
    const length = readLaunch(out)[ch.section].length;
    if (!Array.isArray(parse(out)?.[ch.section])) edit([ch.section], []);
    edit([ch.section, length], ch.config, true);
  }
  const doomed = deletions.map((ch) => ({ section: ch.section, index: locate(out, ch) })).filter((d) => d.index >= 0);
  doomed.sort((a, b) => b.index - a.index);
  for (const d of doomed) edit([d.section, d.index], undefined);
  for (const section of ['configurations', 'compounds'] as const) {
    const names = order[section];
    if (names) out = reorder(out, section, names);
  }
  return out;
}

/**
 * Puts the entries of a section in the order of `names`, each moved as written: with what is inside it
 * and the comments above it. The entries `names` doesn't name stay where they are; the named ones take
 * each other's places.
 */
export function reorder(text: string, section: Section, names: string[]): string {
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  const array = root && findNodeAtLocation(root, [section]);
  const elements = array?.type === 'array' ? array.children ?? [] : [];
  if (!array || elements.length < 2) return text;
  const rank = new Map(names.map((n, i) => [n, i] as const));
  const nameOf = (n: Node) => {
    const v = n.type === 'object' ? findNodeAtLocation(n, ['name'])?.value : undefined;
    return typeof v === 'string' ? v : undefined;
  };
  // The places of the named entries (the first of each name), and what goes there.
  const seen = new Set<string>();
  const places: number[] = [];
  elements.forEach((el, i) => {
    const name = nameOf(el);
    if (name !== undefined && rank.has(name) && !seen.has(name)) {
      seen.add(name);
      places.push(i);
    }
  });
  const moved = [...places].sort((a, b) => rank.get(nameOf(elements[a])!)! - rank.get(nameOf(elements[b])!)!);
  if (moved.every((el, k) => el === places[k])) return text;
  // An entry's block starts on the line after the comma before it (a comment on the comma's line
  // belongs to the entry above), so the comments and blank lines above an entry move with it.
  const starts = elements.map((el, i) => {
    const sep = i === 0 ? array.offset + 1 : afterComma(text, elements[i - 1].offset + elements[i - 1].length);
    return lineAfter(text, sep, el.offset);
  });
  const ends = elements.map((el) => el.offset + el.length);
  const source = elements.map((_, i) => i);
  places.forEach((place, k) => {
    source[place] = moved[k];
  });
  let out = text.slice(0, starts[0]);
  elements.forEach((_, i) => {
    out += text.slice(starts[source[i]], ends[source[i]]);
    out += text.slice(ends[i], i + 1 < elements.length ? starts[i + 1] : undefined);
  });
  return out;
}

/** Where the trivia after an entry ends: past the comma that follows it. */
function afterComma(text: string, pos: number): number {
  for (let p = pos; p < text.length;) {
    if (text.startsWith('//', p)) {
      const nl = text.indexOf('\n', p);
      p = nl < 0 ? text.length : nl + 1;
    } else if (text.startsWith('/*', p)) {
      const end = text.indexOf('*/', p + 2);
      p = end < 0 ? text.length : end + 2;
    } else if (text[p] === ',') {
      return p + 1;
    } else if (/\s/.test(text[p])) {
      p++;
    } else {
      return pos;
    }
  }
  return pos;
}

/** The start of the line after `from` (outside comments), if it comes before `limit`; else `from`. */
function lineAfter(text: string, from: number, limit: number): number {
  for (let p = from; p < limit;) {
    if (text.startsWith('//', p)) {
      const nl = text.indexOf('\n', p);
      return nl < 0 || nl >= limit ? from : nl + 1;
    }
    if (text.startsWith('/*', p)) {
      const end = text.indexOf('*/', p + 2);
      if (end < 0) return from;
      p = end + 2;
    } else if (text[p] === '\n') {
      return p + 1;
    } else {
      p++;
    }
  }
  return from;
}

/** Index of the entry a change refers to: its old index if the name still matches, else by name. */
function locate(text: string, ch: Change): number {
  const list = readLaunch(text)[ch.section];
  if (ch.index !== undefined && list[ch.index] && (ch.name === undefined || list[ch.index].name === ch.name)) return ch.index;
  return ch.name === undefined ? -1 : list.findIndex((c) => c.name === ch.name);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** The smallest single replacement turning `a` into `b` (for one WorkspaceEdit with a sane undo step). */
export function minimalEdit(a: string, b: string): { start: number; end: number; text: string } | null {
  if (a === b) return null;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return { start, end: endA, text: b.slice(start, endB) };
}
