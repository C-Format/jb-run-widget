// Builds the extension (dist/extension.js), the dialog webview (media/dialog.js + .css), the Run and Debug
// windows (media/console.js + .css) and the icon font of the status bar (media/types.ttf).
// The production build also writes ThirdPartyNotices.txt: the licenses of the packages bundled in.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as esbuild from 'esbuild';
import svg2ttf from 'svg2ttf';
import svgpath from 'svgpath';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');
const common = { bundle: true, minify: production, sourcemap: !production, metafile: production, logLevel: 'info' };

const configs = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    // jsonc-parser's default UMD build uses dynamic requires esbuild can't bundle; use its ESM build.
    mainFields: ['module', 'main'],
  },
  {
    ...common,
    entryPoints: ['webview/main.ts'],
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    outfile: 'media/dialog.js',
    loader: { '.ttf': 'file', '.svg': 'text' },
  },
  // The Run and Debug windows.
  {
    ...common,
    entryPoints: ['webview/console.ts'],
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    outfile: 'media/console.js',
    loader: { '.ttf': 'file', '.svg': 'text' },
  },
];

// ---------------------------------------------------------------- the icon font of the status bar

/**
 * media/types.ttf: the monochrome icons of configuration types in the status bar, contributed in
 * package.json (contributes.icons, `jbrw-<name>`), from resources/glyphs/<name>.svg on a 16×16 grid.
 * The sub-paths of one <path> nest even-odd (a hole in a shape), separate <path>s add up. A font fills by
 * the winding of its outlines, so each sub-path is turned by its depth: shapes one way, holes the other.
 */
function buildIconFont() {
  const UNIT = 100;
  const EM = 16 * UNIT;
  const icons = JSON.parse(fs.readFileSync('package.json', 'utf8')).contributes.icons;
  const glyphs = Object.entries(icons).map(([id, { default: icon }]) => {
    if (icon.fontPath !== './media/types.ttf') throw new Error(`${id}: fontPath is not ./media/types.ttf`);
    const name = id.replace(/^jbrw-/, '');
    const svg = fs.readFileSync(path.join('resources', 'glyphs', `${name}.svg`), 'utf8');
    if (!svg.includes('viewBox="0 0 16 16"')) throw new Error(`${name}.svg: not on a 16×16 grid`);
    const outline = [...svg.matchAll(/<path\b[^>]*\sd="([^"]+)"/g)].flatMap((m) => orient(contours(m[1])));
    const font = (v, flip) => Math.round((flip ? 16 - v : v) * UNIT);
    const d = outline.map((c) => {
      const pair = (p, i) => `${font(p[i], false)} ${font(p[i + 1], true)}`;
      return `M${pair(c.start, 0)}${c.segs.map((s) => `${s.type}${s.pts.flatMap((_, i) => (i % 2 ? [] : [pair(s.pts, i)])).join(' ')}`).join('')}Z`;
    }).join('');
    const code = parseInt(icon.fontCharacter.replace(/^\\/, ''), 16);
    return `<glyph glyph-name="${name}" unicode="&#x${code.toString(16)};" horiz-adv-x="${EM}" d="${d}"/>`;
  });
  const svgFont = `<svg xmlns="http://www.w3.org/2000/svg"><defs><font id="jbrw-types" horiz-adv-x="${EM}">`
    + `<font-face font-family="jbrw-types" units-per-em="${EM}" ascent="${EM}" descent="0"/><missing-glyph horiz-adv-x="0"/>`
    + `${glyphs.join('')}</font></defs></svg>`;
  const ttf = svg2ttf(svgFont, { ts: 0, version: '1.0', description: 'JB Run Widget: icons of configuration types' });
  fs.mkdirSync('media', { recursive: true });
  fs.writeFileSync(path.join('media', 'types.ttf'), Buffer.from(ttf.buffer));
}

/** The sub-paths of an SVG path, closed: { start: [x, y], segs: [{ type: 'L' | 'Q' | 'C', pts: [x, y, …] }] }. */
function contours(d) {
  const list = [];
  let c;
  let at = [0, 0];
  const close = () => {
    if (c && (at[0] !== c.start[0] || at[1] !== c.start[1])) c.segs.push({ type: 'L', pts: [...c.start] });
    if (c) at = [...c.start];
  };
  for (const [cmd, ...a] of svgpath(d).abs().unarc().unshort().segments) {
    if (cmd === 'M') {
      close();
      c = { start: [a[0], a[1]], segs: [] };
      list.push(c);
      at = [a[0], a[1]];
    } else if (cmd === 'Z' || cmd === 'z') {
      close();
      c = undefined;
    } else {
      const pts = cmd === 'H' ? [a[0], at[1]] : cmd === 'V' ? [at[0], a[0]] : a;
      if (!c || !['L', 'H', 'V', 'Q', 'C'].includes(cmd)) throw new Error(`glyph path: ${cmd} isn't supported`);
      c.segs.push({ type: cmd === 'H' || cmd === 'V' ? 'L' : cmd, pts });
      at = pts.slice(-2);
    }
  }
  close();
  return list;
}

/** Each sub-path turned by its depth among the others: even ones one way, odd ones (holes) the other. */
function orient(list) {
  const polygons = list.map(polygon);
  return list.map((c, i) => {
    const depth = polygons.filter((p, j) => j !== i && inside(polygons[i][0], p)).length;
    return (area(polygons[i]) > 0) === (depth % 2 === 0) ? c : reverse(c);
  });
}

function polygon(c) {
  const points = [c.start];
  let [x, y] = c.start;
  for (const { type, pts: p } of c.segs) {
    if (type === 'L') points.push([p[0], p[1]]);
    for (let t = 0.125; type !== 'L' && t <= 1; t += 0.125) {
      const u = 1 - t;
      points.push(type === 'Q'
        ? [u * u * x + 2 * u * t * p[0] + t * t * p[2], u * u * y + 2 * u * t * p[1] + t * t * p[3]]
        : [u * u * u * x + 3 * u * u * t * p[0] + 3 * u * t * t * p[2] + t * t * t * p[4], u * u * u * y + 3 * u * u * t * p[1] + 3 * u * t * t * p[3] + t * t * t * p[5]]);
    }
    [x, y] = p.slice(-2);
  }
  return points;
}

const area = (points) => points.reduce((sum, [x, y], i) => {
  const [x2, y2] = points[(i + 1) % points.length];
  return sum + x * y2 - x2 * y;
}, 0) / 2;

function inside([px, py], points) {
  let result = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) result = !result;
  }
  return result;
}

function reverse(c) {
  const ends = [c.start, ...c.segs.map((s) => s.pts.slice(-2))];
  const segs = c.segs.map((s, i) => {
    const to = ends[i];
    if (s.type === 'L') return { type: 'L', pts: [...to] };
    if (s.type === 'Q') return { type: 'Q', pts: [s.pts[0], s.pts[1], ...to] };
    return { type: 'C', pts: [s.pts[2], s.pts[3], s.pts[0], s.pts[1], ...to] };
  }).reverse();
  return { start: ends[ends.length - 1], segs };
}

/** ThirdPartyNotices.txt from the packages that actually ended up in the bundles. */
function writeNotices(results) {
  const packages = new Set();
  for (const r of results) {
    for (const input of Object.keys(r.metafile.inputs)) {
      const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
      if (m) packages.add(m[1]);
    }
  }
  const parts = [...packages].sort().map((name) => {
    const dir = path.join('node_modules', name);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const files = fs.readdirSync(dir).filter((f) => /^licen[cs]e/i.test(f)).sort();
    if (!files.length) throw new Error(`No license file in ${dir}`);
    const text = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim()).join('\n\n');
    return `${name} ${pkg.version} (${pkg.license})\n\n${text}`;
  });
  const header = 'JB Run Widget includes the following third-party software. Their licenses follow.\n';
  fs.writeFileSync('ThirdPartyNotices.txt', `${header}\n${parts.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`);
  console.log(`  ThirdPartyNotices.txt  ${packages.size} packages`);
}

buildIconFont();
if (watch) {
  for (const config of configs) await (await esbuild.context(config)).watch();
} else {
  const results = await Promise.all(configs.map((config) => esbuild.build(config)));
  if (production) writeNotices(results);
}
