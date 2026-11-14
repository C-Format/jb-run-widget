// Reading and editing .vscode/launch.json text without losing comments or formatting.
// Pure code (no `vscode`): tested in Node.
import { applyEdits, type FormattingOptions, modify, parse, type ParseError } from 'jsonc-parser';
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

/**
 * Applies changes to launch.json text. Existing entries are found by index, checked against their
 * name (the file may have changed since it was read) and edited property by property, so comments
 * inside them survive. Returns the new text.
 */
export function applyChanges(text: string, changes: Change[]): string {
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
  return out;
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
