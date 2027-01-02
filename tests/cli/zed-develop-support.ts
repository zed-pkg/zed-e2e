// Shared by the POSIX and Windows `zed develop` acceptance suites. Like the
// suites, it uses nothing from zed-cli: the candidate is only ever executed.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

export type Environment = Record<string, string>;

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  stdoutBytes: Buffer;
  stderrBytes: Buffer;
}

export interface RunOptions {
  cwd: string;
  environment: Environment;
  /** Throw when the command does not exit with 0. Default: true. */
  check?: boolean;
  timeoutSeconds?: number;
}

/**
 * The caller's environment without the given keys and without any ZED_DEV_ key.
 * Windows keys are upper-cased, because there `Path` and `PATH` are one variable.
 */
export function cleanEnvironment(excluded: readonly string[], extra: Environment): Environment {
  const environment: Environment = {};
  for (const [name, value] of Object.entries(process.env)) {
    const key = process.platform === 'win32' ? name.toUpperCase() : name;
    if (value === undefined || excluded.includes(key) || key.startsWith('ZED_DEV_')) continue;
    environment[key] = value;
  }
  return { ...environment, ...extra };
}

export function run(command: readonly string[], options: RunOptions): RunResult {
  const { cwd, environment, check = true, timeoutSeconds = 120 } = options;
  const result = spawnSync(command[0]!, command.slice(1), {
    cwd,
    env: environment,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutSeconds * 1000,
  });
  const stdout = result.stdout?.toString('utf8') ?? '';
  const stderr = result.stderr?.toString('utf8') ?? '';
  if (result.error || (check && result.status !== 0)) {
    throw new Error(
      `command failed${result.error ? `: ${result.error.message}` : ''}\n` +
        `argv=${JSON.stringify(command)}\ncwd=${cwd}\nexit=${result.status ?? result.signal}\n` +
        `stdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }
  return { status: result.status, stdout, stderr, stdoutBytes: result.stdout, stderrBytes: result.stderr };
}

export function write(path: string, content: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode });
}

/** The real path of a program on PATH, or undefined when there is none. */
export function which(program: string): string | undefined {
  const path = process.env.PATH ?? '';
  for (const directory of path.split(delimiter).filter(Boolean)) {
    const candidate = join(directory, program);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return realpathSync.native(candidate);
    } catch {
      // Not here; try the next directory.
    }
  }
  return undefined;
}

export function assertNoCanaries(canaries: Environment, text: string, context: string): void {
  const leaked = Object.keys(canaries).filter((name) => text.includes(canaries[name]!));
  if (leaked.length > 0) throw new Error(`${context} leaked canaries: ${leaked.join(', ')}`);
}

/** Parses `--print-env` output, which has to be one JSON object of strings. */
export function parseManagedEnvironment(stdout: string): Environment {
  const parsed: unknown = JSON.parse(stdout);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((value) => typeof value === 'string')
  ) {
    throw new Error(`managed environment is not a string map: ${stdout}`);
  }
  return parsed as Environment;
}
