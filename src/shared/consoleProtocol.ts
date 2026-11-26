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
  /** Kept: the next start of the configuration doesn't take it over, Close Others and Close All leave it. */
  pinned: boolean;
  /** Its configuration: in launch.json (Modify Run Configuration…), temporary (Save Configuration), or neither. */
  config: 'saved' | 'temporary' | 'none';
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
  /** The other tabs of the window but the pinned ones (`id` undefined: all of them but the pinned ones). */
  | { type: 'closeOthers'; id?: string }
  | { type: 'pin'; id: string; pinned: boolean }
  /** Modify Run Configuration… */
  | { type: 'edit'; id: string }
  /** Save Configuration (a temporary one). */
  | { type: 'save'; id: string }
  | { type: 'rerun'; id: string }
  | { type: 'stop'; id: string }
  | { type: 'step'; id: string; action: StepAction }
  | { type: 'clear'; id: string }
  | { type: 'open'; id: string; path: string; line?: number; col?: number }
  | { type: 'openUrl'; url: string }
  | { type: 'variables' }
  | { type: 'viewBreakpoints' }
  | { type: 'muteBreakpoints' };
