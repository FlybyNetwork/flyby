import { readFileSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";

/** How much of a memory's log the disk has for sure: all of it, whenever something was added with FULL. A write that changes nothing adds nothing, and doesn't wait. */
export function watchLog(t: TestContext, file: string) {
  const log = () => readFileSync(`${file}-wal`);
  let isFull = true, before = log(), onDisk = before.length, db: DatabaseSync | undefined;
  const look = () => {
    const now = log();
    if (isFull && !now.equals(before)) onDisk = now.length;
    before = now;
  };
  const { exec, prepare } = DatabaseSync.prototype;
  const isIt = (db: DatabaseSync) => realpathSync(db.location()!) === realpathSync(file);
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (!isIt(this)) return exec.call(this, sql);
    db = this;
    exec.call(this, sql);
    look();
    if (/synchronous = /.test(sql)) isFull = /FULL/.test(sql);
  });
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql);
    if (!isIt(this)) return statement;
    const run = statement.run.bind(statement);
    statement.run = ((...values: []) => {
      const done = run(...values);
      look();
      return done;
    }) as typeof statement.run;
    return statement;
  });
  return { log, get onDisk() { return onDisk; }, get db() { return db!; } };
}
