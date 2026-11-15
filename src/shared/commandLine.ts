// The command a configuration runs, for the first line of its tab in the Run and Debug windows: JetBrains
// IDEs start the console with it ("/…/venv/bin/python -m uvicorn app.main:app --reload"). Worked out from
// the resolved configuration of the session. The debugger may wrap the program (debugpy's launcher, js-debug's
// bootloader) or build it first (CodeLLDB runs cargo, the Go extension go build): this is what it comes to,
// as one would type it. Pure code: no `vscode`.
import { argList, joinArgs, type LaunchConfig, PYTHON_TYPES } from './forms';
import { cargoCommand } from './types';

export interface CommandEnv {
  /** The full path of a program on PATH; the name stays as it is when there is none. */
  which?: (name: string) => string | undefined;
  /** Separator of Java class paths: ':', or ';' on Windows. */
  delimiter?: string;
}

/** The command line, or undefined for what doesn't start a process (attach, a browser, unknown debuggers). */
export function commandLine(c: LaunchConfig, env: CommandEnv = {}): string | undefined {
  if (c.request === 'attach') return undefined;
  const type = String(c.type ?? '');
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const quote = (s: string) => joinArgs([s]);
  const exe = (name: string) => quote(env.which?.(name) ?? name);
  const line = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' ') || undefined;

  if (PYTHON_TYPES.includes(type)) {
    const module = str(c.module);
    const program = str(c.program);
    if (!module && !program) return undefined;
    // The Python Debugger puts the interpreter it chose into `python`.
    const python = Array.isArray(c.python) ? joinArgs(c.python) : str(c.python) ? quote(c.python as string) : exe('python');
    return line(python, joinArgs(c.pythonArgs), module ? `-m ${module}` : quote(program!), joinArgs(c.args));
  }
  if (type === 'node' || type === 'pwa-node') {
    const program = str(c.program);
    if (!program && !argList(c.runtimeArgs).length) return undefined;
    return line(exe(str(c.runtimeExecutable) ?? 'node'), joinArgs(c.runtimeArgs), program && quote(program), joinArgs(c.args));
  }
  if (type === 'node-terminal') return str(c.command);
  if (type === 'lldb' && c.cargo != null) return line(exe('cargo'), cargoCommand(c));
  if (type === 'lldb' || type === 'cppdbg' || type === 'cppvsdbg') {
    const program = str(c.program);
    return program ? line(quote(program), joinArgs(c.args)) : undefined;
  }
  if (type === 'go') {
    const program = str(c.program);
    const mode = str(c.mode) ?? 'auto';
    if (!program) return undefined;
    if (mode === 'exec') return line(quote(program), joinArgs(c.args));
    if (mode !== 'auto' && mode !== 'debug' && mode !== 'test') return undefined;
    const test = mode === 'test' || (mode === 'auto' && program.endsWith('_test.go'));
    return line(exe('go'), test ? 'test' : 'run', joinArgs(c.buildFlags), quote(program), joinArgs(c.args));
  }
  if (type === 'java') {
    const main = str(c.mainClass);
    if (!main) return undefined;
    // The Java Debugger resolves the class path; `$Auto` and the like are what is left unresolved.
    const paths = (v: unknown) => argList(v).filter((p) => p && !p.startsWith('$') && !p.startsWith('!'));
    const classPath = paths(c.classPaths);
    const modulePath = paths(c.modulePaths);
    const sep = env.delimiter ?? ':';
    return line(str(c.javaExec) ? quote(c.javaExec as string) : exe('java'), joinArgs(c.vmArgs),
      modulePath.length ? `-p ${quote(modulePath.join(sep))}` : undefined,
      classPath.length ? `-cp ${quote(classPath.join(sep))}` : undefined,
      main, joinArgs(c.args));
  }
  return undefined;
}
