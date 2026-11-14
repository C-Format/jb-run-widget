// Just enough of `vscode` to run src/debuggers.ts in Node against the installed extensions (test/preview.ts).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

function loadExtensions(dir: string) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((name) => {
    const pkg = path.join(dir, name, 'package.json');
    if (!fs.existsSync(pkg)) return [];
    try {
      return [{ extensionPath: path.join(dir, name), packageJSON: JSON.parse(fs.readFileSync(pkg, 'utf8')) }];
    } catch {
      return [];
    }
  });
}

export const extensions = {
  all: [
    ...loadExtensions(path.join(os.homedir(), '.vscode/extensions')),
    ...loadExtensions('/Applications/Visual Studio Code.app/Contents/Resources/app/extensions'),
  ],
};
