// Keys and progress of a program that runs an app, kept in one private file.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function load<T>(file: string, fresh: () => T): T {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const value = fresh();
  save(file, value);
  return value;
}

export function save(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.new`, JSON.stringify(value, null, 2), { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
}
