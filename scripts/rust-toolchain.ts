#!/usr/bin/env node
// Prints one value of a rust-toolchain.toml for a workflow step.
//
//   node scripts/rust-toolchain.ts channel    path/to/rust-toolchain.toml
//   node scripts/rust-toolchain.ts components path/to/rust-toolchain.toml   (one per line)
import { readToml, tableOrEmpty } from './lib/toml.ts';

function fail(message: string): never {
  console.error(`rust toolchain: ${message}`);
  process.exit(1);
}

const [field, path] = process.argv.slice(2);
if ((field !== 'channel' && field !== 'components') || !path) {
  console.error('usage: rust-toolchain.ts channel|components RUST_TOOLCHAIN_TOML');
  process.exit(2);
}

const toolchain = tableOrEmpty(readToml(path).toolchain);
if (field === 'channel') {
  const { channel } = toolchain;
  if (typeof channel !== 'string' || !channel.trim()) fail(`${path} must declare toolchain.channel`);
  console.log(channel.trim());
} else {
  const components = toolchain.components ?? [];
  if (!Array.isArray(components) || !components.every((item) => typeof item === 'string')) {
    fail(`${path} toolchain.components must be an array of strings`);
  }
  for (const component of components) console.log(component);
}
