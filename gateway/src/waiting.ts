import { DatabaseSync } from "node:sqlite";
import type { Queued } from "./stellar.ts";
import { hasTable } from "./payments.ts";
import { fromText, toText } from "./text.ts";

/** How the session's file says what waits: by the rows here, or as a version from before them wrote it, all of it. */
export interface InFile {
  waiting?: number[];
  bundles?: Queued[];
}

/** Whether all rows that the file names are there. A folder that was copied by hand while the session ran can lack some. */
export function hasAll(file: string, { waiting = [] }: InFile) {
  if (!waiting.length) return true;
  if (!hasTable(file, "waiting")) return false;
  const db = new DatabaseSync(file);
  try {
    const there = new Set(db.prepare("SELECT id FROM waiting").all().map((row) => Number(row.id)));
    return waiting.every((id) => there.has(id));
  } finally {
    db.close();
  }
}

/** How many characters all that waits would take in the file itself. */
export function sizeOf(file: string, { waiting = [] }: InFile) {
  if (!waiting.length) return 0;
  const db = new DatabaseSync(file);
  try {
    const sizes = new Map(db.prepare("SELECT id, length(bundle) AS size FROM waiting").all().map(({ id, size }) => [Number(id), Number(size)]));
    return waiting.reduce((sum, id) => sum + sizes.get(id)! + 1, 0);
  } finally {
    db.close();
  }
}

/** The commits and actions that wait for Stellar. Anyone can bring any number that it never takes, so each is written once, as a row that
 * never changes, and the file that is written each time only names them. They are beside the payments, without which no session starts. */
export class Waiting {
  readonly #db: DatabaseSync;
  readonly #ids = new WeakMap<Queued, number>();
  readonly #there = new Set<number>();
  #last = 0;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS waiting (id INTEGER PRIMARY KEY, bundle TEXT NOT NULL)");
    for (const { id } of this.#db.prepare("SELECT id FROM waiting ORDER BY id").iterate()) this.#there.add((this.#last = Number(id)));
  }

  /** What waits according to the file, in its order. */
  read({ waiting = [], bundles }: InFile) {
    if (bundles) return bundles;
    const row = this.#db.prepare("SELECT bundle FROM waiting WHERE id = ?");
    return waiting.map((id) => {
      const bundle: Queued = fromText(String(row.get(id)!.bundle));
      this.#ids.set(bundle, id);
      return bundle;
    });
  }

  /** The file's text, and what the saver does beside it: the rows that it names come first, and those that it no longer names go last. */
  write(saved: { progress: object }, bundles: Queued[]) {
    const ids = bundles.map((b) => this.#ids.get(b) ?? ++this.#last);
    bundles.forEach((b, i) => this.#ids.set(b, ids[i]!));
    const text = toText({ ...saved, progress: { ...saved.progress, bundles: undefined, waiting: ids } });
    return [text, () => {
      const put = this.#db.prepare("INSERT INTO waiting VALUES (?, ?)");
      this.#each(bundles.flatMap((b, i) => (this.#there.has(ids[i]!) ? [] : [[ids[i]!, b] as const])), ([id, b]) => put.run(id, toText(b)), ([id]) => this.#there.add(id));
      return () => {
        const named = new Set(ids);
        const drop = this.#db.prepare("DELETE FROM waiting WHERE id = ?");
        this.#each([...this.#there].filter((id) => !named.has(id)), (id) => drop.run(id), (id) => this.#there.delete(id));
      };
    }] as const;
  }

  #each<T>(all: T[], change: (one: T) => void, then: (one: T) => void) {
    if (!all.length) return;
    this.#db.exec("BEGIN");
    try {
      all.forEach(change);
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
    all.forEach(then);
  }

  close() {
    this.#db.close();
  }
}
