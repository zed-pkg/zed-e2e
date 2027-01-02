#!/usr/bin/env node
// The opto-sync contracts that the opto-sync workflows admit before a live run.
//
//   packages         versions and dependency edges of the three checkouts below the cwd
//   profile [DIR]    product profile and its executable test source
//   lock LOCKFILE    the certified opto-sync-clients entry of a resolved .zpkg.lock
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { isTable, readToml, tableOrEmpty, type Table } from './lib/toml.ts';

function pick(manifest: Table, ...keys: string[]): unknown {
  return keys.reduce<unknown>((value, key) => tableOrEmpty(value)[key], manifest);
}

function checkPackages(): void {
  const syncer = readToml('syncer.c/.zpkg.toml');
  const clients = readToml('opto-sync-clients/.zpkg.toml');
  const e2e = readToml('opto-sync-e2e/.zpkg.toml');

  assert.equal(pick(syncer, 'package', 'org'), 'opto-sync');
  assert.equal(pick(syncer, 'package', 'name'), 'syncer-packages');
  assert.equal(pick(syncer, 'package', 'version'), '0.2.1');
  assert.equal(pick(syncer, 'targets', 'repository', 'name'), 'syncer');
  assert.equal(pick(syncer, 'targets', 'repository', 'dir'), '.');
  assert.equal(pick(clients, 'package', 'name'), 'opto-sync-clients');
  assert.equal(pick(clients, 'package', 'version'), '0.2.0');
  assert.deepEqual(Object.keys((clients.dependencies ?? {}) as Table), [], 'opto-sync-clients must have no dependencies');
  assert.equal(pick(e2e, 'package', 'name'), 'opto-sync-e2e');
  assert.equal(pick(e2e, 'package', 'version'), '0.1.0');
  assert.equal(pick(e2e, 'dependencies', 'opto-sync/syncer'), '^0.2.1');
  assert.equal(pick(e2e, 'dependencies', 'opto-sync/opto-sync-clients'), '^0.2.0');
}

function assertIncludesAll(actual: unknown, required: string[], label: string): void {
  assert.ok(Array.isArray(actual), `${label} must be an array`);
  for (const item of required) assert.ok(actual.includes(item), `${label} is missing ${item}`);
}

function checkProfile(root: string): void {
  const profile = JSON.parse(readFileSync(join(root, 'profile.json'), 'utf8'));
  const source = readFileSync(join(root, 'product.e2e.test.mjs'), 'utf8');

  assert.equal(profile.schemaVersion, 1);
  assert.ok(process.env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY is not set');
  assert.equal(profile.repository, process.env.GITHUB_REPOSITORY);
  assert.match(profile.syncRepository, /-sync$/);
  assert.ok(Number.isInteger(profile.syncPullRequest) && profile.syncPullRequest > 0, 'syncPullRequest');
  assert.deepEqual(profile.dependency, { package: 'opto-sync/opto-sync-clients', range: '^0.2.0' });
  assert.ok(Array.isArray(profile.collections) && profile.collections.length > 0, 'collections must not be empty');
  assert.equal(new Set(profile.collections).size, profile.collections.length, 'collections must be unique');
  assertIncludesAll(profile.writeStrategies, ['queuedOptimistic', 'remoteConfirmed'], 'writeStrategies');
  assertIncludesAll(profile.persistence.web, ['indexeddb'], 'persistence.web');
  assertIncludesAll(profile.persistence.mobile, ['sqlite'], 'persistence.mobile');
  assertIncludesAll(profile.persistence.backend, ['postgres', 'supabase'], 'persistence.backend');
  assert.ok(profile.domainGuards && Object.keys(profile.domainGuards).length > 0, 'domainGuards must not be empty');
  assertIncludesAll(
    profile.requiredScenarios,
    [
      'real-browser-indexeddb-wasm',
      'durable-restart',
      'optimistic-rebase-no-flicker',
      'remote-confirmed-no-premature-view',
      'stable-mutation-id-replay',
      'stale-base-conflict',
      'tombstone-no-resurrection',
      'postgres-supabase-authority',
      'realtime-is-wake-hint',
    ],
    'requiredScenarios',
  );
  for (const token of [
    'queueMutation(',
    'protocolPushRequest(',
    'pendingMutations(',
    'reconcileIncoming(',
    'indexedDB.deleteDatabase(',
    'SYNC_STATUS.SYNCED',
  ]) {
    assert.ok(source.includes(token), `missing executable assertion path: ${token}`);
  }

  const serialized = JSON.stringify(profile).toLowerCase();
  for (const mutable of ['refs/heads/main', 'branch = "main"', 'latest']) {
    assert.ok(!serialized.includes(mutable), `profile names a mutable reference: ${mutable}`);
  }
}

function checkLock(path: string): void {
  const packages = readToml(path).package;
  const entry = (Array.isArray(packages) ? packages : []).find(
    (item) => isTable(item) && item.org === 'opto-sync' && item.name === 'opto-sync-clients',
  ) as Table | undefined;
  assert.ok(entry, `${path} has no opto-sync/opto-sync-clients package`);
  assert.match(String(entry.sha256), /^[0-9a-f]{64}$/);
  assert.ok(typeof entry.size === 'number' && entry.size > 0, 'size must be positive');
  assert.ok(entry.vcs_tag, 'vcs_tag must not be empty');
  assert.match(String(entry.vcs_commit), /^[0-9a-f]{40}$/);
  assert.ok(entry.source, 'source must not be empty');
}

const [mode, argument] = process.argv.slice(2);
if (mode === 'packages') checkPackages();
else if (mode === 'profile') checkProfile(argument ?? 'tests/opto-sync-wrapper');
else if (mode === 'lock' && argument) checkLock(argument);
else {
  console.error('usage: check-opto-sync.ts packages | profile [DIR] | lock LOCKFILE');
  process.exit(2);
}
console.log(`opto-sync ${mode} contract passed`);
