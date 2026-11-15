// Messages between the extension and the Run and Debug windows (webview views in the panel).
import type { Kind } from './types';

export type ConsoleMode = 'run' | 'debug';

/** Program output, its errors, and the debugger's own messages. */
export type Category = 'out' | 'err' | 'info';

export interface Chunk {
  text: string;
  cat: Category;
}

export interface TabInfo {
  id: string;
  /** "Run", or "Run (1)" for another instance of it. */
  title: string;
  kind: Kind;
  type: string;
  running: boolean;
  /** Debug window: stopped at a breakpoint or paused. */
  paused: boolean;
}

export type StepAction = 'continue' | 'pause' | 'next' | 'stepIn' | 'stepOut';

export type ToConsole =
  | { type: 'init'; mode: ConsoleMode; tabs: TabInfo[]; active?: string; content: Record<string, Chunk[]>; muted: boolean }
  | { type: 'tabs'; tabs: TabInfo[]; active?: string }
  | { type: 'append'; id: string; chunks: Chunk[] }
  | { type: 'clear'; id: string }
  /** Breakpoints muted (VS Code's Toggle Activate Breakpoints). */
  | { type: 'muted'; muted: boolean };

export type FromConsole =
  | { type: 'ready' }
  | { type: 'select'; id: string }
  | { type: 'close'; id: string }
  | { type: 'rerun'; id: string }
  | { type: 'stop'; id: string }
  | { type: 'step'; id: string; action: StepAction }
  | { type: 'clear'; id: string }
  | { type: 'open'; id: string; path: string; line?: number; col?: number }
  | { type: 'openUrl'; url: string }
  | { type: 'variables' }
  | { type: 'viewBreakpoints' }
  | { type: 'muteBreakpoints' };
