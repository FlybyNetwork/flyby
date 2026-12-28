import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Takes a maker's file for this process, as two with one key would take back each other's offers. The system lets go of it when the
 * process ends, however it does. */
export function hold(file: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(`${file}.lock`);
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch {
    lock.close();
    throw new Error(`Another maker is running with ${file}. Give this one a folder of its own with --dir`);
  }
  return () => lock.close();
}
