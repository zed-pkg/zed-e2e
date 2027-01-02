#!/usr/bin/env node
// Validate the Zed CLI/flags-2-env contract and every tracked TOML file.
//
// This checker treats the tagged E2E workflow, the selected zed-cli checkout,
// and the selected flags-2-env checkout as one reviewed toolchain tuple. A
// mismatch stops admission instead of silently testing one parser while the CLI
// links another.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { isTable, readToml, readUtf8, show, type Table } from './lib/toml.ts';

const SHA40 = /^[0-9a-f]{40}$/;
const CANONICAL_FLAGS_GIT = 'https://github.com/flags-2-env/flags-2-env.git';
const CANONICAL_FLAGS_CHECKOUT = 'repository: flags-2-env/flags-2-env';
const LEGACY_FLAGS_FRAGMENT = 'github.com/oresoftware/flags-2-env';
const TOML_SUFFIXES = ['.toml', '.toml.example'];
const EXPECTED_FLAG_SPECS = [
  '.cli-flags.toml',
  '.dev-cli-flags.toml',
  '.fetch-cli-flags.toml',
  '.nix-interop-cli-flags.toml',
  '.task-cli-flags.toml',
  '.tool-cli-flags.toml',
];
const EXPECTED_PUBLIC_BINS = ['zed', 'zed-git-install', 'zed-gitops'];
const PRIVATE_CARGO_BINS = ['zed-binary'];

function fail(message: string): never {
  console.error(`zed toolchain TOML audit: ${message}`);
  process.exit(1);
}

function git(root: string, ...args: string[]): string {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const { stdout, stderr, message } = error as Error & { stdout?: string; stderr?: string };
    fail(`git ${args.join(' ')} failed in ${root}: ${`${stdout ?? ''}${stderr ?? ''}`.trim() || message}`);
  }
}

function gitHead(root: string): string {
  const value = git(root, 'rev-parse', 'HEAD').trim();
  if (!SHA40.test(value)) fail(`${root} HEAD is not an immutable 40-character SHA: ${show(value)}`);
  return value;
}

/** Every tracked TOML file of a checkout, by its path relative to the root. */
function parseTomlTree(root: string): Map<string, Table> {
  const parsed = new Map<string, Table>();
  const paths = git(root, 'ls-files', '-z')
    .split('\0')
    .filter((path) => TOML_SUFFIXES.some((suffix) => path.endsWith(suffix)))
    .sort();
  for (const relative of paths) {
    const path = join(root, relative);
    try {
      parsed.set(relative, readToml(path));
    } catch (error) {
      fail(`invalid tracked TOML ${path}: ${(error as Error).message}`);
    }
    if (readUtf8(path).toLowerCase().includes(LEGACY_FLAGS_FRAGMENT)) {
      fail(`legacy flags-2-env repository authority remains in ${path}`);
    }
  }
  return parsed;
}

function workflowInputDefault(workflowText: string, name: string): string {
  const lines = workflowText.split(/\r\n|\r|\n/);
  const marker = `      ${name}:`;
  const start = lines.indexOf(marker);
  if (start < 0 || lines.lastIndexOf(marker) !== start) {
    fail(`expected exactly one workflow_dispatch input named ${show(name)}`);
  }
  for (const line of lines.slice(start + 1)) {
    if (line && !line.startsWith('        ')) break;
    const stripped = line.trim();
    if (stripped.startsWith('default:')) {
      const value = stripped.slice('default:'.length).trim().replace(/^["']+|["']+$/g, '');
      if (!SHA40.test(value)) fail(`workflow default ${name} must be an immutable SHA, got ${show(value)}`);
      return value;
    }
  }
  fail(`workflow input ${show(name)} has no immutable default`);
}

function options() {
  try {
    const { values } = parseArgs({
      options: {
        'zed-cli-root': { type: 'string' },
        'flags-root': { type: 'string' },
        workflow: { type: 'string' },
        // Require the checked-out SHAs to equal the workflow_dispatch defaults.
        'require-default-checkouts': { type: 'boolean', default: false },
      },
    });
    const { 'zed-cli-root': zedCliRoot, 'flags-root': flagsRoot, workflow } = values;
    if (!zedCliRoot || !flagsRoot || !workflow) {
      throw new Error('--zed-cli-root, --flags-root and --workflow are required');
    }
    return {
      zedRoot: realpathSync(zedCliRoot),
      flagsRoot: realpathSync(flagsRoot),
      workflow: realpathSync(workflow),
      requireDefaultCheckouts: values['require-default-checkouts'],
    };
  } catch (error) {
    console.error(`check-zed-toolchain-toml.ts: ${(error as Error).message}`);
    process.exit(2);
  }
}

const { zedRoot, flagsRoot, workflow, requireDefaultCheckouts } = options();

const zedHead = gitHead(zedRoot);
const flagsHead = gitHead(flagsRoot);
const zedToml = parseTomlTree(zedRoot);
const e2eToml = parseTomlTree(dirname(dirname(dirname(workflow))));

const cargo = zedToml.get('Cargo.toml');
if (!cargo) fail('tracked zed-cli/Cargo.toml was not parsed');
const cargoPackage = cargo.package;
if (!isTable(cargoPackage)) fail('zed-cli/Cargo.toml has no [package] table');
const { name: cliName, version: cliVersion } = cargoPackage;
if (typeof cliName !== 'string' || !cliName) {
  fail(`zed-cli/Cargo.toml package.name must be a non-empty string, got ${show(cliName)}`);
}
if (typeof cliVersion !== 'string' || !cliVersion) {
  fail(`zed-cli/Cargo.toml package.version must be a non-empty string, got ${show(cliVersion)}`);
}

const cargoBins = new Set(
  (Array.isArray(cargo.bin) ? cargo.bin : [])
    .map((entry) => (isTable(entry) ? entry.name : undefined))
    .filter((name) => typeof name === 'string'),
);
const missingCargoBins = [...EXPECTED_PUBLIC_BINS, ...PRIVATE_CARGO_BINS].filter((name) => !cargoBins.has(name)).sort();
if (missingCargoBins.length > 0) {
  fail(`zed-cli/Cargo.toml is missing reviewed binary targets: ${missingCargoBins.join(', ')}`);
}

const zedManifest = zedToml.get('.zpkg.toml');
if (!zedManifest) fail('tracked zed-cli/.zpkg.toml was not parsed');
const zedPackage = zedManifest.package;
if (!isTable(zedPackage)) fail('zed-cli/.zpkg.toml has no [package] table');
const { name: zedName, version: zedVersion } = zedPackage;
if (zedName !== cliName) {
  fail(
    'zed-cli package identity disagrees between .zpkg.toml and Cargo.toml: ' + `${show(zedName)} != ${show(cliName)}`,
  );
}
if (zedVersion !== cliVersion) {
  fail(
    'zed-cli package version disagrees between .zpkg.toml and Cargo.toml: ' +
      `${show(zedVersion)} != ${show(cliVersion)}`,
  );
}
if (Object.hasOwn(zedManifest, 'cli')) fail('zed-cli/.zpkg.toml must not contain the unsupported [cli] table');

const zedBins = zedManifest.bin;
if (!isTable(zedBins)) fail('zed-cli/.zpkg.toml has no [bin] table');
const missingPublicBins = EXPECTED_PUBLIC_BINS.filter((name) => !Object.hasOwn(zedBins, name));
if (missingPublicBins.length > 0) {
  fail(`zed-cli/.zpkg.toml is missing reviewed public binaries: ${missingPublicBins.join(', ')}`);
}
const privateLeaks = PRIVATE_CARGO_BINS.filter((name) => Object.hasOwn(zedBins, name));
if (privateLeaks.length > 0) {
  fail(`zed-cli/.zpkg.toml must keep private Cargo binaries out of [bin]: ${privateLeaks.join(', ')}`);
}
const publicBins = Object.keys(zedBins).sort();
const unexpectedPublicBins = publicBins.filter((name) => !cargoBins.has(name));
if (unexpectedPublicBins.length > 0) {
  fail(`zed-cli/.zpkg.toml publishes binaries not declared by Cargo.toml: ${unexpectedPublicBins.join(', ')}`);
}

const zedBuild = zedManifest.build;
if (!isTable(zedBuild)) fail('zed-cli/.zpkg.toml has no [build] table');
const { outputs } = zedBuild;
if (!Array.isArray(outputs) || !outputs.every((value) => typeof value === 'string')) {
  fail('zed-cli/.zpkg.toml build.outputs must be an array of strings');
}
for (const name of publicBins) {
  const expectedTarget = `target/release/${name}`;
  if (zedBins[name] !== expectedTarget) fail(`zed-cli/.zpkg.toml [bin].${name} must map to ${expectedTarget}`);
  if (!outputs.includes(expectedTarget)) {
    fail(`zed-cli/.zpkg.toml build.outputs must retain public binary ${expectedTarget}`);
  }
}
const leakedPrivateOutputs = PRIVATE_CARGO_BINS.map((name) => `target/release/${name}`).filter((target) =>
  outputs.includes(target),
);
if (leakedPrivateOutputs.length > 0) {
  fail(`zed-cli/.zpkg.toml must keep private Cargo binaries out of build.outputs: ${leakedPrivateOutputs.join(', ')}`);
}

const e2eManifest = e2eToml.get('.zpkg.toml');
if (!e2eManifest) fail('tracked zed-e2e/.zpkg.toml was not parsed');
const e2eDependencies = e2eManifest.dependencies;
if (!isTable(e2eDependencies)) fail('zed-e2e/.zpkg.toml has no [dependencies] table');
const expectedCliRequirement = `^${cliVersion}`;
const actualCliRequirement = e2eDependencies['zed-pkg/zed-cli'];
if (actualCliRequirement !== expectedCliRequirement) {
  fail(
    'zed-e2e/.zpkg.toml must consume the audited zed-cli package line: ' +
      `${show(actualCliRequirement)} != ${show(expectedCliRequirement)}`,
  );
}

const cargoDependencies = cargo.dependencies;
if (!isTable(cargoDependencies)) fail('zed-cli/Cargo.toml has no [dependencies] table');
const dependency = cargoDependencies.flags2env;
if (!isTable(dependency)) fail('zed-cli/Cargo.toml must declare flags2env as a pinned git dependency table');
if (dependency.git !== CANONICAL_FLAGS_GIT) {
  fail(`flags2env git authority must be ${CANONICAL_FLAGS_GIT}, got ${show(dependency.git)}`);
}
if (typeof dependency.rev !== 'string' || !SHA40.test(dependency.rev)) {
  fail(`flags2env dependency revision is not an immutable SHA: ${show(dependency.rev)}`);
}
if (dependency.rev !== flagsHead) {
  fail(`selected flags-2-env checkout does not match zed-cli/Cargo.toml: ${flagsHead} != ${dependency.rev}`);
}

const workflowText = readUtf8(workflow);
if (!workflowText.includes(CANONICAL_FLAGS_CHECKOUT)) {
  fail('tagged workflow does not check out flags-2-env/flags-2-env');
}
if (workflowText.includes('repository: ORESoftware/flags-2-env')) {
  fail('tagged workflow still names the legacy flags-2-env repository owner');
}
const defaultZed = workflowInputDefault(workflowText, 'zed_cli_ref');
const defaultFlags = workflowInputDefault(workflowText, 'flags_2_env_ref');

if (requireDefaultCheckouts) {
  if (defaultZed !== zedHead) {
    fail(`default zed_cli_ref does not match the audited checkout: ${defaultZed} != ${zedHead}`);
  }
  if (defaultFlags !== flagsHead) {
    fail(`default flags_2_env_ref does not match the audited checkout: ${defaultFlags} != ${flagsHead}`);
  }
}

const rootSpecs = [...zedToml.keys()].filter(
  (path) => !path.includes('/') && (path === '.cli-flags.toml' || path.endsWith('-cli-flags.toml')),
);
const missingSpecs = EXPECTED_FLAG_SPECS.filter((name) => !rootSpecs.includes(name));
if (missingSpecs.length > 0) fail(`missing expected root CLI flag contracts: ${missingSpecs.join(', ')}`);

for (const name of EXPECTED_FLAG_SPECS) {
  const contract = zedToml.get(name);
  if (!contract) fail(`root CLI flag contract was not parsed: ${name}`);
  const { env, parse } = contract;
  if (!isTable(env) || env.dotenv !== false || !Array.isArray(env.files) || env.files.length > 0) {
    fail(
      `${name} must declare [env] dotenv = false and files = [] so both the pinned ` +
        'legacy-compatible parser and current flags2env disable caller dotenv loading',
    );
  }
  if (!isTable(parse) || parse.allow_unknown !== false) {
    fail(`${name} must remain fail closed with parse.allow_unknown = false`);
  }
}

console.log(
  'zed toolchain TOML audit passed: ' +
    `zed=${zedHead}, flags2env=${flagsHead}, zed_cli_package=${zedName}@${zedVersion}, ` +
    `zed_cli_requirement=${actualCliRequirement}, public_bins=${publicBins.length}, ` +
    `private_cargo_bins=${PRIVATE_CARGO_BINS.length}, zed_toml=${zedToml.size}, ` +
    `e2e_toml=${e2eToml.size}, flag_specs=${rootSpecs.length}, dotenv=disabled`,
);
