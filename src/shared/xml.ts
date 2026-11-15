// A small XML reader for the files of JetBrains IDEs (.idea/workspace.xml, .run/*.run.xml): elements and
// attributes, which is all they use. Text, comments, CDATA and processing instructions are skipped.
// Pure code: tested in Node.

export interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
}

const NAME = /[^\s/>]+/y;
const ATTR = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const END = /\s*(\/?)>/y;

/** The document as a tree under a "#document" element; unreadable parts are skipped, not thrown on. */
export function parseXml(text: string): XmlElement {
  const root: XmlElement = { tag: '#document', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    const skipTo = (marker: string) => {
      const end = text.indexOf(marker, lt);
      return end < 0 ? text.length : end + marker.length;
    };
    if (text.startsWith('<!--', lt)) i = skipTo('-->');
    else if (text.startsWith('<![CDATA[', lt)) i = skipTo(']]>');
    else if (text[lt + 1] === '?' || text[lt + 1] === '!') i = skipTo('>');
    else if (text[lt + 1] === '/') {
      const end = skipTo('>');
      const tag = text.slice(lt + 2, end - 1).trim();
      const open = stack.map((e) => e.tag).lastIndexOf(tag);
      if (open > 0) stack.length = open;
      i = end;
    } else {
      NAME.lastIndex = lt + 1;
      const name = NAME.exec(text)?.[0];
      if (!name) {
        i = lt + 1;
        continue;
      }
      const el: XmlElement = { tag: name, attrs: {}, children: [] };
      let j = NAME.lastIndex;
      for (;;) {
        ATTR.lastIndex = j;
        const m = ATTR.exec(text);
        if (!m) break;
        el.attrs[m[1]] = decode(m[2] ?? m[3] ?? '');
        j = ATTR.lastIndex;
      }
      END.lastIndex = j;
      const end = END.exec(text);
      if (!end) {
        i = j;
        continue;
      }
      stack[stack.length - 1].children.push(el);
      if (!end[1]) stack.push(el);
      i = END.lastIndex;
    }
  }
  return root;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : all;
  });
}

/** Every descendant (and the element itself) with this tag. */
export function findAll(el: XmlElement, tag: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement) => {
    if (e.tag === tag) out.push(e);
    e.children.forEach(walk);
  };
  walk(el);
  return out;
}
