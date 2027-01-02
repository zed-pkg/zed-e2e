#!/usr/bin/env node
// Render the actual checked-out Zed/TOML tuple as TJSV instance evidence.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { sortedJson } from './lib/sorted-json.ts';
import { isTable, readToml, readUtf8, show, tableOrEmpty } from './lib/toml.ts';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function gitHead(root: string): string {
  const value = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (!/^[0-9a-f]{40}$/.test(value)) fail(`non-immutable git head: ${show(value)}`);
  return value;
}

const { values } = parseArgs({
  options: {
    'zed-cli-root': { type: 'string' },
    'e2e-root': { type: 'string' },
    output: { type: 'string' },
  },
});
const { 'zed-cli-root': zedCliRoot, 'e2e-root': e2eRootOption, output } = values;
if (!zedCliRoot || !e2eRootOption || !output) {
  console.error('usage: render-zed-toolchain-contract.ts --zed-cli-root DIR --e2e-root DIR --output FILE');
  process.exit(2);
}

const zedRoot = realpathSync(zedCliRoot);
const e2eRoot = realpathSync(e2eRootOption);
const cargo = readToml(join(zedRoot, 'Cargo.toml'));
const zpkg = readToml(join(zedRoot, '.zpkg.toml'));
const e2eZpkg = readToml(join(e2eRoot, '.zpkg.toml'));

const specs = [
  '.cli-flags.toml',
  ...readdirSync(zedRoot)
    .filter((name) => name.startsWith('.') && name.endsWith('-cli-flags.toml'))
    .sort(),
].map((name) => join(zedRoot, name));
const parsedSpecs = specs.map(readToml);

const cargoBins = new Set(
  (Array.isArray(cargo.bin) ? cargo.bin : [])
    .map((entry) => (isTable(entry) ? entry.name : undefined))
    .filter((name) => typeof name === 'string'),
);
const publicBins = Object.keys(tableOrEmpty(zpkg.bin));

const revision = tableOrEmpty(tableOrEmpty(cargo.dependencies).flags2env).rev;
if (typeof revision !== 'string') fail('Cargo.toml flags2env dependency has no immutable rev');

const contractText = [join(zedRoot, 'Cargo.toml'), ...specs].map((path) => readUtf8(path).toLowerCase()).join('\n');

const evidence = sortedJson({
  schema: 'zed.e2e/toolchain-contract/v1',
  producerRevision: gitHead(zedRoot),
  flags2envRevision: revision,
  packageName: tableOrEmpty(zpkg.package).name ?? null,
  packageVersion: tableOrEmpty(zpkg.package).version ?? null,
  packageRequirement: tableOrEmpty(e2eZpkg.dependencies)['zed-pkg/zed-cli'] ?? null,
  flagSpecsCount: specs.length,
  dotenvDisabled: parsedSpecs.every((spec) => {
    const { dotenv, files } = tableOrEmpty(spec.env);
    return dotenv === false && Array.isArray(files) && files.length === 0;
  }),
  strictUnknownOptions: parsedSpecs.every((spec) => tableOrEmpty(spec.parse).allow_unknown === false),
  publicBinCount: publicBins.length,
  privateCargoBinCount: [...cargoBins].filter((name) => !publicBins.includes(name)).length,
  legacyFlagsAuthorityPresent: contractText.includes('github.com/oresoftware/flags-2-env'),
});

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${evidence}\n`);
console.log(evidence);
