// The file system for checking configurations (src/shared/validate.ts).
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { FileSystem } from './shared/validate';

const stat = (p: string) => {
  try {
    return fs.statSync(p);
  } catch {
    return undefined;
  }
};

export const disk: FileSystem = {
  isFile: (p) => !!stat(p)?.isFile(),
  isDir: (p) => !!stat(p)?.isDirectory(),
  read: (p) => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return undefined;
    }
  },
  home: os.homedir(),
};
