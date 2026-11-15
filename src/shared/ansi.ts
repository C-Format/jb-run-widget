// Console output the way the Run and Debug windows show it: ANSI colors (SGR) as styled segments, and
// the links in a line: files with a line number (Python tracebacks, `path:line:col`) and URLs.
// Pure code: used by the console webview, tested in Node.

export interface Style {
  /** CSS colors: the terminal colors of the theme, or rgb() for 256 and true colors. */
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface Segment {
  text: string;
  style: Style;
}

const NAMES = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];
const ansiColor = (n: number) => `var(--vscode-terminal-ansi${n >= 8 ? 'Bright' : ''}${NAMES[n % 8]})`;

function color256(n: number): string {
  if (n < 16) return ansiColor(n);
  if (n < 232) {
    const level = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    const i = n - 16;
    return `rgb(${level(Math.floor(i / 36))}, ${level(Math.floor(i / 6) % 6)}, ${level(i % 6)})`;
  }
  const gray = 8 + (n - 232) * 10;
  return `rgb(${gray}, ${gray}, ${gray})`;
}

/**
 * Turns output into styled segments. The style carries over from chunk to chunk, and an escape
 * sequence cut in two by the end of a chunk is completed by the next one. Other escape sequences
 * (cursor movement, titles) are dropped.
 */
export class AnsiParser {
  private style: Style = {};
  private rest = '';

  feed(chunk: string): Segment[] {
    const text = this.rest + chunk;
    this.rest = '';
    const out: Segment[] = [];
    let plain = '';
    const flush = () => {
      if (plain) out.push({ text: plain, style: { ...this.style } });
      plain = '';
    };
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '\x1b') {
        plain += text[i];
        continue;
      }
      const next = text[i + 1];
      if (next === undefined) {
        this.rest = text.slice(i);
        break;
      }
      if (next === '[') {
        let j = i + 2;
        while (j < text.length && (text.charCodeAt(j) < 0x40 || text.charCodeAt(j) > 0x7e)) j++;
        if (j >= text.length) {
          this.rest = text.slice(i);
          break;
        }
        if (text[j] === 'm') {
          flush();
          this.sgr(text.slice(i + 2, j));
        }
        i = j;
      } else if (next === ']') {
        // Operating system command (title, hyperlink…): up to BEL or ESC \.
        const bel = text.indexOf('\x07', i + 2);
        const st = text.indexOf('\x1b\\', i + 2);
        const end = bel < 0 ? st : st < 0 ? bel : Math.min(bel, st);
        if (end < 0) {
          this.rest = text.slice(i);
          break;
        }
        i = end === st ? end + 1 : end;
      } else {
        i++; // ESC and one character
      }
    }
    flush();
    return out;
  }

  private sgr(params: string): void {
    const p = params === '' ? [0] : params.split(/[;:]/).map((x) => (x === '' ? 0 : Number(x)));
    for (let k = 0; k < p.length; k++) {
      const n = p[k];
      if (n === 0) this.style = {};
      else if (n === 1) this.style.bold = true;
      else if (n === 2) this.style.dim = true;
      else if (n === 3) this.style.italic = true;
      else if (n === 4) this.style.underline = true;
      else if (n === 7) this.style.inverse = true;
      else if (n === 9) this.style.strike = true;
      else if (n === 22) {
        delete this.style.bold;
        delete this.style.dim;
      } else if (n === 23) delete this.style.italic;
      else if (n === 24) delete this.style.underline;
      else if (n === 27) delete this.style.inverse;
      else if (n === 29) delete this.style.strike;
      else if (n >= 30 && n <= 37) this.style.fg = ansiColor(n - 30);
      else if (n >= 90 && n <= 97) this.style.fg = ansiColor(n - 82);
      else if (n >= 40 && n <= 47) this.style.bg = ansiColor(n - 40);
      else if (n >= 100 && n <= 107) this.style.bg = ansiColor(n - 92);
      else if (n === 39) delete this.style.fg;
      else if (n === 49) delete this.style.bg;
      else if (n === 38 || n === 48) {
        const key = n === 38 ? 'fg' : 'bg';
        if (p[k + 1] === 5 && p[k + 2] !== undefined) {
          this.style[key] = color256(p[k + 2]);
          k += 2;
        } else if (p[k + 1] === 2 && p[k + 4] !== undefined) {
          this.style[key] = `rgb(${p[k + 2]}, ${p[k + 3]}, ${p[k + 4]})`;
          k += 4;
        }
      }
    }
  }
}

export interface Link {
  start: number;
  end: number;
  url?: string;
  path?: string;
  line?: number;
  col?: number;
}

const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/g;
const PY_TRACE = /File "([^"]+)", line (\d+)/g;
const PATH_LINE = /(?:file:\/\/)?((?:[A-Za-z]:)?[\w.@~+\-/\\]*\.[A-Za-z]\w{0,11}):(\d+)(?::(\d+))?/g;
/** A name without a folder is a file only with the extension of a source file ("app.py:12"). */
const SOURCE = /\.(py|pyi|js|mjs|cjs|jsx|ts|mts|cts|tsx|vue|svelte|rs|go|java|kt|kts|scala|rb|php|c|cc|cpp|cxx|h|hpp|cs|swift|m|mm|json|ya?ml|toml|html?|css|scss|less|sql|sh|ex|exs|erl|dart|lua|zig)$/i;

/** The links of a line, in order and without overlaps. */
export function findLinks(line: string): Link[] {
  const links: Link[] = [];
  const free = (start: number, end: number) => !links.some((l) => start < l.end && end > l.start);
  for (const m of line.matchAll(URL_RE)) {
    let url = m[0].replace(/[.,;:!?'"]+$/, '');
    // A closing bracket at the end is the URL's only when the URL opened it: "(see http://x/a_(b))".
    while (PAIRS[url.slice(-1)] && count(url, PAIRS[url.slice(-1)]) < count(url, url.slice(-1))) url = url.slice(0, -1).replace(/[.,;:!?'"]+$/, '');
    links.push({ start: m.index!, end: m.index! + url.length, url });
  }
  for (const m of line.matchAll(PY_TRACE)) {
    const start = m.index! + 'File "'.length;
    if (free(start, start + m[1].length)) links.push({ start, end: start + m[1].length, path: m[1], line: Number(m[2]) });
  }
  for (const m of line.matchAll(PATH_LINE)) {
    const path = m[1];
    if (!/[\\/]/.test(path) && !SOURCE.test(path)) continue;
    const start = m.index! + (m[0].startsWith('file://') ? 'file://'.length : 0);
    const end = m.index! + m[0].length;
    if (free(start, end)) links.push({ start, end, path, line: Number(m[2]), ...(m[3] ? { col: Number(m[3]) } : {}) });
  }
  return links.sort((a, b) => a.start - b.start);
}

const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
const count = (s: string, ch: string) => s.split(ch).length - 1;
