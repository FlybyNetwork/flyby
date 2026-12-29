import { DatabaseSync } from "node:sqlite";
import type { Queued } from "./stellar.ts";
import { fromText, toText } from "./text.ts";

/** Waiting commits that have no room in the file which is rewritten each time, as anyone can bring any number that Stellar never takes.
 * They are beside the payments, without which no session starts. */
export class Apart {
  readonly #db: DatabaseSync;
  readonly #rows = new Map<Queued, number>();
  #last = 0;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS apart (id INTEGER PRIMARY KEY, bundle TEXT NOT NULL)");
  }

  /** What comes after `others`, which the file has. That can have the same ones or newer, as both are not written at once, and an
   * earlier version of the gateway leaves this as it is. */
  all(others: Queued[]) {
    const newest = new Map<bigint, bigint>();
    for (const { delegation, number } of others.flatMap((b) => b.commits)) {
      if (number > (newest.get(delegation) ?? -1n)) newest.set(delegation, number);
    }
    const found: Queued[] = [];
    for (const row of this.#db.prepare("SELECT id, bundle FROM apart ORDER BY id").iterate()) {
      this.#last = Number(row.id);
      const bundle: Queued = fromText(String(row.bundle));
      this.#rows.set(bundle, this.#last);
      const commits = bundle.commits.filter((c) => c.number > (newest.get(c.delegation) ?? -1n));
      if (commits.length) found.push(commits.length < bundle.commits.length ? { ...bundle, commits } : bundle);
    }
    return found;
  }

  /** Writes down these before the file does without them. What it returns takes off the rest, once the file is written. */
  keep(bundles: Queued[]) {
    const wanted = new Set(bundles);
    const fresh = bundles.filter((b) => !this.#rows.has(b));
    const put = this.#db.prepare("INSERT INTO apart VALUES (?, ?)");
    const first = this.#last + 1;
    if (fresh.length) this.#all(() => fresh.forEach((b, i) => put.run(first + i, toText(b))));
    fresh.forEach((b, i) => this.#rows.set(b, first + i));
    this.#last += fresh.length;
    return () => {
      const over = [...this.#rows].filter(([b]) => !wanted.has(b));
      if (!over.length) return;
      const drop = this.#db.prepare("DELETE FROM apart WHERE id = ?");
      this.#all(() => over.forEach(([, id]) => drop.run(id)));
      for (const [b] of over) this.#rows.delete(b);
    };
  }

  #all(change: () => void) {
    this.#db.exec("BEGIN");
    try {
      change();
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  close() {
    this.#db.close();
  }
}
