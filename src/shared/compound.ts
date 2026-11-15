// The members of a compound in their order, and what has to happen to a member before the ones after it
// start: VS Code starts the members of a compound all at once, the widget can start them in turn.
//
//   { "name": "Platform", "configurations": ["Core", "Migrate", "Backend", "Web"],
//     "waitFor": { "Core": { "port": 7000 }, "Migrate": { "exit": true }, "Backend": { "output": "Application startup complete" } } }
//
// Core starts first; Migrate when Core accepts connections on port 7000; Backend when Migrate has
// finished with exit code 0; Web when Backend has printed the text. `waitFor` is the widget's own
// property: VS Code's launch.json schema allows it in a compound, and VS Code itself ignores it.
// No vscode, no DOM.
import type { LaunchConfig } from './forms';

/** What has to happen to a member before the members after it start. */
export type Wait = { port: number } | { output: string } | { exit: true };

export interface Member {
  name: string;
  /** The workspace folder (by name) of a member from another folder's launch.json. */
  folder?: string;
  wait?: Wait;
}

export const WAIT_KEY = 'waitFor';

export function memberName(m: unknown): string | undefined {
  const name = typeof m === 'string' ? m : (m as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name : undefined;
}

export function compoundMembers(c: LaunchConfig): Member[] {
  const list = Array.isArray(c.configurations) ? c.configurations : [];
  const waits = c[WAIT_KEY] && typeof c[WAIT_KEY] === 'object' && !Array.isArray(c[WAIT_KEY]) ? (c[WAIT_KEY] as Record<string, unknown>) : {};
  return list.flatMap((m): Member[] => {
    const name = memberName(m);
    if (!name) return [];
    const folder = m && typeof m === 'object' && typeof (m as { folder?: unknown }).folder === 'string' ? (m as { folder: string }).folder : undefined;
    const wait = readWait(Object.prototype.hasOwnProperty.call(waits, name) ? waits[name] : undefined);
    return [{ name, ...(folder ? { folder } : {}), ...(wait ? { wait } : {}) }];
  });
}

export function readWait(v: unknown): Wait | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const port = portNumber(o.port);
  if (port) return { port };
  if (typeof o.output === 'string' && o.output) return { output: o.output };
  if (o.exit === true) return { exit: true };
  return undefined;
}

/** 7000, "7000", ":7000", "localhost:7000" → 7000; anything else → undefined. */
export function portNumber(v: unknown): number | undefined {
  const text = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim().replace(/^.*:/, '') : '';
  if (!/^\d{1,5}$/.test(text)) return undefined;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : undefined;
}

/**
 * The compound with these members in this order. Each member is written as before: its name, or
 * `{ name, folder }` for another folder's. Waits go to `waitFor`, except the last member's: nothing
 * starts after it.
 */
export function writeCompound(base: LaunchConfig, members: Member[]): LaunchConfig {
  const c: LaunchConfig = { ...base, configurations: members.map((m) => (m.folder ? { name: m.name, folder: m.folder } : m.name)) };
  const waits = members.slice(0, -1).filter((m) => m.wait).map((m) => [m.name, m.wait] as const);
  if (waits.length) c[WAIT_KEY] = Object.fromEntries(waits);
  else delete c[WAIT_KEY];
  return c;
}

/** Whether the members start in turn (some member before the last waits), not all at once. */
export function inTurn(members: Member[]): boolean {
  return members.slice(0, -1).some((m) => m.wait);
}

/** The members in groups started at once: a group ends with the member the following ones wait for. */
export function waves(members: Member[]): Member[][] {
  const out: Member[][] = [[]];
  members.forEach((m, n) => {
    out[out.length - 1].push(m);
    if (m.wait && n < members.length - 1) out.push([]);
  });
  return out.filter((w) => w.length);
}

/** "waiting for port 7000 (Core)": for the progress in the status bar. */
export function waitingFor(m: Member): string {
  const w = m.wait;
  if (!w) return `starting ${m.name}`;
  if ('port' in w) return `waiting for port ${w.port} (${m.name})`;
  if ('output' in w) return `waiting for “${w.output}” in ${m.name}`;
  return `waiting for ${m.name} to finish`;
}

/** Why the rest of a compound didn't start: the member it waited for ended first (or failed). */
export function endedBeforeReady(m: Member, exitCode?: number): string {
  const w = m.wait;
  const code = exitCode === undefined ? '' : ` with exit code ${exitCode}`;
  if (w && 'port' in w) return `'${m.name}' ended${code} before port ${w.port} opened`;
  if (w && 'output' in w) return `'${m.name}' ended${code} before printing “${w.output}”`;
  return `'${m.name}' finished${code}`;
}

/** Whether output so far has the text to wait for (the program's colors aside). */
export function outputHas(text: string, wanted: string): boolean {
  return stripAnsi(text).includes(wanted);
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');
}
