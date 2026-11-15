// What ⌃⇧R runs, as JetBrains IDEs do: the configuration for the file and the place of the caret in
// it (a Python script, the pytest test under the caret, a JavaScript file, a Go main package or test,
// a Rust binary or test). Pure code: tested in Node.
import { baseName, dirOf, type LaunchConfig, norm, relative, storePath, WORKSPACE } from './forms';
import { type Kind, typeDef } from './types';

export interface ContextFacts {
  /** The file (absolute, forward slashes), its text and the caret line (0-based). */
  file: string;
  text: string;
  line: number;
  /** The workspace folder of the file. */
  folder: string;
  /** The nearest Cargo package above the file: its folder and name; `member` when the folder's Cargo.toml is a workspace with it. */
  cargo?: { dir: string; name: string; member: boolean };
}

export interface ContextRun {
  kind: Kind;
  name: string;
  config: LaunchConfig;
}

const SKIP_NODE_INTERNALS = ['<node_internals>/**'];

export function contextConfiguration(f: ContextFacts): ContextRun | undefined {
  const file = norm(f.file);
  const folder = norm(f.folder).replace(/\/$/, '');
  const store = (p: string) => storePath(p, folder);
  const lines = f.text.split(/\r?\n/);
  const base = baseName(file);
  const dir = dirOf(file);
  const run = (kind: Kind, name: string, config: LaunchConfig): ContextRun => ({ kind, name, config: { name, ...config } });

  if (/\.py$/.test(file)) {
    // Test files are named as pytest finds them by default.
    if (/(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(file)) {
      const target = pytestAt(lines, f.line);
      const stem = base.replace(/\.py$/, '');
      return run('pytest', target ? `pytest for ${stem}.${target.replace('::', '.')}` : `pytest in ${base}`, {
        type: 'debugpy', request: 'launch', module: 'pytest', args: [`${store(file)}${target ? `::${target}` : ''}`],
      });
    }
    // As PyCharm does: the script's folder is the working directory, the project is on PYTHONPATH.
    return run('python', base.replace(/\.py$/, ''), {
      type: 'debugpy', request: 'launch', program: store(file), console: 'integratedTerminal',
      ...(dir !== folder ? { cwd: store(dir), ...(folder ? { env: { PYTHONPATH: WORKSPACE } } : {}) } : {}),
    });
  }

  if (/\.(m|c)?[jt]s$/.test(file) && !/\.(test|spec)\.[mc]?[jt]s$/.test(file) && !/\.d\.[mc]?ts$/.test(file)) {
    return run('node', base, { type: 'node', request: 'launch', program: store(file), skipFiles: SKIP_NODE_INTERNALS });
  }

  if (/\.go$/.test(file)) {
    const pkg = /^package\s+(\w+)/m.exec(f.text)?.[1] ?? baseName(dir);
    if (/_test\.go$/.test(file)) {
      const test = goTestAt(lines, f.line);
      return run('gotest', test ? `${test} in ${pkg}` : `go test ${pkg}`, {
        type: 'go', request: 'launch', mode: 'test', program: store(dir), ...(test ? { args: ['-test.run', `^${test}$`] } : {}),
      });
    }
    if (pkg === 'main' && /^func main\s*\(\s*\)/m.test(f.text)) {
      return run('gobuild', `go build ${baseName(dir)}`, { type: 'go', request: 'launch', mode: 'auto', program: store(dir) });
    }
    return undefined;
  }

  if (/\.rs$/.test(file) && f.cargo) {
    const crate = f.cargo.name;
    const rel = relative(file, norm(f.cargo.dir)) ?? '';
    const bin = rel === 'src/main.rs' ? crate : /^src\/bin\/([^/]+?)(?:\.rs|\/main\.rs)$/.exec(rel)?.[1];
    const target = bin ? `--bin ${bin}` : /^tests\/([^/]+)\.rs$/.test(rel) ? `--test ${/^tests\/([^/]+)\.rs$/.exec(rel)![1]}`
      : /^examples\/([^/]+)\.rs$/.test(rel) ? `--example ${/^examples\/([^/]+)\.rs$/.exec(rel)![1]}` : '--lib';
    const where = norm(f.cargo.dir) === folder || f.cargo.member ? `--package ${crate}` : `--manifest-path ${store(`${norm(f.cargo.dir)}/Cargo.toml`)}`;
    const test = rustTestAt(lines, f.line);
    let command: string;
    let name: string;
    if (test) {
      command = `test ${where} ${target} -- ${test}`;
      name = `Test ${test}`;
    } else if ((bin || target.startsWith('--example')) && /^\s*(pub\s+)?(async\s+)?fn\s+main\s*\(/m.test(f.text)) {
      command = `run ${where} ${target}`;
      name = `Run ${bin ?? target.split(' ')[1]}`;
    } else if (/#\[(\w+::)?test\]/.test(f.text)) {
      command = `test ${where} ${target}`;
      name = `Test ${base.replace(/\.rs$/, '')}`;
    } else return undefined;
    const def = typeDef('cargo')!;
    const config = def.write(def.create('', { folder }), { command, cwd: folder, env: [], backtrace: '', terminal: 'integrated' }, { folder });
    delete config.name;
    return run('cargo', name, config);
  }
  return undefined;
}

/** Lines that start something, for "▷ Run | Debug" above them: Python's `if __name__ == "__main__":`, Go's `func main()`. */
export function entryPoints(file: string, text: string): number[] {
  const lines = text.split(/\r?\n/);
  if (/\.py$/.test(file)) return lines.flatMap((l, i) => (/^if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(l) ? [i] : []));
  if (/\.go$/.test(file) && !/_test\.go$/.test(file) && /^package\s+main\b/m.test(text)) {
    return lines.flatMap((l, i) => (/^func main\s*\(\s*\)/.test(l) ? [i] : []));
  }
  return [];
}

const indentOf = (s: string) => /^\s*/.exec(s)![0].length;

/** Whether `line` is in the body of the block opened at `at` (lines below it, indented deeper or blank). */
function inBlock(lines: string[], at: number, indent: number, line: number): boolean {
  for (let i = at + 1; i <= line; i++) if (lines[i].trim() && indentOf(lines[i]) <= indent) return false;
  return true;
}

/** The pytest target under the caret: "test_x", "TestY::test_x", "TestY", or '' (the whole file). */
function pytestAt(lines: string[], line: number): string {
  for (let i = Math.min(line, lines.length - 1); i >= 0; i--) {
    const fn = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/.exec(lines[i]);
    const cls = /^(\s*)class\s+(\w+)/.exec(lines[i]);
    if (cls) return /^Test/.test(cls[2]) && inBlock(lines, i, cls[1].length, line) ? cls[2] : '';
    if (!fn) continue;
    if (!/^test/.test(fn[2]) || !inBlock(lines, i, fn[1].length, line)) {
      if (fn[1].length === 0) return '';
      continue; // a helper method: maybe its class is a test class
    }
    if (fn[1].length === 0) return fn[2];
    for (let j = i - 1; j >= 0; j--) {
      const outer = /^(\s*)class\s+(\w+)/.exec(lines[j]);
      if (outer && outer[1].length < fn[1].length) return /^Test/.test(outer[2]) ? `${outer[2]}::${fn[2]}` : '';
    }
    return fn[2];
  }
  return '';
}

/** The Go test function under the caret. */
function goTestAt(lines: string[], line: number): string | undefined {
  for (let i = Math.min(line, lines.length - 1); i >= 0; i--) {
    const m = /^func\s+(Test\w*|Benchmark\w*|Fuzz\w*|Example\w*)\s*\(/.exec(lines[i]);
    if (m) return m[1];
    if (/^func\s/.test(lines[i]) || (i < line && /^}/.test(lines[i]))) return undefined;
  }
  return undefined;
}

/** The Rust test function under the caret: an `fn` with `#[test]` (or `#[tokio::test]`…) above it. */
function rustTestAt(lines: string[], line: number): string | undefined {
  for (let i = Math.min(line, lines.length - 1); i >= 0; i--) {
    const m = /^(\s*)(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/.exec(lines[i]);
    if (!m) continue;
    for (let j = i - 1; j >= 0 && /^\s*(#\[|\/\/)/.test(lines[j]); j--) if (/#\[(\w+::)?test\b/.test(lines[j])) return m[2];
    return undefined;
  }
  return undefined;
}
