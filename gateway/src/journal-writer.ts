// Writes signatures to disk on a thread of its own, as each write waits for the disk.

import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

const db = new DatabaseSync(workerData);
db.exec("PRAGMA synchronous = FULL; PRAGMA busy_timeout = 10000");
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
  parentPort!.postMessage(why);
});
