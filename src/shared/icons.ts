// The icon of a configuration type. The dialog, the Run windows and the list of the widget show the brand
// icons of resources/types in their colors; the status bar has one color for its text, so there it is a
// monochrome icon of media/types.ttf (built from resources/glyphs, contributed in package.json), or a
// codicon. Pure code: no `vscode`, no DOM.
import type { Kind } from './types';

/** resources/types/<name>.svg */
export const TYPE_ICONS = [
  'python', 'fastapi', 'django', 'flask', 'pytest', 'pyremote', 'node', 'npm', 'browser', 'nodeattach',
  'cargo', 'gobuild', 'gotest', 'java', 'jvmremote',
] as const;
export type TypeIcon = (typeof TYPE_ICONS)[number];

/** The monochrome icon in the status bar: `jbrw-*` are ours (package.json, contributes.icons), the rest codicons. */
const STATUS: Record<TypeIcon, string> = {
  python: 'jbrw-python', pyremote: 'jbrw-python', fastapi: 'jbrw-fastapi', django: 'jbrw-django', flask: 'jbrw-flask',
  pytest: 'jbrw-pytest', node: 'jbrw-node', nodeattach: 'jbrw-node', npm: 'jbrw-npm', browser: 'jbrw-js',
  cargo: 'jbrw-cargo', gobuild: 'jbrw-go', gotest: 'jbrw-go', java: 'coffee', jvmremote: 'coffee',
};

/** A brand icon, or the codicon of a type without one. `type` and `attach`: of a configuration of another debugger. */
export function typeIcon(kind: Kind, type = '', attach = false): { svg: TypeIcon } | { codicon: string } {
  if ((TYPE_ICONS as readonly string[]).includes(kind)) return { svg: kind as TypeIcon };
  if (kind === 'compound') return { codicon: 'layers' };
  if (/^(pwa-)?node$|^node-terminal$/.test(type)) return { svg: 'node' };
  if (/chrome|edge/.test(type)) return { codicon: 'globe' };
  return { codicon: attach ? 'plug' : 'debug-alt' };
}

/** The icon id for `$(…)` in the status bar. */
export function statusIcon(kind: Kind, type = '', attach = false): string {
  const icon = typeIcon(kind, type, attach);
  return 'svg' in icon ? STATUS[icon.svg] : icon.codicon;
}
