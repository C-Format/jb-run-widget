// Messages between the extension and the Run/Debug Configurations dialog webview.
import type { Candidate } from './detect';
import type { LaunchConfig } from './forms';
import type { Kind } from './types';

export type Section = 'configurations' | 'compounds';

export interface DialogConfig {
  /** Stable id within one dialog session. */
  id: string;
  folderPath: string;
  folderName: string;
  section: Section;
  /** Position in launch.json (undefined for new entries). */
  index?: number;
  config: LaunchConfig;
  kind: Kind;
  /** Defined in a .code-workspace file: shown, not editable here. */
  readOnly: boolean;
  allowMultiple: boolean;
  running: boolean;
}

/** A JSON-schema-ish description of launch properties, as debuggers contribute it. */
export interface PropSchema {
  type?: string | string[];
  enum?: unknown[];
  enumDescriptions?: string[];
  description?: string;
  markdownDescription?: string;
  default?: unknown;
  items?: PropSchema;
  additionalProperties?: PropSchema | boolean;
  deprecationMessage?: string;
}

export interface DebuggerInfo {
  type: string;
  label: string;
  launch?: { properties: Record<string, PropSchema>; required?: string[] };
  attach?: { properties: Record<string, PropSchema>; required?: string[] };
}

export interface Interpreter {
  /** Absolute path of the python executable. */
  path: string;
  /** "Python 3.11 virtualenv at ~/Projects/x/venv". */
  label: string;
  version?: string;
}

export interface DialogState {
  type: 'state';
  folders: { path: string; name: string }[];
  configs: DialogConfig[];
  selectedId?: string;
  debuggers: DebuggerInfo[];
  interpreters: Record<string, Interpreter[]>;
  tasks: Record<string, string[]>;
  /** Script names of the package.json at the root of each folder, by the path of the package.json. */
  scripts: Record<string, string[]>;
  /** Folder paths whose launch.json can't be parsed. */
  brokenFiles: string[];
  /** Opened to find configurations in the project (Find Configurations in Project…). */
  detect?: boolean;
}

/** What a scan of the workspace found (src/shared/detect.ts). */
export interface DetectedFolder {
  path: string;
  name: string;
  candidates: Candidate[];
}

export interface SaveChange {
  id: string;
  folderPath: string;
  section: Section;
  index?: number;
  /** Name in launch.json before the change (to find the entry again). */
  name?: string;
  /** Undefined: delete. */
  config?: LaunchConfig;
}

export type ToDialog =
  | DialogState
  | { type: 'detectedApp'; file: string; app: string | null }
  /** null: no such package.json. */
  | { type: 'scripts'; file: string; scripts: string[] | null }
  /** `interpreter`: the Python interpreter that was picked (a file, or found in the picked folder). */
  | { type: 'browsed'; requestId: number; path: string; interpreter?: Interpreter }
  | { type: 'detected'; folders: DetectedFolder[] }
  /** What is wrong with a configuration (src/shared/validate.ts). */
  | { type: 'validated'; id: string; error?: string; warning?: string }
  | { type: 'error'; message: string };

export type FromDialog =
  | { type: 'ready' }
  | { type: 'cancel' }
  | { type: 'dialogSize'; width: number; height: number }
  | {
    type: 'save';
    changes: SaveChange[];
    /** Sections whose entries were moved (Sort Configurations, dragging): their names in the new order. */
    order: { folderPath: string; section: Section; names: string[] }[];
    allowMultiple: Record<string, boolean>;
    selectedId?: string;
    /** Close the dialog after saving (OK, Run, Debug). */
    close: boolean;
    /** Then run the selected configuration. */
    run?: 'run' | 'debug';
  }
  | { type: 'detectApp'; file: string }
  | { type: 'readScripts'; file: string }
  /** `kind` 'any': a file or a folder; 'interpreter': a Python executable or a virtual environment folder. */
  | { type: 'browse'; requestId: number; kind: 'file' | 'folder' | 'any' | 'interpreter'; current: string; folderPath: string }
  | { type: 'detect' }
  | { type: 'validate'; id: string; folderPath: string; kind: Kind; config: LaunchConfig }
  | { type: 'installExtension'; id: string }
  | { type: 'openLaunchJson'; folderPath: string };
