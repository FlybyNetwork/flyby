import { DatabaseSync } from "node:sqlite";
import type { Offer } from "./bridge.ts";
import type { Queued } from "./stellar.ts";
import { hasTable } from "./payments.ts";
import { fromText, toText } from "./text.ts";

/** How the session's file says what waits: by the rows here, or as a version from before them wrote it, all of it. */
export interface InFile extends Partial<Waits> {
  /** The rows of `bundles`. */
  waiting?: number[];
  /** The rows of `offers`. */
  offered?: number[];
}

export interface Waits {
  bundles: Queued[];
  offers: Offer[];
}

const rowsOf = ({ waiting = [], offered = [] }: InFile) => [...waiting, ...offered];

/** Whether all rows that the file names are there. A folder that was copied by hand while the session ran can lack some. */
export function hasAll(file: string, inFile: InFile) {
  const rows = rowsOf(inFile);
  if (!rows.length) return true;
  if (!hasTable(file, "waiting")) return false;
  const db = new DatabaseSync(file);
  try {
    const there = new Set(db.prepare("SELECT id FROM waiting").all().map((row) => Number(row.id)));
    return rows.every((id) => there.has(id));
  } finally {
    db.close();
  }
}

/** How many characters all that waits would take in the file itself. */
export function sizeOf(file: string, inFile: InFile) {
  const rows = rowsOf(inFile);
  if (!rows.length) return 0;
  const db = new DatabaseSync(file);
  try {
    const sizes = new Map(db.prepare("SELECT id, length(bundle) AS size FROM waiting").all().map(({ id, size }) => [Number(id), Number(size)]));
    return rows.reduce((sum, id) => sum + sizes.get(id)! + 1, 0);
  } finally {
    db.close();
  }
}

/** The commits and actions that wait for Stellar, and the records that wait for their apps. Anyone can bring any number that is never taken,
 * so each is written once, as a row that never changes, and the file that is written each time only names them. They are beside the
 * payments, without which no session starts. */
export class Waiting {
  readonly #db: DatabaseSync;
  readonly #ids = new WeakMap<object, number>();
  readonly #there = new Set<number>();
  #last = 0;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS waiting (id INTEGER PRIMARY KEY, bundle TEXT NOT NULL)");
    for (const { id } of this.#db.prepare("SELECT id FROM waiting ORDER BY id").iterate()) this.#there.add((this.#last = Number(id)));
  }

  /** What waits according to the file, in its order. */
  read({ waiting, offered, bundles, offers }: InFile): Waits {
    return { bundles: bundles ?? this.#rows(waiting), offers: offers ?? this.#rows(offered) };
  }

  #rows<T extends object>(ids: number[] = []) {
    const row = this.#db.prepare("SELECT bundle FROM waiting WHERE id = ?");
    return ids.map((id) => {
      const one: T = fromText(String(row.get(id)!.bundle));
      this.#ids.set(one, id);
      return one;
    });
  }

  /** The file's text, and what the saver does beside it: the rows that it names come first, and those that it no longer names go last. */
  write(saved: { progress: object }, { bundles, offers }: Waits) {
    const all = [...bundles, ...offers];
    const ids = all.map((one) => this.#ids.get(one) ?? ++this.#last);
    all.forEach((one, i) => this.#ids.set(one, ids[i]!));
    const [waiting, offered] = [ids.slice(0, bundles.length), ids.slice(bundles.length)];
    const text = toText({ ...saved, progress: { ...saved.progress, bundles: undefined, offers: undefined, waiting, offered } });
    return [text, () => {
      const put = this.#db.prepare("INSERT INTO waiting VALUES (?, ?)");
      this.#each(all.flatMap((one, i) => (this.#there.has(ids[i]!) ? [] : [[ids[i]!, one] as const])), ([id, one]) => put.run(id, toText(one)), ([id]) => this.#there.add(id));
      return () => {
        // The last one stays, so that no number is used again after a start: a file from before would then name something else.
        const kept = new Set(ids).add([...this.#there].reduce((a, b) => Math.max(a, b), 0));
        const drop = this.#db.prepare("DELETE FROM waiting WHERE id = ?");
        this.#each([...this.#there].filter((id) => !kept.has(id)), (id) => drop.run(id), (id) => this.#there.delete(id));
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
