// Writes signatures to disk on a thread of its own, as each write waits for the disk.

import { fdatasyncSync, openSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { COUNT_ON } from "./written.ts";

/** Without a signature, the call's own is dropped. */
export type Row = { hash: Uint8Array; signature?: Uint8Array };

/** SQLite in Node flushes with `fsync`, which on Linux also waits for what others write, as the engine
 * does all the time. There we flush its log ourselves, at the one point where it would. It is never
 * closed, and the journal has the database open for as long, so the file stays the same one. */
function ownFlush(file: string) {
  if (process.platform !== "linux") return;
  // SQLite keeps the log beside the real file.
  const log = openSync(`${realpathSync(file)}-wal`, "r+");
  return () => fdatasyncSync(log);
}

/** Gives what keeps rows and says why if it could not. All it kept is on the disk by then. */
export function opened(file: string, flush = ownFlush(file)) {
  const db = new DatabaseSync(file);
  // Every call waits while the log is moved into the database, and each signature is on a page of its own there: a few at a time.
  db.exec(`PRAGMA synchronous = ${flush ? "NORMAL" : "FULL"}; PRAGMA busy_timeout = 10000; PRAGMA wal_autocheckpoint = 100`);
  const insert = db.prepare("INSERT OR IGNORE INTO signature VALUES (?, ?)");
  const remove = db.prepare("DELETE FROM signature WHERE call = ?");
  const count = db.prepare(COUNT_ON);
  /** After a flush that failed nobody knows how much of the log is on the disk, and what follows a gap in it is lost.
   * Nor does anyone know how the last program with this file ended. */
  let unsure = !!flush;
  return (rows: Row[]) => {
    try {
      if (unsure) {
        // Moves all of it into the database and starts the log anew.
        if (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()!.busy) throw new Error("The log is in use");
        unsure = false;
      }
      db.exec("BEGIN IMMEDIATE");
      for (const { hash, signature } of rows) signature ? insert.run(hash, signature) : remove.run(hash);
      count.run();
      db.exec("COMMIT");
      unsure = !!flush;
      flush?.();
      unsure = false;
      return "";
    } catch (e) {
      // The disk may have room again for the next ones.
      if (db.isTransaction) db.exec("ROLLBACK");
      return String(e);
    }
  };
}

if (parentPort && typeof workerData === "string") {
  const keep = opened(workerData);
  parentPort.on("message", (rows: Row[]) => parentPort!.postMessage(keep(rows)));
}
