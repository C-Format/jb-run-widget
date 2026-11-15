// What is wrong with a configuration, as JetBrains IDEs show it at the bottom of the form ("Error: …"):
// a file that isn't there, an interpreter that is gone, a script package.json doesn't have. An error
// keeps it from running; a warning doesn't. Pure code, the file system is passed in: tested in Node.
import { type LaunchConfig, norm, relative, WORKSPACE } from './forms';
import { type Kind, typeDef } from './types';

export interface FileSystem {
  isFile(p: string): boolean;
  isDir(p: string): boolean;
  read(p: string): string | undefined;
  home: string;
}

export interface Problem {
  error?: string;
  warning?: string;
}

const PYTHON_KINDS: Kind[] = ['python', 'fastapi', 'django', 'flask', 'pytest'];

export function validateConfiguration(kind: Kind, c: LaunchConfig, folderPath: string, fs: FileSystem): Problem {
  const folder = norm(folderPath).replace(/\/$/, '');
  const def = typeDef(kind);
  const v = def?.read(c, { folder }) ?? {};
  const s = (id: string) => (typeof v[id] === 'string' ? (v[id] as string).trim() : '');
  const isAbs = (p: string) => p.startsWith('/') || /^[A-Za-z]:\//.test(p);
  /**
   * A path of the configuration in the file system; undefined when only VS Code knows what it is
   * (${file}, ${command:…}). Relative paths are relative to `base`.
   */
  const real = (p: unknown, base = folder): string | undefined => {
    if (typeof p !== 'string' || !p.trim()) return undefined;
    const x = norm(p.trim().split(WORKSPACE).join(folder).replace(/\$\{userHome\}/g, norm(fs.home)).replace(/^~(?=\/)/, norm(fs.home)));
    if (x.includes('${')) return undefined;
    return isAbs(x) ? x : `${base}/${x.replace(/^\.\//, '')}`;
  };
  const cwd = real(c.cwd);
  const runDir = cwd ?? folder;
  const errors: string[] = [];
  const warnings: string[] = [];
  const mustBeFile = (p: string | undefined, what: string) => {
    if (p && !fs.isFile(p)) errors.push(`${what} not found: ${p}`);
  };

  if (cwd && !fs.isDir(cwd)) errors.push(`Working directory not found: ${cwd}`);

  if (PYTHON_KINDS.includes(kind)) {
    mustBeFile(real(c.python), 'Python interpreter');
    const envFile = real(c.envFile);
    if (envFile && !fs.isFile(envFile)) warnings.push(`Env file not found: ${envFile}`);
  }

  switch (kind) {
    case 'python':
      if (typeof c.program === 'string') mustBeFile(real(c.program, runDir), 'Script file');
      else if (!(typeof c.module === 'string' && c.module.trim())) errors.push('Specify the script path or the module name');
      break;
    case 'fastapi':
      if (!s('appFile')) errors.push('Specify the application file');
      else mustBeFile(real(s('appFile')), 'Application file');
      break;
    case 'django':
      mustBeFile(real(c.program, runDir), 'manage.py');
      break;
    case 'flask':
      if (s('targetType') === 'script') {
        if (!s('script')) errors.push('Specify the target');
        else mustBeFile(real(s('script')), 'Target file');
      }
      break;
    case 'pytest': {
      const target = s('targetType') === 'script' ? real(s('script').replace(/::.*$/, '')) : undefined;
      if (target && !fs.isFile(target) && !fs.isDir(target)) errors.push(`Test target not found: ${target}`);
      break;
    }
    case 'node': {
      if (typeof c.program === 'string') mustBeFile(real(c.program, runDir), 'JavaScript file');
      const runtime = typeof c.runtimeExecutable === 'string' && /[\\/]/.test(c.runtimeExecutable) ? real(c.runtimeExecutable) : undefined;
      mustBeFile(runtime, 'Node interpreter');
      break;
    }
    case 'npm': {
      const pkg = real(s('packageJson'));
      if (!pkg) break;
      const text = fs.read(pkg);
      if (text === undefined) {
        errors.push(`package.json not found: ${pkg}`);
        break;
      }
      const script = s('script');
      if ((s('command') === 'run' || s('command') === 'run-script') && script) {
        let scripts: Record<string, unknown> | undefined;
        try {
          scripts = JSON.parse(text)?.scripts;
        } catch {
          warnings.push(`package.json can't be read: ${pkg}`);
          break;
        }
        if (!scripts || !(script in scripts)) errors.push(`No script '${script}' in ${relative(pkg, folder) ?? pkg}`);
      }
      break;
    }
    case 'cargo':
      if (!s('command')) errors.push('Specify the Cargo command');
      break;
    case 'gobuild': {
      const program = real(c.program);
      if (program && s('runKind') === 'file') mustBeFile(program, 'File');
      else if (program && !fs.isDir(program)) errors.push(`Directory not found: ${program}`);
      break;
    }
    case 'gotest': {
      const program = real(c.program);
      if (program && !fs.isDir(program)) errors.push(`Directory not found: ${program}`);
      break;
    }
    case 'java':
      if (!s('mainClass')) errors.push('Specify the main class');
      break;
    case 'browser':
      if (!s('url')) errors.push('Specify the URL');
      break;
  }
  return { ...(errors.length ? { error: errors[0] } : {}), ...(warnings.length ? { warning: warnings[0] } : {}) };
}
