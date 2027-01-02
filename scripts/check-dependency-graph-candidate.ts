#!/usr/bin/env node
// Verify the immutable candidate checkouts and dependency edges of the
// dependency-graph E2E. Run from the directory that holds every checkout, with
// the revisions in the environment (see dependency-graph-candidate.yml).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { isTable, readToml, readUtf8, show } from './lib/toml.ts';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function env(name: string): string {
  return process.env[name] || fail(`${name} is not set`);
}

const candidates: Record<string, string> = {
  'zed-e2e': env('EXPECTED_E2E_HEAD'),
  'zed-interfaces': env('ZED_CLIENTS_TS_INTERFACES_REV'),
  'zed-lib-core': env('ZED_LIB_CORE_CANDIDATE'),
  'zed-api-server.rs': env('ZED_API_CANDIDATE'),
  'zed-web-server.rs': env('ZED_WEB_CANDIDATE'),
  'zed-cli': env('ZED_CLI_CANDIDATE'),
  'zed-clients': env('ZED_CLIENTS_CANDIDATE'),
};
for (const [repository, expected] of Object.entries(candidates)) {
  const actual = execFileSync('git', ['-C', repository, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (actual !== expected) fail(`${repository} checkout drifted: expected ${expected}, got ${actual}`);
}

// Build-graph identity is enforced at the native source/lock layer. These are
// immutable Git revisions, not package-manager requirements.
const apiPins = [
  env('ZED_API_INTERFACES_REV'),
  env('ZED_API_LIB_CORE_REV'),
  env('ORES_MIDDLEWARE_REV'),
  env('FLAGS2ENV_REV'),
  env('FIDUCIA_CLIENT_REV'),
];
const webPins = [env('ZED_WEB_INTERFACES_REV'), env('ZED_WEB_LIB_CORE_REV')];
const cliPins = [env('ZED_CLI_INTERFACES_REV'), env('ZED_CLI_LIB_CORE_REV'), env('ZED_CLI_CLIENTS_REV')];
const rustClientPins = [env('ZED_CLIENTS_RUST_INTERFACES_REV'), env('ZED_CLIENTS_RUST_LIB_CORE_REV')];
const wasmClientPins = [env('ZED_CLIENTS_RUST_INTERFACES_REV')];
const requiredPins: Record<string, string[]> = {
  'zed-lib-core/src/rust/Cargo.toml': [env('ZED_LIB_CORE_INTERFACES_REV')],
  'zed-lib-core/Cargo.lock': [env('ZED_LIB_CORE_INTERFACES_REV')],
  'zed-api-server.rs/Cargo.toml': apiPins,
  'zed-api-server.rs/Cargo.lock': apiPins,
  'zed-web-server.rs/Cargo.toml': webPins,
  'zed-web-server.rs/Cargo.lock': webPins,
  'zed-cli/Cargo.toml': cliPins,
  'zed-cli/Cargo.lock': cliPins,
  'zed-clients/.github/workflows/ci.yml': [env('ZED_CLIENTS_TS_INTERFACES_REV')],
  'zed-clients/clients/rust/Cargo.toml': rustClientPins,
  'zed-clients/clients/rust/Cargo.lock': rustClientPins,
  'zed-clients/clients/wasm/Cargo.toml': wasmClientPins,
  'zed-clients/clients/wasm/Cargo.lock': wasmClientPins,
};
for (const [filename, revisions] of Object.entries(requiredPins)) {
  const content = readUtf8(filename);
  for (const expected of revisions) {
    if (!content.includes(expected)) fail(`${filename} does not pin ${expected}`);
  }
}

// Package-composition identity is a separate authority. The E2E package
// declares deployable Zed packages; leaf Cargo dependencies such as
// flags2env/fiducia/zed-lib are intentionally not mirrored into an API package
// manifest merely to satisfy this gate.
const packageDependencies = readToml('zed-e2e/.zpkg.toml').dependencies;
if (!isTable(packageDependencies)) fail('zed-e2e/.zpkg.toml has no [dependencies] table');

const expectedPackageDependencies: Record<string, [requirement: string, repository: string]> = {
  'zed-pkg/zed-api-server': ['^0.1.0', 'zed-api-server.rs'],
  'zed-pkg/zed-cli': ['^0.3.0', 'zed-cli'],
  'zed-pkg/zed-interfaces': ['^0.1.1', 'zed-interfaces'],
  'zed-pkg/zed-web-server': ['^0.1.0', 'zed-web-server.rs'],
};

function parseVersion(value: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value.split('+', 1)[0]!.split('-', 1)[0]!);
  if (!match) fail(`unsupported package version ${show(value)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function satisfiesCaret(requirement: string, version: string): boolean {
  if (!requirement.startsWith('^')) fail(`unsupported package requirement ${show(requirement)}`);
  const [major, minor, patch] = parseVersion(requirement.slice(1));
  const [actualMajor, actualMinor, actualPatch] = parseVersion(version);
  if (actualMajor !== major) return false;
  if (major > 0) return actualMinor > minor || (actualMinor === minor && actualPatch >= patch);
  if (actualMinor !== minor) return false;
  return minor > 0 ? actualPatch >= patch : actualPatch === patch;
}

for (const [coordinate, [requirement, repository]] of Object.entries(expectedPackageDependencies)) {
  const actualRequirement = packageDependencies[coordinate];
  if (actualRequirement !== requirement) {
    fail(
      'zed-e2e/.zpkg.toml package edge drifted: ' +
        `${coordinate}=${show(actualRequirement)}, expected ${show(requirement)}`,
    );
  }
  const manifestPath = join(repository, '.zpkg.toml');
  const candidate = readToml(manifestPath).package;
  if (!isTable(candidate)) fail(`${manifestPath} has no [package] table`);
  if (`${candidate.org}/${candidate.name}` !== coordinate) {
    fail(`${manifestPath} identity drifted: ${show(candidate.org)}/${show(candidate.name)} != ${coordinate}`);
  }
  const { version } = candidate;
  if (typeof version !== 'string' || !satisfiesCaret(requirement, version)) {
    fail(`${manifestPath} version ${show(version)} does not satisfy ${coordinate} ${requirement}`);
  }
}

console.log(
  `dependency graph candidate verified: checkouts=${Object.keys(candidates).length}, ` +
    `pinned_files=${Object.keys(requiredPins).length}, packages=${Object.keys(expectedPackageDependencies).length}`,
);
