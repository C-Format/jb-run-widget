// Icons of configuration types (inline SVG, so they keep their brand colors), 16×16.
import type { Kind } from '../src/shared/types';

const svg = (body: string) => `<svg viewBox="0 0 16 16" width="16" height="16">${body}</svg>`;
const TEXT = 'font-family="Helvetica, Arial, sans-serif" font-weight="700" text-anchor="middle"';
/** A blue dot in the corner: attaches to a process that is already running. */
const ATTACH = '<circle cx="12.6" cy="12.6" r="3.1" fill="#3592C4"/><circle cx="12.6" cy="12.6" r="1.1" fill="#fff"/>';

const PYTHON_BODY = '<path d="M7.9 1C5 1 5.2 2.3 5.2 2.3v1.4h2.9v.4H4S2 3.9 2 6.9s1.8 2.9 1.8 2.9h1V8.4s0-1.8 1.8-1.8h2.9s1.7 0 1.7-1.6V2.7S11.4 1 7.9 1zM6.3 1.9a.55.55 0 1 1 0 1.1.55.55 0 0 1 0-1.1z" fill="#4584B6"/><path d="M8.1 15c2.9 0 2.7-1.3 2.7-1.3v-1.4H7.9v-.4H12s2 .2 2-2.8-1.8-2.9-1.8-2.9h-1v1.4s0 1.8-1.8 1.8H6.5s-1.7 0-1.7 1.6v2.6S4.6 15 8.1 15zm1.6-.9a.55.55 0 1 1 0-1.1.55.55 0 0 1 0 1.1z" fill="#FFDE57"/>';
const NODE_BODY = '<path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" fill="#5FA04E"/><path d="M8 4.4v7.2M5.2 6.2 8 4.4l2.8 1.8" stroke="#fff" stroke-width="1.2" fill="none"/>';
const JAVA_BODY = '<path d="M2.8 6.6h8.4v3.7a3.7 3.7 0 0 1-3.7 3.7H6.5a3.7 3.7 0 0 1-3.7-3.7z" fill="#E76F00"/>'
  + '<path d="M11.2 7.8h.9a1.7 1.7 0 0 1 0 3.4h-1" stroke="#E76F00" stroke-width="1.3" fill="none"/>'
  + '<path d="M5.6 1.4c-.9 1 .9 1.7 0 3M8.4 1.4c-.9 1 .9 1.7 0 3" stroke="#5382A1" stroke-width="1.2" fill="none" stroke-linecap="round"/>';
const GO_BODY = `<text x="7.6" y="11.4" ${TEXT} font-size="8.2" font-style="italic" fill="#00ADD8">GO</text>`;

const ICONS: Partial<Record<Kind, string>> = {
  python: svg(PYTHON_BODY),
  fastapi: svg('<circle cx="8" cy="8" r="7.5" fill="#05998B"/><path d="M9.1 2.6 4.5 9.2h3.1l-1 4.2 4.9-6.7H8.3z" fill="#fff"/>'),
  django: svg(`<rect x="1" y="1" width="14" height="14" rx="3" fill="#0C4B33"/><text x="8" y="11.2" ${TEXT} font-size="8.4" fill="#fff">dj</text>`),
  flask: svg('<path d="M5.6 1.3h4.8v1.4H9.6v3.5l3.8 6.4c.6 1-.1 2.1-1.2 2.1H3.8c-1.1 0-1.8-1.1-1.2-2.1l3.8-6.4V2.7h-.8z" fill="#AFB1B3"/>'
    + '<path d="M4.4 10.4h7.2l1.4 2.4c.3.5-.1 1-.6 1H3.6c-.5 0-.9-.5-.6-1z" fill="#6E7378"/>'),
  pytest: svg('<rect x="1.6" y="1.4" width="12.8" height="2.2" rx=".5" fill="#8C8C8C"/>'
    + '<rect x="1.6" y="4.6" width="2.6" height="10" rx=".5" fill="#009FE3"/><rect x="4.97" y="4.6" width="2.6" height="8.2" rx=".5" fill="#C7D302"/>'
    + '<rect x="8.34" y="4.6" width="2.6" height="6.6" rx=".5" fill="#F07E16"/><rect x="11.71" y="4.6" width="2.6" height="5" rx=".5" fill="#DF2815"/>'),
  pyremote: svg(PYTHON_BODY + ATTACH),
  node: svg(NODE_BODY),
  npm: svg('<rect x="1.5" y="1.5" width="13" height="13" rx="1.5" fill="#CB3837"/><path d="M4 12V4h8v8h-2V6H8v6z" fill="#fff"/>'),
  browser: svg(`<rect x="1.5" y="1.5" width="13" height="13" rx="1.5" fill="#F7DF1E"/><text x="9.4" y="12.8" ${TEXT} font-size="6.8" fill="#222">JS</text>`),
  nodeattach: svg(NODE_BODY + ATTACH),
  cargo: svg('<path d="M8 1.4 14.2 4.6v6.8L8 14.6l-6.2-3.2V4.6z" fill="#B7410E"/>'
    + '<path d="M1.9 4.6 8 7.8l6.1-3.2M8 7.8v6.7" stroke="#F3C5A6" stroke-width="1.1" fill="none"/>'),
  gobuild: svg(GO_BODY),
  gotest: svg(`${GO_BODY}<path d="M10.2 13.1l1.6 1.6 3.1-3.3" stroke="#5FB865" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`),
  java: svg(JAVA_BODY),
  jvmremote: svg(JAVA_BODY + ATTACH),
};

export function kindIconHtml(kind: Kind, type?: string): string {
  const icon = ICONS[kind];
  if (icon) return `<span class="ticon">${icon}</span>`;
  if (kind === 'compound') return '<span class="ticon codicon codicon-layers"></span>';
  if (type && /^(pwa-)?node$|^node-terminal$/.test(type)) return `<span class="ticon">${svg(NODE_BODY)}</span>`;
  if (type && /chrome|edge/.test(type)) return '<span class="ticon codicon codicon-globe"></span>';
  return '<span class="ticon codicon codicon-debug-alt"></span>';
}
