#!/usr/bin/env node
// Independent Windows acceptance for `zed develop` and `zed dev`.
//
// The suite imports no zed-cli test helpers. It executes one immutable Windows
// candidate as an external consumer and retains only bounded, non-secret evidence.
//
// Python is a fixture here, not the test language: `--python-venv` has to
// activate a real virtual environment.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import { parseArgs } from 'node:util';

import { sortedJson } from '../../scripts/lib/sorted-json.ts';
import {
  assertNoCanaries,
  cleanEnvironment,
  parseManagedEnvironment,
  run,
  which,
  write,
  type Environment,
  type RunResult,
} from './zed-develop-support.ts';

const CLEAN_ENV_KEYS = [
  'CLASSPATH',
  'HOME',
  'IN_NIX_SHELL',
  'PYTHONPATH',
  'SHELL',
  'USERPROFILE',
  'VIRTUAL_ENV',
  'ZED_PKG_ALLOW_BUILD',
  'ZED_PKG_AUTH_URL',
  'ZED_PKG_FROZEN',
  'ZED_PKG_HOME',
  'ZED_PKG_REGISTRY',
  'ZED_PKG_SUPABASE_KEY',
  'ZED_PKG_SUPABASE_URL',
  'ZED_PKG_TOKEN',
];
const CANARIES = {
  INHERITED_SECRET: 'windows-clean-room-inherited-secret-canary',
  ZED_PKG_TOKEN: 'windows-clean-room-registry-token-canary',
  DOTENV_CANARY: 'windows-clean-room-dotenv-canary',
  DIRENV_CANARY: 'windows-clean-room-direnv-canary',
  PROD_ENV_CANARY: 'windows-clean-room-production-env-canary',
  PROFILE_CANARY: 'windows-clean-room-powershell-profile-canary',
  CODEX_CANARY: 'windows-clean-room-codex-credential-canary',
  AWS_CANARY: 'windows-clean-room-aws-credential-canary',
  GCLOUD_CANARY: 'windows-clean-room-gcloud-credential-canary',
  GH_CANARY: 'windows-clean-room-gh-credential-canary',
  NPM_CANARY: 'windows-clean-room-npm-credential-canary',
};
const PROFILE_ENV = 'ZED_WINDOWS_PROFILE_CANARY';
/** `zed dev` without installation, Nix, mise, or a Python environment. */
const BARE = ['--no-install', '--nix', 'never', '--mise', 'never', '--python-venv', 'never'];

function options() {
  const { values } = parseArgs({
    options: {
      zed: { type: 'string' },
      'artifact-dir': { type: 'string' },
      'candidate-sha': { type: 'string' },
      'interfaces-sha': { type: 'string' },
      'flags2env-sha': { type: 'string' },
    },
  });
  const required = (name: keyof typeof values): string => {
    const value = values[name];
    if (!value) throw new Error(`--${name} is required`);
    return value;
  };
  return {
    zed: realpathSync.native(required('zed')),
    artifactDir: resolve(required('artifact-dir')),
    candidateSha: required('candidate-sha'),
    interfacesSha: required('interfaces-sha'),
    flags2envSha: required('flags2env-sha'),
  };
}

function locate(program: string): string {
  const path = which(program);
  if (!path) throw new Error(`required Windows program is unavailable: ${program}`);
  return path;
}

/** One comparable spelling for equivalent Win32, 8.3, and verbatim (`\\?\`) paths. */
function pathKey(path: string): string {
  const plain = path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
  let resolved: string;
  try {
    resolved = realpathSync.native(plain);
  } catch {
    // A path that does not exist yet: resolve the part that does.
    const parent = dirname(plain);
    if (parent === plain) return win32.normalize(plain).toLowerCase();
    return win32.join(pathKey(parent), win32.basename(plain)).toLowerCase();
  }
  return win32.normalize(resolved).toLowerCase();
}

function powershellQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The nearest ancestor that owns the fixture manifest. */
function owningProjectRoot(caller: string): string {
  for (let candidate = caller; ; candidate = dirname(candidate)) {
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dirname(candidate) === candidate) {
      throw new Error(`no package.json owner found above nested caller: ${caller}`);
    }
  }
}

/**
 * Writes the cmd.exe assertions as batch files and returns the command that runs them.
 *
 * A single compound command with several `if` statements, `&` separators, quoted
 * environment expansion, and `exit /b` is sensitive to whole-line expansion and
 * `/S` quote normalization. The assertion batch returns the contract status; the
 * launcher captures it on the following statement and returns it unchanged.
 *
 * The files are written to the nearest manifest-owning project root: the exact
 * directory Zed must select as the child cwd. They use fixed names without
 * spaces, so the outer command can invoke the launcher by relative name through
 * `CALL`. This avoids an incidental inner absolute-path quoting layer while
 * retaining the product behavior under test: Zed's `/D /S /C` arguments, selected
 * cwd, managed environment, and exact `ERRORLEVEL` propagation.
 */
function writeCmdContract(cwd: string): string {
  const projectRoot = owningProjectRoot(cwd);
  const batch = (name: string, lines: string[]): void =>
    write(join(projectRoot, name), ['@echo off', ...lines, ''].join('\r\n'));
  batch('zed-develop-cmd-contract.cmd', [
    'if not "%ZED_DEV%"=="1" exit /b 41',
    'if not exist ".\\package.json" exit /b 42',
    'if not exist ".\\src\\nested\\" exit /b 43',
    'echo windows-cmd-clean-room-ok',
    'exit /b 31',
  ]);
  batch('zed-develop-cmd-launcher.cmd', [
    'call zed-develop-cmd-contract.cmd',
    'set "zed_contract_exit=%errorlevel%"',
    'exit /b %zed_contract_exit%',
  ]);
  return 'call zed-develop-cmd-launcher.cmd';
}

function discoverPowershellProfiles(powershell: string, sourceHome: string, environment: Environment): string[] {
  const script =
    "$ErrorActionPreference = 'Stop'; " +
    'Write-Output $HOME; ' +
    'Write-Output $PROFILE.CurrentUserAllHosts; ' +
    'Write-Output $PROFILE.CurrentUserCurrentHost';
  const { stdout } = run([powershell, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: sourceHome,
    environment,
  });
  const [home, ...profiles] = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!home || profiles.length < 2) throw new Error(`unexpected PowerShell profile discovery: ${stdout}`);
  if (pathKey(home) !== pathKey(sourceHome)) throw new Error(`PowerShell HOME was not isolated: ${home}`);
  for (const profile of profiles) {
    if (!pathKey(profile).startsWith(`${pathKey(sourceHome)}\\`)) {
      throw new Error(`refusing to write a profile outside temporary HOME: ${profile}`);
    }
  }
  return [...new Set(profiles)];
}

function proveProfileFixtureIsActive(powershell: string, sourceHome: string, environment: Environment): void {
  const check = `if ($env:${PROFILE_ENV} -ne '${CANARIES.PROFILE_CANARY}') { exit 47 }; exit 0`;
  const result = run([powershell, '-NoLogo', '-NonInteractive', '-Command', check], {
    cwd: sourceHome,
    environment,
    check: false,
  });
  if (result.status !== 0 || !result.stdout.includes(CANARIES.PROFILE_CANARY)) {
    throw new Error(
      'PowerShell profile fixture was not active without -NoProfile\n' +
        `exit=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`,
    );
  }
}

if (process.platform !== 'win32') throw new Error('this acceptance suite requires native Windows');

const { zed, artifactDir, candidateSha, interfacesSha, flags2envSha } = options();
mkdirSync(artifactDir, { recursive: true });
const python = locate('python.exe');
const powershell = locate('pwsh.exe');
const cmd = locate('cmd.exe');

const completed: string[] = [];
const noCanaries = (result: RunResult, context: string): void =>
  assertNoCanaries(CANARIES, result.stdout + result.stderr, context);

function managedEnvironment(
  spelling: string,
  cwd: string,
  environment: Environment,
  { extra = [], global = [] }: { extra?: string[]; global?: string[] } = {},
) {
  const result = run([zed, ...global, spelling, ...BARE, ...extra, '--print-env'], { cwd, environment });
  return { ...result, values: parseManagedEnvironment(result.stdout) };
}

function assertProjectRoot(environment: Environment, project: string): void {
  const actual = environment.ZED_DEV_PROJECT_ROOT ?? '';
  if (pathKey(actual) !== pathKey(project)) {
    throw new Error(`project root mismatch: actual=${actual}, expected=${project}`);
  }
}

function assertOutcome(result: RunResult, status: number, marker: string, context: string): void {
  if (result.status !== status || !result.stdout.includes(marker)) {
    throw new Error(
      `${context} contract failed: exit=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`,
    );
  }
  noCanaries(result, context);
}

function assertFailure(result: RunResult, expected: string[], context: string): void {
  if (result.status === 0) throw new Error(`${context} unexpectedly succeeded`);
  const combined = result.stdout + result.stderr;
  for (const fragment of expected) {
    if (!combined.includes(fragment)) throw new Error(`${context} omitted ${fragment}: ${combined}`);
  }
  noCanaries(result, context);
}

function runContract(temporaryRoot: string): void {
  const project = join(temporaryRoot, 'project');
  const nested = join(project, 'src', 'nested');
  const sourceHome = join(temporaryRoot, 'source-home');
  const zedHome = join(temporaryRoot, 'zed-home');
  mkdirSync(nested, { recursive: true });
  mkdirSync(sourceHome);
  mkdirSync(zedHome);

  write(join(project, 'package.json'), '{}\n');
  write(join(project, '.env'), `DOTENV_CANARY=${CANARIES.DOTENV_CANARY}\n`);
  write(join(project, '.envrc'), `$env:DIRENV_CANARY='${CANARIES.DIRENV_CANARY}'\n`);
  write(join(project, 'env', '.prod.env'), `PROD_ENV_CANARY=${CANARIES.PROD_ENV_CANARY}\n`);
  const credentials = {
    '.codex/auth.json': JSON.stringify({ token: CANARIES.CODEX_CANARY }),
    '.aws/credentials': `[default]\naws_secret_access_key=${CANARIES.AWS_CANARY}\n`,
    '.config/gcloud/application_default_credentials.json': JSON.stringify({ private_key: CANARIES.GCLOUD_CANARY }),
    '.config/gh/hosts.yml': `github.com:\n  oauth_token: ${CANARIES.GH_CANARY}\n`,
    '.npmrc': `//registry.invalid/:_authToken=${CANARIES.NPM_CANARY}\n`,
  };
  for (const [relative, content] of Object.entries(credentials)) write(join(sourceHome, relative), content);

  const environment = cleanEnvironment([...CLEAN_ENV_KEYS, PROFILE_ENV], {
    CI: '1',
    NO_COLOR: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    HOME: sourceHome,
    USERPROFILE: sourceHome,
    COMSPEC: cmd,
    ZED_PKG_HOME: zedHome,
    INHERITED_SECRET: CANARIES.INHERITED_SECRET,
    ZED_PKG_TOKEN: CANARIES.ZED_PKG_TOKEN,
  });

  for (const profile of discoverPowershellProfiles(powershell, sourceHome, environment)) {
    write(
      profile,
      `$env:${PROFILE_ENV} = '${CANARIES.PROFILE_CANARY}'\nWrite-Output '${CANARIES.PROFILE_CANARY}'\n`,
    );
  }
  proveProfileFixtureIsActive(powershell, sourceHome, environment);
  completed.push('powershell-profile-fixture-active');

  const initialEntries = readdirSync(project);
  const canonical = managedEnvironment('develop', nested, environment);
  const alias = managedEnvironment('dev', nested, environment);
  if (!canonical.stdoutBytes.equals(alias.stdoutBytes) || !canonical.stderrBytes.equals(alias.stderrBytes)) {
    throw new Error('`zed develop` and `zed dev` managed output differs');
  }
  if (canonical.values.ZED_DEV !== '1') throw new Error('ZED_DEV is not active');
  assertProjectRoot(canonical.values, project);
  noCanaries(canonical, 'managed environment');
  completed.push(
    'canonical-alias-byte-equivalence',
    'nested-project-root-selection',
    'managed-overlay-secret-redaction',
  );

  const routed = managedEnvironment('dev', nested, environment, {
    global: ['--registry=http://127.0.0.1:9', `--home=${join(temporaryRoot, 'explicit-zed-home')}`],
  });
  assertProjectRoot(routed.values, project);
  noCanaries(routed, 'global-option routing');
  completed.push('global-options-before-alias');

  const isolated = managedEnvironment('dev', nested, environment, { extra: ['--isolated-home'] });
  const managedHome = join(project, '.zed', 'dev', 'home');
  for (const key of ['HOME', 'USERPROFILE']) {
    if (pathKey(isolated.values[key] ?? '') !== pathKey(managedHome)) {
      throw new Error(`${key} was not isolated: ${isolated.values[key]}`);
    }
  }
  for (const relative of Object.keys(credentials)) {
    if (existsSync(join(managedHome, relative))) {
      throw new Error(`credential was copied into isolated home: ${relative}`);
    }
  }
  noCanaries(isolated, 'isolated home');
  completed.push('isolated-home-and-userprofile-no-credential-copy');

  const unexpected = readdirSync(project).filter((name) => name !== '.zed' && !initialEntries.includes(name));
  if (unexpected.length > 0) {
    throw new Error(`--no-install created unexpected project entries: ${unexpected.join(', ')}`);
  }
  completed.push('bounded-no-install-write-set');

  const unchecked = { cwd: nested, environment, check: false };
  // The nested caller has no manifest, so both child shells prove that they
  // started at the selected project root by what they find in their own cwd.
  const powershellScript =
    `if (Test-Path Env:${PROFILE_ENV}) { throw 'profile loaded' }; ` +
    "if ($env:ZED_DEV -ne '1') { throw 'managed environment missing' }; " +
    "if (-not (Test-Path -LiteralPath '.\\package.json' -PathType Leaf)) { " +
    "throw 'child cwd does not own package.json' }; " +
    "if (-not (Test-Path -LiteralPath '.\\src\\nested' -PathType Container)) { " +
    "throw 'child cwd is not the selected project root' }; " +
    "if (Test-Path Env:DOTENV_CANARY) { throw 'dotenv loaded' }; " +
    "Write-Output 'windows-pwsh-clean-room-ok'; exit 29";
  assertOutcome(
    run([zed, 'dev', ...BARE, '--shell', powershell, '-c', powershellScript], unchecked),
    29,
    'windows-pwsh-clean-room-ok',
    'PowerShell command',
  );
  completed.push('powershell-no-profile-command', 'powershell-child-exit-propagation');

  assertOutcome(
    run([zed, 'dev', ...BARE, '--shell', cmd, '-c', writeCmdContract(nested)], unchecked),
    31,
    'windows-cmd-clean-room-ok',
    'cmd.exe command',
  );
  completed.push('cmd-managed-environment', 'cmd-child-exit-propagation');

  assertOutcome(
    run([zed, 'dev', ...BARE, '-c', 'echo windows-default-comspec-ok'], unchecked),
    0,
    'windows-default-comspec-ok',
    'default COMSPEC shell',
  );
  completed.push('default-comspec-command');

  assertOutcome(
    run([zed, 'dev'], {
      ...unchecked,
      environment: {
        ...environment,
        ZED_DEV_COMMAND: "Write-Output 'windows-flags2env-ok'",
        ZED_DEV_SHELL: powershell,
        ZED_DEV_NIX: 'never',
        ZED_DEV_MISE: 'never',
        ZED_DEV_NO_INSTALL: 'yes',
        ZED_DEV_PYTHON_VENV: 'never',
      },
    }),
    0,
    'windows-flags2env-ok',
    'flags2env environment',
  );
  completed.push('flags2env-environment-only');

  assertOutcome(
    run([zed, 'dev', ...BARE, '--shell', powershell, '-c', "Write-Output 'windows-cli-precedence-ok'"], {
      ...unchecked,
      environment: { ...environment, ZED_DEV_NIX: 'required', ZED_DEV_MISE: 'required' },
    }),
    0,
    'windows-cli-precedence-ok',
    'CLI precedence over inherited Nix/mise modes',
  );
  completed.push('cli-over-environment-precedence');

  const pythonProject = join(temporaryRoot, 'python-project');
  const pythonNested = join(pythonProject, 'nested');
  mkdirSync(pythonNested, { recursive: true });
  write(join(pythonProject, 'pyproject.toml'), "[project]\nname = 'windows-clean-room-python'\nversion = '0.0.0'\n");
  const venvProgram =
    'import os, pathlib, sys; ' +
    "expected=pathlib.Path(os.environ['VIRTUAL_ENV']).resolve(); " +
    'assert pathlib.Path(sys.prefix).resolve() == expected; ' +
    "assert expected == pathlib.Path(os.environ['ZED_DEV_PROJECT_ROOT'], '.custom', 'venv').resolve(); " +
    "assert pathlib.Path(sys.executable).parent.name.lower() == 'scripts'; " +
    "print('windows-python-venv-ok')";
  const venv = run(
    [
      zed,
      'dev',
      '--no-install',
      '--nix',
      'never',
      '--mise',
      'never',
      '--python-venv',
      'required',
      '--python',
      python,
      '--venv',
      '.custom/venv',
      '--shell',
      powershell,
      '-c',
      `python -c ${powershellQuote(venvProgram)}`,
    ],
    { cwd: pythonNested, environment, check: false, timeoutSeconds: 180 },
  );
  assertOutcome(venv, 0, 'windows-python-venv-ok', 'Windows Python venv');
  const scripts = join(pythonProject, '.custom', 'venv', 'Scripts');
  if (!statSync(scripts, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Windows Python venv has no Scripts directory: ${scripts}`);
  }
  completed.push('windows-project-python-venv');

  const atRoot = { cwd: project, environment, check: false };
  assertFailure(
    run([zed, 'dev', ...BARE, '--shell', join(temporaryRoot, 'missing-shell.exe'), '-c', 'echo never'], atRoot),
    ['starting development shell', 'missing-shell.exe'],
    'missing shell',
  );
  completed.push('missing-shell-diagnostic');

  assertFailure(run([zed, 'dev', '--nix', 'sometimes'], atRoot), ['--nix', 'sometimes'], 'invalid enum');
  completed.push('invalid-enum-diagnostic');

  assertFailure(
    run([zed, 'dev', '--print-env', '-c', 'echo never'], atRoot),
    ['--print-env', '--command'],
    'conflicting mode',
  );
  completed.push('conflicting-mode-diagnostic');

  assertFailure(
    run([zed, 'dev', ...BARE, '--shell', powershell], atRoot),
    ['needs a real terminal'],
    'redirected interactive',
  );
  completed.push('redirected-interactive-rejected');

  const report = {
    schema: 'zed-develop-windows-clean-room/v1',
    candidate_sha: candidateSha,
    interfaces_sha: interfacesSha,
    flags2env_sha: flags2envSha,
    platform: process.platform,
    node: process.version,
    python: run([python, '--version'], { cwd: temporaryRoot, environment }).stdout.trim().replace(/^Python /, ''),
    powershell,
    cmd,
    managed_environment_sha256: createHash('sha256').update(canonical.stdoutBytes).digest('hex'),
    managed_keys: Object.keys(canonical.values).sort(),
    assertions: completed,
    assertion_count: completed.length,
    credential_canaries_retained: false,
    external_registry_required: false,
    temporary_home_retained: false,
  };
  write(join(artifactDir, 'zed-develop-windows-clean-room.json'), `${sortedJson(report, 2)}\n`);
}

const temporaryRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'zed-develop-windows-clean-room-')));
try {
  runContract(temporaryRoot);
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`Windows zed develop clean-room contract passed: ${completed.length} assertions`);
