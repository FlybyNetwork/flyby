import { DatabaseSync } from "node:sqlite";
import { type ContractAddress } from "@thruputchain/client";
import type { CashOut } from "./stellar.ts";

type Row = { token: string; player: Uint8Array; recipient: string; total: string; amount: string; refusals: number };

const WHICH = "WHERE token = ? AND player = ? AND recipient = ?";
const which = ({ token, player, to }: CashOut) => [token, player, to] as const;
const read = (r: Row): CashOut => ({
  token: r.token,
  player: new Uint8Array(r.player) as ContractAddress,
  to: r.recipient,
  total: BigInt(r.total),
  amount: BigInt(r.amount),
});

/** Cash-outs Stellar has not paid yet, on disk: their tokens are gone from the engine, so
 * none may be lost, and anyone can make a million small ones.
 *
 * Reading the engine's events again changes nothing here: totals only grow, and one that
 * comes back after it was paid is found to be paid. */
export class Payments {
  readonly #db: DatabaseSync;
  #turn = 0;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS payment (
        token TEXT NOT NULL, player BLOB NOT NULL, recipient TEXT NOT NULL,
        total TEXT NOT NULL, amount TEXT NOT NULL, size REAL NOT NULL,
        due INTEGER NOT NULL, refusals INTEGER NOT NULL,
        PRIMARY KEY (token, player, recipient)
      );
      CREATE INDEX IF NOT EXISTS new_by_due ON payment (due) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS new_by_size ON payment (token, size) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS failed_by_due ON payment (due) WHERE refusals > 0;
      UPDATE payment SET due = 0 WHERE refusals > 0;
    `);
  }

  owe(outs: CashOut[]) {
    if (!outs.length) return;
    const put = this.#db.prepare(`
      INSERT INTO payment VALUES (?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT DO UPDATE SET total = excluded.total, amount = excluded.amount, size = excluded.size`);
    this.#db.exec("BEGIN");
    try {
      for (const out of outs) {
        const old = this.#find(out);
        // Totals only grow, so the last one covers every exit before it.
        if (old && BigInt(old.total) >= out.total) continue;
        const amount = BigInt(old?.amount ?? 0) + out.amount;
        put.run(...which(out), `${out.total}`, `${amount}`, Number(amount), Date.now());
      }
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  /** The one that has waited longest, or the largest of each token in turn. Those that
   * failed before get one turn in ten while others wait: some can never be paid. */
  next(largest: boolean) {
    const turn = this.#turn++;
    const first = (where: string, ...args: string[]) =>
      this.#db.prepare(`SELECT * FROM payment WHERE due <= ? AND ${where} LIMIT 1`).get(Date.now(), ...args);
    const failed = () => first("refusals > 0 ORDER BY due, rowid");
    const fresh = () => {
      if (!largest) return first("refusals = 0 ORDER BY due, rowid");
      const tokens = this.#db.prepare("SELECT DISTINCT token FROM payment WHERE refusals = 0 ORDER BY token").all();
      const token = tokens[(turn >> 1) % tokens.length]?.token;
      return token === undefined ? undefined : first("refusals = 0 AND token = ? ORDER BY size DESC", String(token));
    };
    const row = turn % 10 === 9 ? (failed() ?? fresh()) : (fresh() ?? failed());
    return row && read(row as Row);
  }

  /** How many wait, and for how long the first of those that never failed. */
  health() {
    const { fresh, first, failed } = this.#db
      .prepare("SELECT COUNT(*) FILTER (WHERE refusals = 0) AS fresh, MIN(due) FILTER (WHERE refusals = 0) AS first, COUNT(*) FILTER (WHERE refusals > 0) AS failed FROM payment")
      .get() as { fresh: number; first: number | null; failed: number };
    return { waiting: fresh, seconds: first === null ? 0 : Math.max(0, Math.round((Date.now() - first) / 1000)), failed };
  }

  paid(out: CashOut) {
    const now = this.#find(out);
    if (!now) return;
    if (BigInt(now.total) <= out.total) {
      this.#db.prepare(`DELETE FROM payment ${WHICH}`).run(...which(out));
      return;
    }
    const amount = BigInt(now.amount) - out.amount;
    // The rest waits its turn behind those who are here already.
    this.#db
      .prepare(`UPDATE payment SET amount = ?, size = ?, due = ?, refusals = 0 ${WHICH}`)
      .run(`${amount}`, Number(amount), Date.now(), ...which(out));
  }

  /** Waits longer after each failure in a row: up to ten minutes if Stellar refused it,
   * and half a minute if Stellar could not be reached. */
  failed(out: CashOut, refused: boolean) {
    const wait = Math.min(2000 * 2 ** (this.#find(out)?.refusals ?? 0), refused ? 600_000 : 30_000);
    this.#db
      .prepare(`UPDATE payment SET refusals = refusals + 1, due = ? ${WHICH}`)
      .run(Date.now() + wait, ...which(out));
  }

  close() {
    this.#db.close();
  }

  #find(out: CashOut) {
    return this.#db.prepare(`SELECT * FROM payment ${WHICH}`).get(...which(out)) as Row | undefined;
  }
}
