// Writes signatures to disk on a thread of its own, as each write waits for the disk.

import { fdatasyncSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

const db = new DatabaseSync(workerData);
// SQLite in Node flushes with `fsync`, which on Linux also waits for what others write, as the engine
// does all the time. There we flush its log ourselves, at the one point where it would. It is never
// closed, and the journal has the database open for as long, so the file stays the same one.
const log = process.platform === "linux" ? openSync(`${workerData}-wal`, "r+") : undefined;
db.exec(`PRAGMA synchronous = ${log === undefined ? "FULL" : "NORMAL"}; PRAGMA busy_timeout = 10000`);
const insert = db.prepare("INSERT OR IGNORE INTO signature VALUES (?, ?)");

parentPort!.on("message", (rows: { hash: Uint8Array; signature: Uint8Array }[]) => {
  let why = "";
  try {
    db.exec("BEGIN IMMEDIATE");
    for (const { hash, signature } of rows) insert.run(hash, signature);
    db.exec("COMMIT");
  } catch (e) {
    // The disk may have room again for the next ones.
    why = String(e);
    if (db.isTransaction) db.exec("ROLLBACK");
  }
  // After a flush that failed nobody knows what is on the disk, so this ends the journal.
  if (log !== undefined && !why) fdatasyncSync(log);
  parentPort!.postMessage(why);
});
