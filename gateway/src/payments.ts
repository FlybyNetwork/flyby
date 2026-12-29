import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { type ContractAddress } from "@thruputchain/client";
import { BALANCE, type CashOut, DEAUTHORIZED, FULL_OR_FROZEN, NO_TRUSTLINE, TOO_LITTLE, UNSURE } from "./stellar.ts";

type Row = { token: string; player: Uint8Array; recipient: string; total: string; amount: string; refusals: number; tries: number; why: number };

const WHICH = "WHERE token = ? AND player = ? AND recipient = ?";
const which = ({ token, player, to }: CashOut) => [token, player, to] as const;
const read = (r: Row): CashOut => ({
  token: r.token,
  player: new Uint8Array(r.player) as ContractAddress,
  to: r.recipient,
  total: BigInt(r.total),
  amount: BigInt(r.amount),
});

/** What an unsure refusal may be for. */
const UNSURES = new Set([BALANCE, DEAUTHORIZED, FULL_OR_FROZEN]);

/** Whether a database has this table. One that is missing or empty would be made anew without a word. */
export function hasTable(file: string, table: string) {
  if (!existsSync(file)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file);
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  } catch (e) {
    throw new Error(`${file} is there but can't be read (${e instanceof Error ? e.message : e}). It may still be whole, so give nothing up: let this user read and write the folder, look whether the disk is full or read-only, and start again`, { cause: e });
  } finally {
    db?.close();
  }
}

/** Cash-outs Stellar has not paid yet, on disk: their tokens are gone from the engine, so
 * none may be lost, and anyone can make a million small ones.
 *
 * Reading the engine's events again changes nothing here: totals only grow, and one that
 * comes back after it was paid is found to be paid. */
export class Payments {
  readonly #db: DatabaseSync;
  #turn = 0;
  /** Who waits longest, and since when that is known by the clock that nobody sets. */
  #first?: { id: string; at: number };

  /** `since` is by the computer's clock, as it stays over a restart, but never before that of one who waits already. `due` starts anew with
   * each and is by one that nobody sets. */
  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS payment (
        token TEXT NOT NULL, player BLOB NOT NULL, recipient TEXT NOT NULL,
        total TEXT NOT NULL, amount TEXT NOT NULL, size REAL NOT NULL,
        due INTEGER NOT NULL, refusals INTEGER NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (token, player, recipient)
      );
    `);
    // A folder from before these two were kept.
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('payment') WHERE name = 'since'").get()) {
      this.#db.exec(`
        ALTER TABLE payment ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE payment ADD COLUMN since INTEGER NOT NULL DEFAULT 0;
        UPDATE payment SET since = due;
        DROP INDEX IF EXISTS new_by_due;
      `);
    }
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('payment') WHERE name = 'why'").get()) {
      this.#db.exec("ALTER TABLE payment ADD COLUMN why INTEGER NOT NULL DEFAULT 0");
    }
    // Until this mark was set, these two stood for a full or frozen account as well, which most of them are. The next try finds out.
    if (!this.#db.prepare("PRAGMA application_id").get()!.application_id) {
      this.#db.exec(`UPDATE payment SET why = ${FULL_OR_FROZEN} WHERE why IN (${BALANCE}, ${DEAUTHORIZED}); PRAGMA application_id = 1`);
    }
    this.#db.exec(`
      CREATE INDEX IF NOT EXISTS new_by_age ON payment (since) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS new_by_size ON payment (token, size) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS failed_by_due ON payment (due) WHERE refusals > 0;
      UPDATE payment SET due = 0;
    `);
  }

  owe(outs: CashOut[]) {
    if (!outs.length) return;
    const put = this.#db.prepare(`
      INSERT INTO payment (token, player, recipient, total, amount, size, since, due, refusals) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)
      ON CONFLICT DO UPDATE SET total = excluded.total, amount = excluded.amount, size = excluded.size,
        due = CASE WHEN refusals > 0 THEN MIN(due, ?) ELSE due END`);
    this.#db.exec("BEGIN");
    try {
      const since = this.#now();
      for (const out of outs) {
        const old = this.#find(out);
        // Totals only grow, so the last one covers every exit before it. What Stellar refused may be enough now, as a new
        // account takes 1 XLM to open, so it is due now. It still counts as refused, and goes after those who were due before, or it could keep them waiting.
        if (old && BigInt(old.total) >= out.total) continue;
        const amount = BigInt(old?.amount ?? 0) + out.amount;
        put.run(...which(out), `${out.total}`, `${amount}`, Number(amount), since, performance.now());
      }
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
    this.#waited();
  }

  /** The one that has waited longest, or the largest of each token in turn. Those that
   * Stellar refused get one turn in ten while others wait: some can never be paid.
   * Its try is counted first, so that one cut short is known to have maybe been paid. */
  next(largest: boolean) {
    this.#waited();
    const turn = this.#turn++;
    const first = (where: string, ...args: string[]) =>
      this.#db.prepare(`SELECT * FROM payment WHERE due <= ? AND ${where} LIMIT 1`).get(performance.now(), ...args);
    const refused = () => first("refusals > 0 ORDER BY due, rowid");
    const fresh = () => {
      if (!largest) return first("refusals = 0 ORDER BY since, rowid");
      const tokens = this.#db.prepare("SELECT DISTINCT token FROM payment WHERE refusals = 0 ORDER BY token").all();
      const token = tokens[(turn >> 1) % tokens.length]?.token;
      return token === undefined ? undefined : first("refusals = 0 AND token = ? ORDER BY size DESC", String(token));
    };
    const row = turn % 10 === 9 ? (refused() ?? fresh()) : (fresh() ?? refused());
    if (!row) return;
    const out = read(row as Row);
    this.#db.prepare(`UPDATE payment SET tries = tries + 1 ${WHICH}`).run(...which(out));
    return out;
  }

  /** What is owed to those who wait, for each token. It leaves out what may have been paid already, and
   * rounds down, so that it never asks for more than Stellar should hold. */
  unpaid() {
    const rows = this.#db.prepare("SELECT token, SUM(size) AS size FROM payment WHERE tries = refusals GROUP BY token").all();
    return new Map(rows.map(({ token, size }) => [String(token), BigInt(Math.floor(Number(size) * (1 - 1e-9)))]));
  }

  /** Whether anyone waits whom Stellar has not refused. */
  owes() {
    return !!this.#db.prepare("SELECT 1 FROM payment WHERE refusals = 0 LIMIT 1").get();
  }

  /** How many wait and for how long the first of them, and how many Stellar has refused, with the reasons that are the account's. */
  health() {
    const { fresh, failed, noTrustline, tooLittle, fullOrFrozen } = this.#db
      .prepare(`SELECT COUNT(*) FILTER (WHERE refusals = 0) AS fresh, COUNT(*) FILTER (WHERE refusals > 0) AS failed,
        COUNT(*) FILTER (WHERE refusals > 0 AND why = ${NO_TRUSTLINE}) AS noTrustline, COUNT(*) FILTER (WHERE refusals > 0 AND why = ${TOO_LITTLE}) AS tooLittle,
        COUNT(*) FILTER (WHERE refusals > 0 AND why = ${FULL_OR_FROZEN}) AS fullOrFrozen FROM payment`)
      .get() as { fresh: number; failed: number; noTrustline: number; tooLittle: number; fullOrFrozen: number };
    return { waiting: fresh, seconds: Math.round(this.#waited() / 1000), failed, ...(noTrustline && { noTrustline }), ...(tooLittle && { tooLittle }), ...(fullOrFrozen && { fullOrFrozen }) };
  }

  paid(out: CashOut) {
    const now = this.#find(out);
    if (!now) return;
    if (BigInt(now.total) <= out.total) {
      this.#db.prepare(`DELETE FROM payment ${WHICH}`).run(...which(out));
      return;
    }
    // Not from `amount`, which `settle` may have changed since this was sent.
    const amount = BigInt(now.total) - out.total;
    // The rest waits its turn behind those who are here already.
    this.#db
      .prepare(`UPDATE payment SET amount = ?, size = ?, since = ?, due = 0, refusals = 0, tries = 0, why = 0 ${WHICH}`)
      .run(`${amount}`, Number(amount), this.#now(), ...which(out));
  }

  /** All who wait, a few at a time, in the order they are kept. Those who come meanwhile are not among them, or it might never end. */
  *all(atOnce: number) {
    const last = Number(this.#db.prepare("SELECT MAX(rowid) AS id FROM payment").get()!.id ?? 0);
    const some = this.#db.prepare("SELECT rowid AS id, * FROM payment WHERE rowid > ? AND rowid <= ? ORDER BY rowid LIMIT ?");
    for (let from = 0; ; ) {
      const rows = some.all(from, last, atOnce) as (Row & { id: number })[];
      if (!rows.length) return;
      from = rows.at(-1)!.id;
      yield rows.map(read);
    }
  }

  /** Takes off what the hub says it has paid in all, however it got there. */
  settle(out: CashOut, paid: bigint) {
    const now = this.#find(out);
    if (!now) return;
    const left = BigInt(now.total) - paid;
    if (left <= 0n) this.#db.prepare(`DELETE FROM payment ${WHICH}`).run(...which(out));
    // It keeps its place and its tries, as one may be on its way.
    else if (left < BigInt(now.amount)) this.#db.prepare(`UPDATE payment SET amount = ?, size = ? ${WHICH}`).run(`${left}`, Number(left), ...which(out));
  }

  /** Waits longer after each failure in a row: up to ten minutes if Stellar refused it, and
   * half a minute if Stellar or the council could not be reached. That says nothing about
   * this payment, so it keeps its place. `why` is the number of the error it was refused with, if there was one. If this one's is unsure, the last one stays, unless it was something else altogether. */
  failed(out: CashOut, refused: boolean, why = 0) {
    const row = this.#find(out);
    const before = refused ? row?.refusals : row && row.tries - 1;
    // What came during a refused try may be enough, as in `owe`.
    const hasMore = refused && !!row && BigInt(row.total) > out.total;
    const last = row?.why ?? 0;
    const wait = hasMore ? 0 : Math.min(2000 * 2 ** Math.max(0, before ?? 0), refused ? 600_000 : 30_000);
    this.#db
      .prepare(`UPDATE payment SET refusals = refusals + ?, tries = CASE WHEN ? THEN refusals + 1 ELSE tries END, why = ?, due = ? ${WHICH}`)
      .run(Number(refused), Number(refused), !refused ? last : why !== UNSURE ? why : UNSURES.has(last) ? last : 0, performance.now() + wait, ...which(out));
  }

  close() {
    this.#db.close();
  }

  /** For who comes now. Once a clock that ran ahead is set right, they would go before those who came until then. */
  #now() {
    return Math.max(Date.now(), Number(this.#db.prepare("SELECT MAX(since) AS last FROM payment WHERE refusals = 0").get()!.last ?? 0));
  }

  /** For how long the first has waited, by the clock that says more, as the computer's can be set back. */
  #waited() {
    const first = this.#db.prepare("SELECT rowid AS id, since FROM payment WHERE refusals = 0 ORDER BY since, rowid LIMIT 1").get();
    if (!first) return (this.#first = undefined, 0);
    const id = `${first.id} ${first.since}`;
    if (this.#first?.id !== id) this.#first = { id, at: performance.now() };
    return Math.max(Date.now() - Number(first.since), performance.now() - this.#first!.at);
  }

  #find(out: CashOut) {
    return this.#db.prepare(`SELECT * FROM payment ${WHICH}`).get(...which(out)) as Row | undefined;
  }
}
