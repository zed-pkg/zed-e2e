import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

const workflow = read('.github/workflows/zed-develop-clean-room.yml');
const suite = read('tests/cli/zed-develop-clean-room.ts');
const flags2envPin = read('scripts/flags2env-pin.ts');
const FULL_SHA = /^[0-9a-f]{40}$/;

function assertContains(text: string, ...required: string[]): void {
  for (const fragment of required) assert.ok(text.includes(fragment), `missing: ${fragment}`);
}

function assertLacks(text: string, ...forbidden: string[]): void {
  for (const fragment of forbidden) assert.ok(!text.includes(fragment), `forbidden: ${fragment}`);
}

test('workflow covers review, main, schedule and manual replay', () => {
  assertContains(workflow, 'pull_request:', 'push:', 'branches: [main]', 'schedule:', 'workflow_dispatch:');
  assertLacks(workflow, 'pull_request_target:');
});

test('workflow is read-only and has no secret channel', () => {
  assert.match(workflow, /^permissions:\s*$\n\s{2}contents:\s*read\s*$/m);
  assert.doesNotMatch(workflow, /^\s+[A-Za-z0-9_-]+:\s*write\s*$/m);
  assertLacks(workflow, '${{ secrets.', 'secrets: inherit', 'persist-credentials: true', 'id-token: write');
});

test('every remote action is pinned to a full commit', () => {
  const calls = [...workflow.matchAll(/^\s*(?:-\s+)?uses:\s*([^\s@]+)@([^\s#]+)/gm)];
  assert.ok(calls.length >= 4);
  for (const [, action, revision] of calls) assert.match(revision!, FULL_SHA, action);
});

test('candidate revisions are exact and the parser revision is derived', () => {
  const pins = [...workflow.matchAll(/^\s{2}(ZED_CLI_SHA|ZED_INTERFACES_SHA):\s*([0-9a-f]+)\s*$/gm)];
  assert.deepEqual(pins.map(([, name]) => name).sort(), ['ZED_CLI_SHA', 'ZED_INTERFACES_SHA']);
  for (const [, name, revision] of pins) assert.match(revision!, FULL_SHA, name);
  assert.doesNotMatch(workflow, /^\s{2}FLAGS2ENV_SHA:\s*[0-9a-f]{40}\s*$/m);
  assertContains(
    workflow,
    'ref: ${{ env.ZED_CLI_SHA }}',
    'ref: ${{ env.ZED_INTERFACES_SHA }}',
    'ref: ${{ github.event.pull_request.head.sha || github.sha }}',
    'grep -F "rev = \\"$ZED_INTERFACES_SHA\\""',
    'node zed-e2e/scripts/flags2env-pin.ts zed-cli/Cargo.toml',
    'flags2env_source',
    'flags2env_revision',
    'flags2env_commit=%s',
  );
  assertContains(flags2envPin, '.flags2env', "startsWith('https://github.com/')", '/^[0-9a-f]{40}$/.test(revision)');
});

test('rust toolchain is derived from the exact CLI candidate', () => {
  assertContains(
    workflow,
    'node zed-e2e/scripts/rust-toolchain.ts channel zed-cli/rust-toolchain.toml',
    'rustup toolchain install "$toolchain" --profile minimal',
    'rustup default "$toolchain"',
    'ZED_RUST_TOOLCHAIN=%s',
    'rust_toolchain=%s',
    '[[ "$toolchain" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+$ ]]',
  );
  assertLacks(workflow, 'toolchain: stable');
});

test('linux and macOS matrix is explicit and bounded', () => {
  assertContains(workflow, 'ubuntu-24.04', 'macos-15', 'fail-fast: false');
  assert.match(workflow, /^\s{4}timeout-minutes:\s*40\s*$/m);
  assertContains(workflow, `if [[ "$RUNNER_OS" == 'Linux' ]]`, 'arguments+=(--expect-fish)');
});

test('workflow runs the policy test and the external suite', () => {
  assertContains(
    workflow,
    'node --test zed-e2e/tests/cli/zed-develop-clean-room-policy.test.ts',
    'node zed-e2e/tests/cli/zed-develop-clean-room.ts',
    'cargo build',
    '--locked',
  );
});

test('workflow installs only the locked runtime dependency and does not hide mutation', () => {
  assertContains(workflow, 'npm ci --prefix zed-e2e --omit=dev --ignore-scripts');
  assertLacks(workflow, 'npm install', 'rm -rf', 'git clean', 'git reset');
});

test('evidence is short-lived, non-secret and uploaded on failure', () => {
  assert.match(workflow, /Upload non-secret acceptance evidence.*?if:\s*always\(\)/s);
  assertContains(workflow, 'if-no-files-found: error', '${{ runner.temp }}/zed-develop/${{ runner.os }}/');
  const retention = /^\s+retention-days:\s*(\d+)\s*$/m.exec(workflow);
  assert.ok(retention && Number(retention[1]) <= 7);
  assertLacks(workflow.split('Upload non-secret')[1]!, '${{ github.workspace }}/');
});

test('suite contains all credential and environment canaries', () => {
  for (const canary of [
    'INHERITED_SECRET',
    'ZED_PKG_TOKEN',
    'DOTENV_CANARY',
    'DIRENV_CANARY',
    'PROD_ENV_CANARY',
    'CODEX_CANARY',
    'AWS_CANARY',
    'GCLOUD_CANARY',
    'GH_CANARY',
    'NPM_CANARY',
  ]) {
    assertContains(suite, `  ${canary}: 'clean-room-`, `CANARIES.${canary}`);
  }
  assertContains(
    suite,
    'assertNoCanaries',
    'credential_canaries_retained: false',
    'external_registry_required: false',
  );
});

test('checkout cleanliness is part of the acceptance boundary', () => {
  assertContains(
    workflow,
    'Prove source checkouts remained clean',
    'zed-e2e zed-cli zed-interfaces',
    'status --porcelain=v1 --untracked-files=all',
  );
});
