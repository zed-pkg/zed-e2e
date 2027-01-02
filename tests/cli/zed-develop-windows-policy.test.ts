import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
// A Windows checkout can have CRLF line endings.
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r\n', '\n');

const workflow = read('.github/workflows/zed-develop-windows-clean-room.yml');
const suite = read('tests/cli/zed-develop-windows-clean-room.ts');
const flags2envPin = read('scripts/flags2env-pin.ts');
const FULL_SHA = /^[0-9a-f]{40}$/;

function assertContains(text: string, ...required: string[]): void {
  for (const fragment of required) assert.ok(text.includes(fragment), `missing: ${fragment}`);
}

function assertLacks(text: string, ...forbidden: string[]): void {
  for (const fragment of forbidden) assert.ok(!text.includes(fragment), `forbidden: ${fragment}`);
}

test('review, main, schedule and manual triggers are fail-closed', () => {
  assertContains(workflow, 'pull_request:', 'push:', 'branches: [main]', 'schedule:', 'workflow_dispatch:');
  assertLacks(workflow, 'pull_request_target:');
});

test('workflow uses an explicit Windows runner and timeout', () => {
  assert.match(workflow, /^\s{4}runs-on:\s*windows-2022\s*$/m);
  assert.match(workflow, /^\s{4}timeout-minutes:\s*40\s*$/m);
  assertLacks(workflow, 'windows-latest');
});

test('workflow is read-only and has no secret channel', () => {
  assert.match(workflow, /^permissions:\s*$\n\s{2}contents:\s*read\s*$/m);
  assert.doesNotMatch(workflow, /^\s+[A-Za-z0-9_-]+:\s*write\s*$/m);
  assertLacks(workflow, '${{ secrets.', 'secrets: inherit', 'persist-credentials: true', 'id-token: write');
});

test('all remote actions are immutable', () => {
  const calls = [...workflow.matchAll(/^\s*(?:-\s+)?uses:\s*([^\s@]+)@([^\s#]+)/gm)];
  assert.ok(calls.length >= 4);
  for (const [, action, revision] of calls) assert.match(revision!, FULL_SHA, action);
});

test('CLI and interface are pinned and the flags contract is derived', () => {
  const pins = [...workflow.matchAll(/^\s{2}(ZED_CLI_SHA|ZED_INTERFACES_SHA):\s*([0-9a-f]+)\s*$/gm)];
  assert.deepEqual(pins.map(([, name]) => name).sort(), ['ZED_CLI_SHA', 'ZED_INTERFACES_SHA']);
  for (const [, name, revision] of pins) assert.match(revision!, FULL_SHA, name);
  assert.doesNotMatch(workflow, /^\s{2}FLAGS2ENV_SHA:\s*[0-9a-f]{40}\s*$/m);
  assertContains(
    workflow,
    'ref: ${{ env.ZED_CLI_SHA }}',
    'ref: ${{ env.ZED_INTERFACES_SHA }}',
    `$expectedInterface = 'rev = "' + $env:ZED_INTERFACES_SHA + '"'`,
    '$cargo.Contains($expectedInterface)',
    'node zed-e2e/scripts/flags2env-pin.ts zed-cli/Cargo.toml --json',
    '$flags2envSource',
    '$flags2envRevision',
    '$env:GITHUB_ENV',
    '"flags2env_commit=$flags2envRevision"',
    '--flags2env-sha "$env:FLAGS2ENV_SHA"',
  );
  assertContains(flags2envPin, '.flags2env', "startsWith('https://github.com/')", '/^[0-9a-f]{40}$/.test(revision)');
  assertLacks(workflow, '$expectedFlags =', '$cargo.Contains($expectedFlags)');
});

test('rust toolchain is derived from the exact CLI candidate', () => {
  assertContains(
    workflow,
    'node zed-e2e/scripts/rust-toolchain.ts channel zed-cli/rust-toolchain.toml',
    'rustup toolchain install $toolchain --profile minimal',
    'rustup default $toolchain',
    'ZED_RUST_TOOLCHAIN=$toolchain',
    '"rust_toolchain=$env:ZED_RUST_TOOLCHAIN"',
    '^[0-9]+\\.[0-9]+\\.[0-9]+$',
  );
  assertLacks(workflow, 'toolchain: stable');
});

test('workflow builds the real locked Windows candidate', () => {
  assertContains(
    workflow,
    'cargo build',
    '--locked',
    '--bin zed',
    'target\\debug\\zed.exe',
    'node zed-e2e/tests/cli/zed-develop-windows-clean-room.ts',
    'node --test zed-e2e/tests/cli/zed-develop-windows-policy.test.ts',
  );
});

test('source cleanliness is proved without cleanup masking', () => {
  assertContains(
    workflow,
    'Prove all source checkouts remained clean',
    'status --porcelain=v1 --untracked-files=all',
    'npm ci --prefix zed-e2e --omit=dev --ignore-scripts',
  );
  assertLacks(workflow, 'npm install', 'git clean', 'git reset', 'Remove-Item -Recurse');
});

test('evidence is short-lived and runner-temporary', () => {
  assert.match(workflow, /Upload non-secret Windows acceptance evidence.*?if:\s*always\(\)/s);
  const retention = /^\s+retention-days:\s*(\d+)\s*$/m.exec(workflow);
  assert.ok(retention && Number(retention[1]) <= 7);
  assertContains(workflow, '${{ runner.temp }}\\zed-develop-windows', 'if-no-files-found: error');
});

test('suite covers shells, profiles, venv and failure boundaries', () => {
  assertContains(
    suite,
    'powershell-profile-fixture-active',
    'powershell-no-profile-command',
    'powershell-child-exit-propagation',
    'cmd-managed-environment',
    'cmd-child-exit-propagation',
    'default-comspec-command',
    'windows-project-python-venv',
    'isolated-home-and-userprofile-no-credential-copy',
    'invalid-enum-diagnostic',
    'conflicting-mode-diagnostic',
    'redirected-interactive-rejected',
    '-NoProfile',
    'Scripts',
  );
});

test('cmd contract uses a project-root relative call and errorlevel', () => {
  assertContains(
    suite,
    'const projectRoot = owningProjectRoot(cwd);',
    'write(join(projectRoot, name)',
    "batch('zed-develop-cmd-contract.cmd'",
    "batch('zed-develop-cmd-launcher.cmd'",
    "'call zed-develop-cmd-contract.cmd'",
    'set "zed_contract_exit=%errorlevel%"',
    'exit /b %zed_contract_exit%',
    "return 'call zed-develop-cmd-launcher.cmd';",
  );
});

test('every declared canary is checked and not retained', () => {
  for (const canary of [
    'INHERITED_SECRET',
    'ZED_PKG_TOKEN',
    'DOTENV_CANARY',
    'DIRENV_CANARY',
    'PROD_ENV_CANARY',
    'PROFILE_CANARY',
    'CODEX_CANARY',
    'AWS_CANARY',
    'GCLOUD_CANARY',
    'GH_CANARY',
    'NPM_CANARY',
  ]) {
    const value = new RegExp(`^  ${canary}: '(windows-clean-room-[a-z-]+)',$`, 'm').exec(suite)?.[1];
    assert.ok(value, `missing canary: ${canary}`);
    assertContains(suite, `CANARIES.${canary}`);
    // The workflow scans the retained evidence for the same values.
    assertContains(workflow, `'${value}'`);
  }
  assertContains(
    suite,
    'assertNoCanaries',
    'credential_canaries_retained: false',
    'temporary_home_retained: false',
    'external_registry_required: false',
  );
});
