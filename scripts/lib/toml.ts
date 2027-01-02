import { readFileSync } from 'node:fs';

import { parse } from 'smol-toml';

export type Table = Record<string, unknown>;

export function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** The value itself when it is a table, otherwise an empty table. */
export function tableOrEmpty(value: unknown): Table {
  return isTable(value) ? value : {};
}

/** Reads a file as strict UTF-8: invalid bytes throw instead of turning into U+FFFD. */
export function readUtf8(path: string): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

export function readToml(path: string): Table {
  return parse(readUtf8(path)) as Table;
}

/** How a value is shown in an error message. */
export function show(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}
