// Builds the extension (dist/extension.js) and the dialog webview (media/dialog.js + .css).
// The production build also writes ThirdPartyNotices.txt: the licenses of the packages bundled in.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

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
    loader: { '.ttf': 'file' },
  },
  // The Run and Debug windows.
  {
    ...common,
    entryPoints: ['webview/console.ts'],
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    outfile: 'media/console.js',
    loader: { '.ttf': 'file' },
  },
];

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

if (watch) {
  for (const config of configs) await (await esbuild.context(config)).watch();
} else {
  const results = await Promise.all(configs.map((config) => esbuild.build(config)));
  if (production) writeNotices(results);
}
