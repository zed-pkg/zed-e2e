#!/usr/bin/env node
// Independent clean-room acceptance for `zed develop` / `zed dev`.
//
// The suite intentionally imports no zed-cli test helpers. It executes one exact
// built candidate as an external consumer and records only non-secret evidence.
//
// Python is a fixture here, not the test language: `--python-venv` has to
// activate a real virtual environment.
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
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
} from './zed-develop-support.ts';

const CLEAN_ENV_KEYS = [
  'CLASSPATH',
  'IN_NIX_SHELL',
  'PYTHONPATH',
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
  INHERITED_SECRET: 'clean-room-inherited-secret-canary',
  ZED_PKG_TOKEN: 'clean-room-registry-token-canary',
  DOTENV_CANARY: 'clean-room-dotenv-canary',
  DIRENV_CANARY: 'clean-room-direnv-canary',
  PROD_ENV_CANARY: 'clean-room-production-env-canary',
  CODEX_CANARY: 'clean-room-codex-credential-canary',
  AWS_CANARY: 'clean-room-aws-credential-canary',
  GCLOUD_CANARY: 'clean-room-gcloud-credential-canary',
  GH_CANARY: 'clean-room-gh-credential-canary',
  NPM_CANARY: 'clean-room-npm-credential-canary',
};
/** `zed dev` without installation, Nix, or a Python environment. */
const BARE = ['--no-install', '--nix', 'never', '--python-venv', 'never'];

function options() {
  const { values } = parseArgs({
    options: {
      zed: { type: 'string' },
      'artifact-dir': { type: 'string' },
      'candidate-sha': { type: 'string' },
      'interfaces-sha': { type: 'string' },
      'expect-fish': { type: 'boolean', default: false },
    },
  });
  const required = (name: 'zed' | 'artifact-dir' | 'candidate-sha' | 'interfaces-sha'): string => {
    const value = values[name];
    if (!value) throw new Error(`--${name} is required`);
    return value;
  };
  return {
    zed: realpathSync(required('zed')),
    artifactDir: resolve(required('artifact-dir')),
    candidateSha: required('candidate-sha'),
    interfacesSha: required('interfaces-sha'),
    expectFish: values['expect-fish'],
  };
}

function requiredProgram(...names: string[]): string {
  for (const name of names) {
    const path = which(name);
    if (path) return path;
  }
  throw new Error(`required program is unavailable: ${names.join(' or ')}`);
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** A shell command that runs a JavaScript program and then prints the marker. */
function nodeCommand(program: string, marker: string): string {
  const source = `const assert=require("node:assert/strict");const fs=require("node:fs");${program};console.log("${marker}")`;
  return `${shellQuote(process.execPath)} -e ${shellQuote(source)}`;
}

function shellAssertion(marker: string): string {
  return nodeCommand(
    'assert.equal(process.env.ZED_DEV,"1");' +
      'assert.equal(fs.realpathSync(process.cwd()),fs.realpathSync(process.env.ZED_DEV_PROJECT_ROOT))',
    marker,
  );
}

function assertProjectRoot(environment: Environment, project: string): void {
  const actual = realpathSync(environment.ZED_DEV_PROJECT_ROOT ?? '');
  const expected = realpathSync(project);
  if (actual !== expected) throw new Error(`project root mismatch: actual=${actual}, expected=${expected}`);
}

const { zed, artifactDir, candidateSha, interfacesSha, expectFish } = options();
accessSync(zed, constants.X_OK);
mkdirSync(artifactDir, { recursive: true });

const python = requiredProgram('python3', 'python');
const shells: Record<string, string> = { bash: requiredProgram('bash'), zsh: requiredProgram('zsh') };
const fish = which('fish');
if (fish) shells.fish = fish;
else if (expectFish) throw new Error('Fish was required by the workflow but is unavailable');
const bash = shells.bash!;

const completed: string[] = [];
const noCanaries = (text: string, context: string): void => assertNoCanaries(CANARIES, text, context);

/** Runs the candidate and requires the marker in its output. */
function expectMarker(marker: string, args: string[], cwd: string, environment: Environment, timeoutSeconds = 90) {
  const result = run([zed, ...args], { cwd, environment, timeoutSeconds });
  if (!result.stdout.includes(marker)) {
    throw new Error(`${JSON.stringify(args)} did not print ${marker}:\n${result.stdout}\n${result.stderr}`);
  }
  return result;
}

function managedEnvironment(
  spelling: string,
  cwd: string,
  environment: Environment,
  { extra = [], global = [] }: { extra?: string[]; global?: string[] } = {},
) {
  const result = run([zed, ...global, spelling, ...BARE, ...extra, '--print-env'], { cwd, environment });
  return { ...result, values: parseManagedEnvironment(result.stdout) };
}

/** Enters the interactive shell on a real pseudo-terminal, which script(1) allocates. */
function executePtyCase(project: string, environment: Environment, temporaryRoot: string): void {
  const shell = join(temporaryRoot, 'pty-shell');
  write(
    shell,
    [
      '#!/bin/sh',
      'set -eu',
      'test -t 0',
      'test -t 1',
      'test "$ZED_DEV" = 1',
      'test "$(pwd -P)" = "$(cd "$ZED_DEV_PROJECT_ROOT" && pwd -P)"',
      `touch ${shellQuote(join(temporaryRoot, 'pty-entered'))}`,
      '',
    ].join('\n'),
    0o700,
  );
  const command = [zed, 'dev', ...BARE, '--shell', shell];
  // util-linux takes one shell command and needs -e to return its status; BSD
  // script takes the argv and always returns it.
  const args =
    process.platform === 'linux'
      ? ['-q', '-e', '-c', command.map(shellQuote).join(' '), '/dev/null']
      : ['-q', '/dev/null', ...command];
  const result = spawnSync('script', args, {
    cwd: project,
    env: environment,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 90_000,
  });
  if (result.error || result.status !== 0 || !existsSync(join(temporaryRoot, 'pty-entered'))) {
    throw new Error(
      `interactive PTY shell failed: exit=${result.status ?? result.signal} ${result.error?.message ?? ''}\n` +
        `${result.stdout}\n${result.stderr}`,
    );
  }
}

function runContract(temporaryRoot: string): void {
  const sourceHome = join(temporaryRoot, 'source-home');
  const zedHome = join(temporaryRoot, 'zed-home');
  const project = join(temporaryRoot, 'project');
  const nested = join(project, 'src', 'nested');
  mkdirSync(nested, { recursive: true });
  mkdirSync(zedHome);

  write(join(project, 'package.json'), '{}\n');
  write(join(project, '.env'), `DOTENV_CANARY=${CANARIES.DOTENV_CANARY}\n`);
  write(join(project, '.envrc'), `export DIRENV_CANARY=${CANARIES.DIRENV_CANARY}\n`);
  write(join(project, 'env', '.prod.env'), `PROD_ENV_CANARY=${CANARIES.PROD_ENV_CANARY}\n`);
  const credentials = {
    '.codex/auth.json': `${JSON.stringify({ token: CANARIES.CODEX_CANARY })}\n`,
    '.aws/credentials': `[default]\naws_secret_access_key=${CANARIES.AWS_CANARY}\n`,
    '.config/gcloud/application_default_credentials.json': `${JSON.stringify({ private_key: CANARIES.GCLOUD_CANARY })}\n`,
    '.config/gh/hosts.yml': `github.com:\n  oauth_token: ${CANARIES.GH_CANARY}\n`,
    '.npmrc': `//registry.invalid/:_authToken=${CANARIES.NPM_CANARY}\n`,
  };
  for (const [relative, content] of Object.entries(credentials)) write(join(sourceHome, relative), content);

  const environment = cleanEnvironment(CLEAN_ENV_KEYS, {
    CI: '1',
    NO_COLOR: '1',
    TERM: 'xterm-256color',
    HOME: sourceHome,
    ZED_PKG_HOME: zedHome,
    INHERITED_SECRET: CANARIES.INHERITED_SECRET,
    ZED_PKG_TOKEN: CANARIES.ZED_PKG_TOKEN,
  });

  const initialEntries = readdirSync(project);
  const canonical = managedEnvironment('develop', nested, environment);
  const alias = managedEnvironment('dev', nested, environment);
  if (!alias.stdoutBytes.equals(canonical.stdoutBytes) || !alias.stderrBytes.equals(canonical.stderrBytes)) {
    throw new Error('`zed dev` and `zed develop` produced different output');
  }
  if (canonical.values.ZED_DEV !== '1') throw new Error(`ZED_DEV is not active: ${canonical.stdout}`);
  assertProjectRoot(canonical.values, project);
  noCanaries(canonical.stdout + canonical.stderr, '--print-env');
  if (canonical.stdout.includes(sourceHome) || canonical.stdout.includes(zed)) {
    throw new Error('managed JSON leaked source-home or candidate-checkout paths');
  }
  completed.push(
    'canonical-alias-byte-equivalence',
    'nested-project-root-selection',
    'managed-overlay-secret-redaction',
  );

  const routed = managedEnvironment('dev', nested, environment, {
    global: ['--registry=http://127.0.0.1:9', `--home=${join(temporaryRoot, 'explicit-zed-home')}`],
  });
  assertProjectRoot(routed.values, project);
  noCanaries(routed.stdout + routed.stderr, 'global-option routing');
  completed.push('global-options-before-alias');

  const isolated = managedEnvironment('dev', nested, environment, { extra: ['--isolated-home'] });
  const isolatedHome = join(realpathSync(project), '.zed', 'dev', 'home');
  if (!statSync(isolatedHome, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('isolated HOME was not created');
  }
  if (realpathSync(isolated.values.HOME ?? '') !== realpathSync(isolatedHome)) {
    throw new Error(`isolated HOME mismatch: actual=${isolated.values.HOME}, expected=${isolatedHome}`);
  }
  for (const relative of Object.keys(credentials)) {
    if (existsSync(join(isolatedHome, relative))) {
      throw new Error(`credential was copied into isolated HOME: ${relative}`);
    }
  }
  noCanaries(isolated.stdout + isolated.stderr, 'isolated HOME');
  completed.push('isolated-home-does-not-copy-credentials');

  const unexpected = readdirSync(project).filter((name) => name !== '.zed' && !initialEntries.includes(name));
  if (unexpected.length > 0) {
    throw new Error(`--no-install created unexpected project entries: ${unexpected.join(', ')}`);
  }
  completed.push('bounded-no-install-write-set');

  for (const [name, shell] of Object.entries(shells)) {
    const marker = `${name}-clean-room-ok`;
    const result = expectMarker(
      marker,
      ['dev', ...BARE, '--shell', shell, '-c', shellAssertion(marker)],
      nested,
      environment,
    );
    noCanaries(result.stdout + result.stderr, `${basename(shell)} command`);
    completed.push(`real-${name}-command`);
  }

  const dotenvCheck = nodeCommand(
    'for(const name of ["DOTENV_CANARY","DIRENV_CANARY","PROD_ENV_CANARY"])assert.ok(!(name in process.env),name)',
    'dotenv-boundary-ok',
  );
  expectMarker('dotenv-boundary-ok', ['dev', ...BARE, '--shell', bash, '-c', dotenvCheck], nested, environment);
  completed.push('no-implicit-dotenv-or-direnv');

  expectMarker('flags2env-env-ok', ['dev'], nested, {
    ...environment,
    ZED_DEV_COMMAND: shellAssertion('flags2env-env-ok'),
    ZED_DEV_SHELL: bash,
    ZED_DEV_NIX: 'never',
    ZED_DEV_NO_INSTALL: 'yes',
    ZED_DEV_PYTHON_VENV: 'never',
  });
  completed.push('flags2env-environment-only');

  expectMarker(
    'cli-precedence-ok',
    ['dev', ...BARE, '--shell', bash, '-c', shellAssertion('cli-precedence-ok')],
    nested,
    { ...environment, ZED_DEV_NIX: 'required' },
  );
  completed.push('cli-over-environment-precedence');

  const pythonProject = join(temporaryRoot, 'python-project');
  mkdirSync(join(pythonProject, 'nested'), { recursive: true });
  write(join(pythonProject, 'pyproject.toml'), "[project]\nname = 'clean-room-python'\nversion = '0.0.0'\n");
  const venvProgram =
    'import os, pathlib, sys; ' +
    "expected=pathlib.Path(os.environ['VIRTUAL_ENV']).resolve(); " +
    'assert expected == pathlib.Path(sys.prefix).resolve(); ' +
    "assert expected == pathlib.Path(os.environ['ZED_DEV_PROJECT_ROOT'], '.custom/venv').resolve(); " +
    "print('python-venv-ok')";
  expectMarker(
    'python-venv-ok',
    [
      'dev',
      '--no-install',
      '--nix',
      'never',
      '--python-venv',
      'required',
      '--python',
      python,
      '--venv',
      '.custom/venv',
      '--shell',
      bash,
      '-c',
      `python -c ${shellQuote(venvProgram)}`,
    ],
    join(pythonProject, 'nested'),
    environment,
    120,
  );
  if (!existsSync(join(pythonProject, '.custom', 'venv'))) {
    throw new Error('custom Python virtual environment was not created');
  }
  completed.push('custom-project-python-venv');

  const nixProject = join(temporaryRoot, 'nix-project');
  write(join(nixProject, '.nix', 'flake.nix'), '{}\n');
  write(join(nixProject, 'package.json'), '{}\n');
  expectMarker(
    'nix-recursion-guard-ok',
    [
      'dev',
      '--no-install',
      '--nix',
      'required',
      '--python-venv',
      'never',
      '--shell',
      bash,
      '-c',
      shellAssertion('nix-recursion-guard-ok'),
    ],
    nixProject,
    { ...environment, IN_NIX_SHELL: 'impure' },
  );
  completed.push('already-inside-nix-recursion-guard');

  const unchecked = { cwd: project, environment, check: false, timeoutSeconds: 90 };
  const exited = run([zed, 'dev', ...BARE, '--shell', bash, '-c', 'exit 37'], unchecked);
  if (exited.status !== 37) throw new Error(`child exit code was not propagated: ${exited.status}`);
  completed.push('child-exit-code-propagation');

  const missing = run([zed, 'dev', ...BARE, '--shell', join(temporaryRoot, 'missing-shell'), '-c', 'true'], unchecked);
  if (missing.status === 0 || !missing.stderr.includes('starting development shell')) {
    throw new Error(`missing shell diagnostic drifted: ${missing.stderr}`);
  }
  noCanaries(missing.stdout + missing.stderr, 'missing-shell diagnostic');
  completed.push('missing-shell-diagnostic');

  const redirected = run([zed, 'dev', ...BARE, '--shell', bash], unchecked);
  if (redirected.status === 0 || !redirected.stderr.includes('needs a real terminal')) {
    throw new Error(`redirected interactive diagnostic drifted: ${redirected.stderr}`);
  }
  completed.push('redirected-interactive-rejected');

  executePtyCase(project, environment, temporaryRoot);
  completed.push('real-pty-entry');

  const report = {
    schema: 'zed-develop-clean-room/v1',
    candidate_sha: candidateSha,
    interfaces_sha: interfacesSha,
    platform: process.platform,
    node: process.version,
    python: run([python, '--version'], { cwd: temporaryRoot, environment }).stdout.trim().replace(/^Python /, ''),
    shells,
    managed_environment_sha256: createHash('sha256').update(canonical.stdoutBytes).digest('hex'),
    managed_keys: Object.keys(canonical.values).sort(),
    assertions: completed,
    assertion_count: completed.length,
    credential_canaries_retained: false,
    external_registry_required: false,
  };
  write(join(artifactDir, 'zed-develop-clean-room.json'), `${sortedJson(report, 2)}\n`);
}

const temporaryRoot = realpathSync(mkdtempSync(join(tmpdir(), 'zed-develop-clean-room-')));
try {
  runContract(temporaryRoot);
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
console.log(`zed develop clean-room contract passed: ${completed.length} assertions`);
