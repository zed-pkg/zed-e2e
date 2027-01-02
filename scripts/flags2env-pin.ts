#!/usr/bin/env node
// Prints the exact flags2env Git pin that a zed-cli Cargo.toml declares.
//
//   node scripts/flags2env-pin.ts path/to/Cargo.toml          -> "<source> <revision>"
//   node scripts/flags2env-pin.ts path/to/Cargo.toml --json   -> {"source":...,"revision":...}
import { isTable, readToml, tableOrEmpty } from './lib/toml.ts';

function fail(message: string): never {
  console.error(`flags2env pin: ${message}`);
  process.exit(1);
}

const [path, format] = process.argv.slice(2);
if (!path || (format !== undefined && format !== '--json')) {
  console.error('usage: flags2env-pin.ts CARGO_TOML [--json]');
  process.exit(2);
}

const dependency = tableOrEmpty(readToml(path).dependencies).flags2env;
if (!isTable(dependency)) fail('zed-cli Cargo.toml must declare flags2env as an exact Git dependency');
const { git: source, rev: revision } = dependency;
if (typeof source !== 'string' || !source.startsWith('https://github.com/')) {
  fail('flags2env Git source must be an explicit GitHub repository URL');
}
if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision)) {
  fail('flags2env revision must be a full lowercase commit SHA');
}
console.log(format === '--json' ? JSON.stringify({ source, revision }) : `${source} ${revision}`);
