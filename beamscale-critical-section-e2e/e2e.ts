#!/usr/bin/env node
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { sortedJson } from '../scripts/lib/sorted-json.ts';

const BASE = 'http://127.0.0.1:8081';
const HEADERS = { Authorization: 'Bearer e2e-token', 'Content-Type': 'application/json' };
const DEPLOYMENT = 'critical-orders';

// The responses are untyped JSON; every field that matters is asserted below.
type Json = any;

async function post(path: string, body: unknown, expected = 200): Promise<Json> {
  const response = await fetch(BASE + path, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = JSON.parse((await response.text()) || '{}');
  assert.equal(response.status, expected, `POST ${path}: ${JSON.stringify(payload)}`);
  return payload;
}

const section = (operation: string, body: unknown, expected?: number): Promise<Json> =>
  post(`/v1/critical-sections/${DEPLOYMENT}/${operation}`, body, expected);

/** One request and one response on the guest-control socket, each with a 4-byte length prefix. */
function guestControl(payload: unknown): Promise<Json> {
  return new Promise((resolve, reject) => {
    const raw = Buffer.from(JSON.stringify(payload));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(raw.length);
    let received = Buffer.alloc(0);

    const socket = connect({ host: '127.0.0.1', port: 9101 }, () => socket.write(Buffer.concat([header, raw])));
    socket.setTimeout(5000, () => socket.destroy(new Error('guest-control socket timed out')));
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('guest-control socket closed early')));
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 4) return;
      const end = 4 + received.readUInt32BE(0);
      if (received.length < end) return;
      try {
        resolve(JSON.parse(received.subarray(4, end).toString('utf8')));
      } catch (error) {
        reject(error);
      }
      socket.destroy();
    });
  });
}

const checks: Record<string, unknown>[] = [];

const deployment = await post(
  '/v1/critical-sections/deployments',
  {
    deployment_id: DEPLOYMENT,
    tenant_id: 'acme',
    namespace: 'orders',
    language: 'gleam',
    build_sha256: 'a'.repeat(64),
    tenancy_class: 'tenant_dedicated',
  },
  201,
);
assert.equal(deployment.tenant_id, 'acme');
assert.equal(deployment.execution_class, 'durable_actor');
assert.equal(deployment.isolation_class, 'firecracker');
assert.ok(deployment.runtime_epoch >= 1);
checks.push({ name: 'deployment', status: 201, runtime_epoch: deployment.runtime_epoch });

const first = await section('acquire', { key: 'cart-42', holder: 'worker-a', lease_ms: 10000 });
assert.equal(first.ok, true);
const firstToken = first.token;
assert.equal(firstToken.runtime_epoch, deployment.runtime_epoch);
assert.ok(firstToken.owner_epoch >= 1);
assert.equal(firstToken.sequence, 1);
checks.push({ name: 'first_acquire', token: firstToken });

const busy = await section('acquire', { key: 'cart-42', holder: 'worker-b', lease_ms: 10000 }, 409);
assert.equal(busy.ok, false);
assert.equal(busy.error_code, 'busy');
checks.push({ name: 'mutual_exclusion', status: 409, error_code: busy.error_code });

const renewed = await section('renew', { key: 'cart-42', holder: 'worker-a', lease_ms: 10000, token: firstToken });
assert.equal(renewed.ok, true);
assert.deepEqual(renewed.token, firstToken);
checks.push({ name: 'holder_renew', token: renewed.token });

const stale = await section('release', { key: 'cart-42', holder: 'worker-b', token: firstToken }, 409);
assert.equal(stale.ok, false);
assert.equal(stale.error_code, 'stale_or_not_owner');
checks.push({ name: 'stale_release_rejected', status: 409 });

const released = await section('release', { key: 'cart-42', holder: 'worker-a', token: firstToken });
assert.equal(released.ok, true);

const second = await section('acquire', { key: 'cart-42', holder: 'worker-b', lease_ms: 10000 });
const secondToken = second.token;
assert.equal(secondToken.runtime_epoch, firstToken.runtime_epoch);
assert.equal(secondToken.owner_epoch, firstToken.owner_epoch);
assert.ok(secondToken.sequence > firstToken.sequence);
checks.push({ name: 'fence_monotonic_after_release', token: secondToken });

const short = await section('acquire', { key: 'expiring-key', holder: 'worker-a', lease_ms: 100 });
await sleep(250);
const afterExpiry = await section('acquire', { key: 'expiring-key', holder: 'worker-b', lease_ms: 1000 });
assert.ok(afterExpiry.token.sequence > short.token.sequence);
checks.push({ name: 'expiry_reacquire', before: short.token, after: afterExpiry.token });

const crossTenant = await guestControl({
  op: 'critical_section',
  operation: 'acquire',
  tenant_id: 'other-tenant',
  namespace: 'orders',
  object_key: 'cross-tenant-key',
  runtime_epoch: deployment.runtime_epoch,
  holder: 'intruder',
  lease_ms: 1000,
});
assert.equal(crossTenant.ok, false);
assert.equal(crossTenant.error_code, 'runtime_error');
assert.ok('error_etf_base64' in crossTenant);
checks.push({ name: 'tenant_vm_binding', error_code: crossTenant.error_code });

const forbidden = await post(
  '/v1/critical-sections/deployments',
  {
    deployment_id: 'other-tenant-deployment',
    tenant_id: 'other-tenant',
    namespace: 'orders',
    language: 'erlang',
    build_sha256: 'b'.repeat(64),
    tenancy_class: 'tenant_dedicated',
  },
  403,
);
checks.push({ name: 'api_tenant_authorization', status: 403, error: forbidden.error ?? null });

const proof = sortedJson(
  {
    checks,
    result: 'PASS',
    scope: {
      real: [
        'bmscl-api-server critical-section routes',
        'runtime-control HMAC request signing and verification',
        'bmscl-runtime-host HTTP critical-section admission',
        'packet-4 guest-control transport',
        'bmscl_guest_control',
        'bmscl_critical_section_registry',
        'bmscl_critical_section_actor',
        'ores-compose orchestration',
      ],
      mocked: ['Firecracker/KVM lifecycle only'],
    },
  },
  2,
);
writeFileSync(join(import.meta.dirname, 'proof.json'), `${proof}\n`);
console.log(proof);
