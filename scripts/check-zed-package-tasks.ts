#!/usr/bin/env node
// Validate the Zed package-script/task ownership boundary.
import { resolve } from 'node:path';

import { isTable, readToml, show, type Table } from './lib/toml.ts';

function fail(message: string): never {
  console.error(`zed package task audit: ${message}`);
  process.exit(1);
}

function loadToml(path: string): Table {
  try {
    return readToml(path);
  } catch (error) {
    fail(`cannot parse ${path}: ${(error as Error).message}`);
  }
}

function taskCommands(tasks: Table, name: string): string[] {
  const task = tasks[name];
  if (!isTable(task)) fail(`zed-env.toml is missing [tasks.${name}]`);
  const { run } = task;
  if (typeof run === 'string' && run) return [run];
  if (Array.isArray(run) && run.length > 0 && run.every((item) => typeof item === 'string' && item)) {
    return run as string[];
  }
  fail(`[tasks.${name}].run must be a non-empty string or string array`);
}

const root = resolve(import.meta.dirname, '..');
const manifest = loadToml(resolve(root, '.zpkg.toml'));
const environment = loadToml(resolve(root, 'zed-env.toml'));

const { scripts } = manifest;
if (!isTable(scripts)) fail('.zpkg.toml must contain [scripts]');
const scriptNames = Object.keys(scripts).sort();
if (scriptNames.length !== 1 || scriptNames[0] !== 'test') {
  fail(`.zpkg.toml [scripts] may expose only the package-level test hook; found ${show(scriptNames)}`);
}
const packageTest = scripts.test;
if (typeof packageTest !== 'string' || !packageTest) {
  fail('.zpkg.toml [scripts].test must be a non-empty command');
}

if (environment.schema !== 2) fail(`zed-env.toml must use schema = 2, got ${show(environment.schema)}`);
const { tasks } = environment;
if (!isTable(tasks)) fail('zed-env.toml must contain [tasks.*] entries');

for (const name of ['typecheck', 'harness', 'test']) taskCommands(tasks, name);

const taskTest = taskCommands(tasks, 'test').join(' && ');
if (packageTest !== taskTest) {
  fail(
    'package test hook and schema-2 tasks.test must remain equivalent: ' +
      `${show(packageTest)} != ${show(taskTest)}`,
  );
}

console.log('zed package task audit passed: scripts=test, schema=2, tasks=typecheck,harness,test');
