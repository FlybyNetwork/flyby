import type { DatabaseSync } from "node:sqlite";

/** Counts what is written to a database in its own transactions. The session's file names the number, so an older copy of the database is
 * found out. This one is on the disk when it returns, with all that came before it, and is above `named`, which that file has. */
export function countFrom(db: DatabaseSync, named = 0) {
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS written (number INTEGER NOT NULL);
    INSERT INTO written SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM written);
    UPDATE written SET number = MAX(number, ${named}) + 1;
    COMMIT;
  `);
  return Number(db.prepare("SELECT number FROM written").get()!.number);
}

export const COUNT_ON = "UPDATE written SET number = number + 1";
