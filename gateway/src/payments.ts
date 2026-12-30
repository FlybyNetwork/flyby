import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { type ContractAddress } from "@thruputchain/client";
import type { Clock } from "./clock.ts";
import { isWithin, DAY_MS, use } from "./share.ts";
import { BALANCE, type CashOut, DEAUTHORIZED, FULL_OR_FROZEN, NO_TRUSTLINE, TOO_LITTLE, UNSURE } from "./stellar.ts";

type Row = { token: string; player: Uint8Array; recipient: string; total: string; amount: string; refusals: number; tries: number; due: number; since: number; why: number; asked: string; next: number; payer: Uint8Array; shown: number };

/** Not refused by Stellar: its payer has had its share of today's cash-outs, and this one goes when its time comes. */
const SPACED = -1;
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
  readonly #most?: number;
  readonly #clock: Pick<Clock, "now" | "time">;
  #turn = 0;
  /** The lane of the last one that went for its lane. */
  #lane: number;

  /** Who waits longest, and since when that is known by the clock that nobody sets. */
  #first?: { id: string; at: number };

  /** `most` is how many payouts a day each payer can have to one account. `since` is by the time of day, as it stays over a restart, but
   * never before that of one who waits already. `due` starts anew with each and is by the clock that nobody sets, but for those that are spaced. */
  constructor(file: string, most: number | undefined, clock: Pick<Clock, "now" | "time">) {
    this.#most = most;
    this.#clock = clock;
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
    // Up to which total a turn has been taken, and when what came after that has its own.
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('payment') WHERE name = 'asked'").get()) {
      this.#db.exec(`
        ALTER TABLE payment ADD COLUMN asked TEXT NOT NULL DEFAULT '';
        ALTER TABLE payment ADD COLUMN next INTEGER NOT NULL DEFAULT 0;
        UPDATE payment SET asked = total;
      `);
    }
    // Who pays, how far back in the row where payers take turns, and how much of it is signed for on Stellar's ledger already.
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('payment') WHERE name = 'lane'").get()) {
      this.#db.exec(`
        ALTER TABLE payment ADD COLUMN payer BLOB NOT NULL DEFAULT x'';
        ALTER TABLE payment ADD COLUMN lane INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE payment ADD COLUMN shown REAL NOT NULL DEFAULT 0;
        UPDATE payment SET payer = player, shown = CASE WHEN refusals > 0 AND why <> ${SPACED} THEN size ELSE 0 END;
      `);
    }
    this.#db.exec(`
      CREATE INDEX IF NOT EXISTS new_by_age ON payment (since) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS new_by_size ON payment (token, size) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS new_by_lane ON payment (lane) WHERE refusals = 0;
      CREATE INDEX IF NOT EXISTS lanes ON payment (payer, lane);
      CREATE INDEX IF NOT EXISTS failed_by_due ON payment (due) WHERE refusals > 0;
      CREATE INDEX IF NOT EXISTS spaced_by_due ON payment (due) WHERE why = ${SPACED};
      UPDATE payment SET due = 0 WHERE why <> ${SPACED};
      CREATE TABLE IF NOT EXISTS share (player BLOB, recipient TEXT, until REAL NOT NULL, PRIMARY KEY (player, recipient)) WITHOUT ROWID;
      DELETE FROM share WHERE until < ${clock.time()};
    `);
    this.#lane = Number(this.#db.prepare("SELECT MIN(lane) AS lane FROM payment WHERE refusals = 0").get()!.lane ?? 0);
    const before = Number(this.#db.prepare("PRAGMA user_version").get()!.user_version);
    const now = clock.time();
    // Whatever waits for its turn has it by the new number, as if that had held all along. One whose turn is brought forward begins to wait only now.
    const turn = (at: string) => (most ? `MAX(${now}, ${now - DAY_MS} + (${at} - ${now - DAY_MS}) * ${before / most})` : now);
    if (before !== (most ?? 0)) this.#db.exec(`
      BEGIN;
      ${most ? `UPDATE share SET until = ${now} + (until - ${now}) * ${before / most}` : "DELETE FROM share"};
      UPDATE payment SET due = ${turn("due")} WHERE why = ${SPACED} AND due > ${now};
      UPDATE payment SET next = ${turn("next")} WHERE next > ${now};
      PRAGMA user_version = ${most ?? 0};
      COMMIT;
    `);
    // Nobody waits for more than a day, however low the number is now, and whatever the computer's clock told an earlier version.
    this.#db.prepare("UPDATE share SET until = MIN(until, ?)").run(now + 2 * DAY_MS);
    this.#db.prepare(`UPDATE payment SET due = MIN(due, ?) WHERE why = ${SPACED}`).run(now + DAY_MS);
    this.#db.prepare("UPDATE payment SET next = MIN(next, ?) WHERE next > 0").run(now + DAY_MS);
    this.#keepTotals();
  }

  /** Says when one more payout may go: at once, or within a day. It counts, unless it has to wait and `goesAlong` with one that waits already. */
  #place({ player, payer = player, to }: CashOut, goesAlong = false) {
    if (!this.#most) return 0;
    const now = this.#clock.time();
    const before = Number(this.#db.prepare("SELECT until FROM share WHERE player = ? AND recipient = ?").get(payer, to)?.until ?? 0);
    const until = use(before, now, 1, this.#most);
    const isNow = isWithin(until, now);
    if (isNow || !goesAlong) this.#db.prepare("INSERT OR REPLACE INTO share VALUES (?, ?, ?)").run(payer, to, until);
    return isNow ? 0 : Math.ceil(until - DAY_MS);
  }

  /** One further back than all that this one pays already, so that whoever pays thousands holds up nobody else. */
  #laneOf(payer: Uint8Array) {
    return Math.max(this.#lane, Number(this.#db.prepare("SELECT MAX(lane) AS lane FROM payment WHERE payer = ?").get(payer)!.lane ?? 0)) + 1;
  }

  owe(outs: CashOut[]) {
    if (!outs.length) return;
    const add = this.#db.prepare(`
      INSERT INTO payment (token, player, recipient, total, amount, size, asked, payer, lane, since, due, refusals, tries, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const more = this.#db.prepare(`
      UPDATE payment SET total = ?, amount = ?, size = ?, asked = ?, next = ?, due = CASE WHEN refusals > 0 AND why <> ${SPACED} THEN MIN(due, ?) ELSE due END ${WHICH}`);
    this.#db.exec("BEGIN");
    try {
      const since = this.#now();
      for (const out of outs) {
        const old = this.#find(out);
        // Totals only grow, so the last one covers every exit before it. What Stellar refused may be enough now, as a new
        // account takes 1 XLM to open, so it is due now. It still counts as refused, and goes after those who were due before, or it could keep them waiting.
        if (old && BigInt(old.total) >= out.total) continue;
        const amount = BigInt(old?.amount ?? 0) + out.amount;
        const now = this.#clock.time();
        const sums = [`${out.total}`, `${amount}`, Number(amount)] as const;
        if (!old) {
          const due = this.#place(out);
          add.run(...which(out), ...sums, `${out.total}`, out.payer ?? out.player, this.#laneOf(out.payer ?? out.player), since, due, Number(due > 0), Number(due > 0), due ? SPACED : 0);
          continue;
        }
        const isSpaced = old.why === SPACED && old.due > now;
        // What may be on its way already doesn't bring this one, so it takes a turn of its own.
        const isSent = !isSpaced && old.tries > old.refusals;
        const due = isSpaced || isSent ? this.#place(out, isSpaced || old.next > 0) : 0;
        const waits = isSent && due > 0;
        more.run(...sums, waits ? old.asked : `${out.total}`, waits ? old.next || due : 0, this.#clock.now(), ...which(out));
        if (isSpaced && !due) this.#db.prepare(`UPDATE payment SET since = ?, due = 0, refusals = 0, tries = 0, why = 0 ${WHICH}`).run(since, ...which(out));
      }
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
    this.#waited();
  }

  /** The largest of each token in turn, or else by turns the one that has waited longest and the next of another payer. Those that
   * Stellar refused get one turn in ten while others wait: some can never be paid.
   * Its try is counted first, so that one cut short is known to have maybe been paid. None of a token that is `resting`,
   * and of one that is `limited` always the first, as the largest could take each whole day for itself. */
  next(largest: boolean, resting: string[] = [], limited: ReadonlySet<string> = new Set()) {
    this.#takeTurns();
    this.#waited();
    const turn = this.#turn++;
    const first = (where: string, ...args: string[]) =>
      this.#db.prepare(`SELECT * FROM payment WHERE due <= ? AND ${where} LIMIT 1`).get(this.#clock.now(), ...args);
    const refused = () => first(`refusals > 0 AND why <> ${SPACED} AND token NOT IN (${resting.map(() => "?")}) ORDER BY due, rowid`, ...resting);
    const byLane = !largest && turn % 4 > 1;
    const order = byLane ? "lane, rowid" : "since, rowid";
    const fresh = () => {
      if (!largest && !resting.length) return first(`refusals = 0 ORDER BY ${order}`);
      const all = this.#db.prepare("SELECT DISTINCT token FROM payment WHERE refusals = 0 ORDER BY token").all();
      const tokens = all.map((row) => String(row.token)).filter((token) => !resting.includes(token));
      const token = tokens[(turn >> (largest ? 1 : 2)) % tokens.length];
      return token === undefined ? undefined : first(`refusals = 0 AND token = ? ORDER BY ${largest && !limited.has(token) ? "size DESC" : order}`, token);
    };
    const row = turn % 10 === 9 ? (refused() ?? fresh()) : (fresh() ?? refused());
    if (!row) return;
    const out = read(row as Row);
    if (byLane && !Number(row.refusals)) this.#lane = Math.max(this.#lane, Number(row.lane));
    // Nobody knows what became of a try without an answer.
    this.#db.prepare(`UPDATE payment SET shown = CASE WHEN tries > refusals THEN size ELSE shown END, tries = tries + 1 ${WHICH}`).run(...which(out));
    return out;
  }

  /** Those whose turn has come wait like any other from then on, behind what their payer has in the row already. A thousand at a time, as
   * a hundred thousand would hold up everything for seconds. */
  #takeTurns() {
    this.#db.prepare(`
      UPDATE payment SET since = MAX(since, due), due = 0, tries = tries - refusals, refusals = 0, why = 0, lane = turn.lane FROM (
        SELECT id, MAX(?, (SELECT MAX(lane) FROM payment WHERE payer = one.payer)) + ROW_NUMBER() OVER (PARTITION BY payer ORDER BY due, id) AS lane
        FROM (SELECT rowid AS id, payer, due FROM payment WHERE why = ${SPACED} AND due <= ? ORDER BY due, rowid LIMIT 1000) AS one
      ) AS turn WHERE payment.rowid = turn.id`).run(this.#lane, this.#clock.time());
  }

  /** The hub said beforehand that it pays nobody now, so this was no try. */
  unsent(out: CashOut) {
    this.#db.prepare(`UPDATE payment SET tries = tries - 1 ${WHICH}`).run(...which(out));
  }

  /** What is owed to those who wait, for each token. It leaves out what may have been paid already, also by somebody else, who can send
   * whatever is signed for on Stellar's ledger. And it rounds down, so that it never asks for more than Stellar should hold. */
  unpaid() {
    const rows = this.#db.prepare("SELECT token, SUM(size - shown) AS size FROM payment WHERE tries = refusals GROUP BY token HAVING SUM(size - shown) > 0").all();
    return new Map(rows.map(({ token, size }) => [String(token), BigInt(Math.floor(Number(size) * (1 - 1e-9)))]));
  }

  /** The same to the last unit, for whoever compares it with the hub: `amount` is all that waits, and `surely` leaves out what may have been
   * paid already. An amount that a REAL doesn't hold exactly counts as signed for whole. */
  sums(tokens: string[]) {
    const one = this.#db.prepare("SELECT amount, surely FROM total WHERE token = ?");
    return Object.fromEntries(tokens.map((token) => [token, { amount: "0", surely: "0", ...(one.get(token) as { amount: string; surely: string } | undefined) }]));
  }

  /** Keeps the sums of each token up to date with every change, as counting a million rows takes seconds in which nobody is served. They are
   * counted once at each start. Whatever is rolled back is so here too. In text, as SQLite's own numbers end at 64 bits. */
  #keepTotals() {
    const surely = (amount: string, shown: number, tries: number, refusals: number) => {
      const left = tries === refusals && shown < Number.MAX_SAFE_INTEGER ? BigInt(amount) - BigInt(shown) : 0n;
      return left > 0n ? left : 0n;
    };
    const totals = new Map<string, { amount: bigint; surely: bigint }>();
    for (const row of this.#db.prepare("SELECT token, amount, shown, tries, refusals FROM payment NOT INDEXED").iterate() as Iterable<Row>) {
      const total = totals.get(row.token) ?? { amount: 0n, surely: 0n };
      total.amount += BigInt(row.amount);
      total.surely += surely(row.amount, row.shown, row.tries, row.refusals);
      totals.set(row.token, total);
    }
    this.#db.function("surely", (amount, shown, tries, refusals) => `${surely(amount as string, shown as number, tries as number, refusals as number)}`);
    this.#db.function("moved", (total, off, on) => `${BigInt(total as string) - BigInt(off as string) + BigInt(on as string)}`);
    const of = (row: "OLD" | "NEW") => `surely(${row}.amount, ${row}.shown, ${row}.tries, ${row}.refusals)`;
    this.#db.exec(`
      CREATE TEMP TABLE total (token TEXT PRIMARY KEY, amount TEXT NOT NULL, surely TEXT NOT NULL);
      CREATE TEMP TRIGGER came AFTER INSERT ON payment BEGIN
        INSERT OR IGNORE INTO total VALUES (NEW.token, '0', '0');
        UPDATE total SET amount = moved(amount, '0', NEW.amount), surely = moved(surely, '0', ${of("NEW")}) WHERE token = NEW.token;
      END;
      CREATE TEMP TRIGGER changed AFTER UPDATE OF amount, shown, tries, refusals ON payment WHEN OLD.amount <> NEW.amount OR ${of("OLD")} <> ${of("NEW")} BEGIN
        UPDATE total SET amount = moved(amount, OLD.amount, NEW.amount), surely = moved(surely, ${of("OLD")}, ${of("NEW")}) WHERE token = NEW.token;
      END;
      CREATE TEMP TRIGGER gone AFTER DELETE ON payment BEGIN
        UPDATE total SET amount = moved(amount, OLD.amount, '0'), surely = moved(surely, ${of("OLD")}, '0') WHERE token = OLD.token;
      END;
    `);
    const add = this.#db.prepare("INSERT INTO total VALUES (?, ?, ?)");
    for (const [token, total] of totals) add.run(token, `${total.amount}`, `${total.surely}`);
  }

  /** Who waits for the most, and of which token. */
  waiting(most: number) {
    const rows = this.#db.prepare("SELECT token, player FROM payment GROUP BY token, player ORDER BY MAX(size) DESC LIMIT ?").all(most);
    return rows as { token: string; player: Uint8Array }[];
  }

  /** Whether anyone waits whom Stellar has not refused. */
  owes() {
    return !!this.#db.prepare(`SELECT 1 FROM payment WHERE refusals = 0 UNION ALL SELECT 1 FROM payment WHERE why = ${SPACED} AND due <= ? LIMIT 1`).get(this.#clock.time());
  }

  /** How many wait and for how long the first of them, and how many Stellar has refused, with the reasons that are the account's.
   * Those of a holder who has had its share of today are `spaced` until their turn comes, and wait from then on. Nobody waits for longer than since the hub was last seen shut for a token. */
  health(shut: ReadonlyMap<string, number> = new Map()) {
    const now = this.#clock.time();
    const firsts = this.#db
      .prepare(`SELECT token, MIN(since) AS since FROM (SELECT token, since FROM payment WHERE refusals = 0 UNION ALL SELECT token, MAX(since, due) FROM payment WHERE why = ${SPACED} AND due <= ?) GROUP BY token`)
      .all(now);
    const first = Math.min(...firsts.map(({ token, since }) => Math.max(Number(since), shut.get(String(token)) ?? 0)));
    const { fresh, failed, noTrustline, tooLittle, fullOrFrozen, spaced } = this.#db
      .prepare(`SELECT COUNT(*) FILTER (WHERE refusals = 0 OR (why = ${SPACED} AND due <= ?)) AS fresh, COUNT(*) FILTER (WHERE refusals > 0 AND why <> ${SPACED}) AS failed, COUNT(*) FILTER (WHERE why = ${SPACED} AND due > ?) AS spaced,
        COUNT(*) FILTER (WHERE refusals > 0 AND why = ${NO_TRUSTLINE}) AS noTrustline, COUNT(*) FILTER (WHERE refusals > 0 AND why = ${TOO_LITTLE}) AS tooLittle,
        COUNT(*) FILTER (WHERE refusals > 0 AND why = ${FULL_OR_FROZEN}) AS fullOrFrozen FROM payment`)
      .get(now, now) as { fresh: number; failed: number; noTrustline: number; tooLittle: number; fullOrFrozen: number; spaced: number };
    return { waiting: fresh, seconds: Math.round(Math.max(0, now - first, this.#waited(shut)) / 1000), failed, ...(noTrustline && { noTrustline }), ...(tooLittle && { tooLittle }), ...(fullOrFrozen && { fullOrFrozen }), ...(spaced && { spaced }) };
  }

  /** `total` of it is paid, and up to `signed` is signed for on Stellar's ledger. */
  paid(out: CashOut, signed = out.total) {
    const now = this.#find(out);
    if (!now) return;
    if (BigInt(now.total) <= out.total) {
      this.#db.prepare(`DELETE FROM payment ${WHICH}`).run(...which(out));
      return;
    }
    // Not from `amount`, which `settle` may have changed since this was sent.
    const amount = BigInt(now.total) - out.total;
    // The rest goes behind those who are here already. If the hub's limit cut it off, it has had its turn.
    const due = out.total < BigInt(now.asked) ? 0 : now.next;
    this.#db
      .prepare(`UPDATE payment SET amount = ?, size = ?, asked = total, next = 0, lane = ?, shown = ?, since = ?, due = ?, refusals = ?, tries = ?, why = ? ${WHICH}`)
      .run(`${amount}`, Number(amount), this.#laneOf(now.payer), Number(signed - out.total), this.#now(), due, Number(due > 0), Number(due > 0), due ? SPACED : 0, ...which(out));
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
    else if (left < BigInt(now.amount)) this.#db.prepare(`UPDATE payment SET amount = ?, size = ?, shown = MAX(0, shown - ?) ${WHICH}`).run(`${left}`, Number(left), Number(BigInt(now.amount) - left), ...which(out));
  }

  /** Waits longer after each failure in a row: up to ten minutes if Stellar refused it, and
   * half a minute if Stellar or the council could not be reached. That says nothing about
   * this payment, so it keeps its place. `why` is the number of the error it was refused with, if there was one. If this one's is unsure, the last one stays, unless
   * it was something else altogether. `isShown` is whether it failed on the ledger, where everybody can read the signatures and send them again. */
  failed(out: CashOut, refused: boolean, why = 0, isShown = false) {
    const row = this.#find(out);
    const before = refused ? row?.refusals : row && row.tries - 1;
    // What came during a refused try may be enough, as in `owe`.
    const hasMore = refused && !!row && BigInt(row.total) > out.total;
    const last = row?.why ?? 0;
    const reason = !refused ? last : why !== UNSURE ? why : UNSURES.has(last) ? last : 0;
    const wait = hasMore ? 0 : Math.min(2000 * 2 ** Math.max(0, before ?? 0), refused ? 600_000 : 30_000);
    // What was added since isn't signed for.
    const shown = row ? Math.max(0, Number(BigInt(row.amount) - BigInt(row.total) + out.total)) : 0;
    this.#db
      .prepare(`UPDATE payment SET refusals = refusals + ?, tries = CASE WHEN ? THEN refusals + 1 ELSE tries END, why = ?, shown = CASE WHEN ? THEN ? ELSE shown END, due = ? ${WHICH}`)
      .run(Number(refused), Number(refused), reason, Number(isShown), shown, this.#clock.now() + wait, ...which(out));
  }

  close() {
    this.#db.close();
  }

  /** For who comes now. Once a clock that ran ahead is set right, they would go before those who came until then. */
  #now() {
    const last = Number(this.#db.prepare("SELECT MAX(since) AS last FROM payment WHERE refusals = 0").get()!.last ?? 0);
    // One more, as of two with the same the one that was here first would go first, however often it comes back.
    return last > this.#clock.time() ? last + 1 : this.#clock.time();
  }

  /** For how long the first has waited, by the clock that says more, as the computer's can be set back. Not if the hub was seen
   * shut for its token, as that time doesn't count. */
  #waited(shut: ReadonlyMap<string, number> = new Map()) {
    const first = this.#db.prepare("SELECT rowid AS id, token, since FROM payment WHERE refusals = 0 ORDER BY since, rowid LIMIT 1").get();
    if (!first) return (this.#first = undefined, 0);
    const id = `${first.id} ${first.since}`;
    if (this.#first?.id !== id) this.#first = { id, at: this.#clock.now() };
    if (shut.has(String(first.token))) return 0;
    return Math.max(this.#clock.time() - Number(first.since), this.#clock.now() - this.#first!.at);
  }

  #find(out: CashOut) {
    return this.#db.prepare(`SELECT * FROM payment ${WHICH}`).get(...which(out)) as Row | undefined;
  }
}
