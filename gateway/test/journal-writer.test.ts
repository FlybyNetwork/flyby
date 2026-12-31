import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { opened } from "../src/journal-writer.ts";
import { countFrom } from "../src/written.ts";

function journal(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const file = join(dir, "journal.db");
  const reader = new DatabaseSync(file);
  t.after(() => {
    reader.close();
    rmSync(dir, { recursive: true });
  });
  reader.exec("PRAGMA journal_mode = WAL; CREATE TABLE signature (call BLOB NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (call, signature)) WITHOUT ROWID");
  countFrom(reader);
  const count = () => reader.prepare("SELECT COUNT(*) AS n FROM signature").get()!.n;
  const logged = () => statSync(`${file}-wal`).size;
  return { file, count, logged };
}

test("a signature counts as kept only once it is flushed, and a flush that fails costs only its own calls", (t) => {
  const { file, count, logged } = journal(t);
  const row = (n: number) => ({ hash: new Uint8Array(32).fill(n), signature: new Uint8Array(64).fill(n) });
  const flushed: unknown[] = [];
  let broken = false;
  const keep = opened(file, () => {
    if (broken) throw new Error("EIO");
    flushed.push(count());
  });
  assert.equal(keep([row(1), row(2)]), "");
  assert.deepEqual(flushed, [2], "all of it is written before the flush");
  broken = true;
  assert.match(keep([row(3)]), /EIO/);
  const inDoubt = logged();
  assert.match(keep([row(4)]), /EIO/);
  broken = false;
  assert.equal(keep([row(5)]), "");
  assert(logged() < inDoubt, "the log in doubt is not written on");
  assert.equal(count(), 5);
});

test("the log is moved into the database a little at a time, as every call waits for that", (t) => {
  const { file, count, logged } = journal(t);
  const keep = opened(file, () => {});
  for (let n = 0; n < 1000; n++) assert.equal(keep([{ hash: randomBytes(32), signature: randomBytes(65) }]), "");
  assert.equal(count(), 1000);
  assert(logged() < 1_000_000, `${logged()} bytes`);
});
