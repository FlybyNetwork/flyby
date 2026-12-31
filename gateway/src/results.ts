// What every account of a session won less what it lost, which the hub needs so that players can leave without the operator.
//
// It is added up from the tokens' events, up to one block for all. The operator and each council member keep their own. Without
// the file it's counted again from the first block. If the engine let old ones go, that can't be done, so none goes before it is in here.

import { existsSync, renameSync, rmSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { type ContractAddress, fromBase58, isThruputError, toBase58 } from "@thruputchain/client";
import { flyby_engine as token_events, thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import { type Client, connect, engineAddress } from "@flyby/sdk";
import { shares } from "./held.ts";
import type { Token } from "./sent.ts";
import { allOf, type EngineEvent, readEvents } from "./tail.ts";

const { MintEvent, TransferEvent } = thruput_erc20_if.v0_1.events;
const { ExitEvent, HoldEvent, HoldTimesEvent } = token_events.v0_1;

/** One transaction on Stellar writes at most 200 entries, and up to 100 new players cost about 2 XLM. */
export const MOST = 100;
/** Less than this is not posted by itself, or tiny amounts sent around would cost the operator more than they are worth. */
const LEAST = 10_000n;
/** The same for an account that the hub does not know yet, as each costs it about 0.02 XLM. */
const LEAST_NEW = 10_000_000n;
/** The largest amounts that a contract holds for others count, up to so many and one for each `LEAST` that it has. All of them are read
 * again when one changes, and nobody can push out another's without putting in more themselves. */
const MOST_HELD = 100_000;
/** Rows read at once when all are. */
const PAGE = 200;

/** An account's result, and what the hub was last told of it, if anything. */
export interface Change {
  token: string;
  player: string;
  result: bigint;
  said?: bigint;
  /** Nothing ever came from Stellar for it, so the hub has no entry to change yet. */
  isNew?: boolean;
}
const by = ({ result, said = 0n }: Change) => result - said;

const isWorth = (c: Change) => (by(c) < 0n ? -by(c) : by(c)) >= (c.isNew ? LEAST_NEW : LEAST);

/** The results to post next, at most `most`, and with at most `mostNew` new accounts that nobody waits for. The hub refuses results that
 * together are above zero, so losses go first and make room for wins. `room` is what those that it has leave of that, by token. */
export function pick(changes: Change[], room: Map<string, bigint>, waiting = new Set<string>(), mostNew = MOST, most = MOST) {
  const isWaiting = (c: Change) => waiting.has(idOf(c));
  const goes = (c: Change) => isWorth(c) || (by(c) !== 0n && isWaiting(c));
  const bySize = (a: Change, b: Change) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0);
  const wins = changes
    .filter((c) => by(c) > 0n && goes(c))
    .sort((a, b) => Number(isWaiting(b)) - Number(isWaiting(a)) || bySize(b, a));
  room = new Map(room);
  const add = (sums: Map<string, bigint>, token: string, amount: bigint) => sums.set(token, (sums.get(token) ?? 0n) + amount);
  const lacks = new Map([...room].map(([token, has]) => [token, -has]));
  for (const c of wins) add(lacks, c.token, by(c));
  for (const c of changes) if (by(c) < 0n && goes(c)) add(lacks, c.token, by(c));
  // Many tiny losses can make one win, which then needs them all.
  const losses = changes.filter((c) => by(c) < 0n && (goes(c) || lacks.get(c.token)! > 0n)).sort(bySize);
  for (const c of losses) if (!goes(c)) add(lacks, c.token, by(c));
  const picked: Change[] = [];
  const take = (c: Change) => {
    add(room, c.token, -by(c));
    picked.push(c);
  };
  // With places left for the wins, which is half of them if there are many.
  for (const c of losses.splice(0, Math.max(1, most >> 1, most - wins.length))) take(c);
  /** Tokens in which a win waits for more losses. Smaller ones would keep taking its room. */
  const full = new Set<string>();
  for (const c of wins) {
    if (picked.length >= most) break;
    if (full.has(c.token)) continue;
    if (c.isNew && !isWaiting(c) && mostNew-- <= 0) continue;
    if (by(c) <= (room.get(c.token) ?? 0n)) take(c);
    // Unless even all losses would not make room for it, as after a theft.
    else if (lacks.get(c.token)! <= 0n) full.add(c.token);
  }
  for (const c of losses) if (picked.length < most) take(c);
  return picked;
}

/** The hash of all that the session's contracts stored after a block. */
export async function stateAfter(client: Pick<Client, "getBlockByHeight">, block: bigint) {
  const head = await client.getBlockByHeight({ blockHeight: block });
  if (!head) throw new Error(`The engine does not have block ${block}`);
  return Buffer.from(typeof head.storageHash === "string" ? fromBase58(head.storageHash, 32) : head.storageHash);
}

export const idOf = ({ token, player }: { token: string; player: string }) => `${token} ${player}`;

/** What the hub has of one, if anything. */
export interface OnHub {
  token: string;
  player: string;
  result?: bigint;
}

/** `won` is what came from other accounts less what went to them, `other` the same for Stellar, and `part` what contracts hold for it less
 * what it holds for others. */
type Row = { token: string; player: string; won: string; other: string; part: string; came: number; said: string | null };
const resultOf = (row: Pick<Row, "won" | "part">) => BigInt(row.won) + BigInt(row.part);
const changeOf = (row: Row): Change => ({
  token: row.token,
  player: row.player,
  result: resultOf(row),
  ...(row.said !== null ? { said: BigInt(row.said) } : !row.came && { isNew: true }),
});

export interface Next {
  waiting?: Set<string>;
  mostNew?: number;
  without?: Set<string>;
  most?: number;
}

/** Not in two threads at once. */
export class Books {
  readonly #db: DatabaseSync;
  readonly #tokens: Map<string, string>;
  readonly #find: StatementSync;
  readonly #save: StatementSync;
  readonly #drop: StatementSync;

  constructor(file: string, tokens: Token[]) {
    this.#tokens = new Map(tokens.map((t) => [toBase58(t.engine), t.stellar]));
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS account (
        token TEXT, player TEXT, won TEXT NOT NULL, other TEXT NOT NULL, part TEXT NOT NULL, came INTEGER NOT NULL, said TEXT,
        gap REAL NOT NULL, PRIMARY KEY (token, player)
      ) WITHOUT ROWID;
      -- What the hub should be told, without the many that are too small for it.
      CREATE INDEX IF NOT EXISTS changed ON account (gap) WHERE gap <> 0 AND (came = 1 OR said IS NOT NULL);
      CREATE INDEX IF NOT EXISTS new ON account (gap) WHERE gap >= ${LEAST_NEW} AND came = 0 AND said IS NULL;
      CREATE TABLE IF NOT EXISTS held (
        token TEXT, holder TEXT, id TEXT, player TEXT, amount TEXT NOT NULL, times INTEGER NOT NULL, counts TEXT NOT NULL DEFAULT '0',
        PRIMARY KEY (token, holder, id, player)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS largest ON held (token, holder, LENGTH(amount) DESC, amount DESC, player, id);
      CREATE INDEX IF NOT EXISTS counting ON held (token, holder) WHERE counts <> '0';
      -- Holders whose parts are to be worked out again.
      CREATE TABLE IF NOT EXISTS moved (token TEXT, holder TEXT, PRIMARY KEY (token, holder)) WITHOUT ROWID;
      -- Whom the posts since the last known number were about.
      CREATE TABLE IF NOT EXISTS sent (token TEXT, player TEXT, PRIMARY KEY (token, player)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS times (
        token TEXT, holder TEXT, id TEXT, number INTEGER NOT NULL, times INTEGER NOT NULL, PRIMARY KEY (token, holder, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS note (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    `);
    this.#find = this.#db.prepare("SELECT token, player, won, other, part, came, said FROM account WHERE token = ? AND player = ?");
    this.#save = this.#db.prepare("INSERT OR REPLACE INTO account VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    this.#drop = this.#db.prepare("DELETE FROM account WHERE token = ? AND player = ?");
  }

  #note(name: string) {
    return BigInt((this.#db.prepare("SELECT value FROM note WHERE name = ?").get(name)?.value as string | undefined) ?? 0);
  }

  #write(name: string, value: bigint) {
    this.#db.prepare("INSERT OR REPLACE INTO note VALUES (?, ?)").run(name, String(value));
  }

  #together(step: () => void) {
    this.#db.exec("BEGIN");
    try {
      step();
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  /** The last block that is in it. */
  get height() {
    return this.#note("height");
  }

  /** The number of the last results on the hub, when it was last known what they say. */
  get number() {
    return this.#note("number");
  }

  #row(token: string, player: string): Row {
    return (this.#find.get(token, player) as Row | undefined) ?? { token, player, won: "0", other: "0", part: "0", came: 0, said: null };
  }

  /** `gap` is only for finding and sorting them, so it needn't be exact. */
  #put({ token, player, won, other, part, came, said }: Row) {
    const gap = Number(resultOf({ won, part }) - BigInt(said ?? 0));
    // Until all has been read from the hub, it may have something for one that has nothing here.
    if (this.#isKnown && !gap && !came && said === null && won === "0" && other === "0" && part === "0") this.#drop.run(token, player);
    else this.#save.run(token, player, won, other, part, came, said, gap);
  }

  get #isKnown() {
    return this.number > 0n;
  }

  /** Takes in all events of the tokens in the blocks after `height`, up to and including `upTo`. */
  add(events: EngineEvent[], upTo: bigint) {
    const moved = new Map<string, { token: string; player: string; won: bigint; other: bigint; came: boolean }>();
    const holds: ({ token: string; holder: string; id: string } & ({ player: string; amount: bigint } | { times: number }))[] = [];
    for (const { event } of events) {
      const token = this.#tokens.get(toBase58(event.address));
      if (!token) continue;
      const add = (account: ContractAddress, won: bigint, other: bigint, came = false) => {
        const player = toBase58(account);
        const now = moved.get(idOf({ token, player })) ?? { token, player, won: 0n, other: 0n, came };
        moved.set(idOf(now), { ...now, won: now.won + won, other: now.other + other, came: now.came || came });
      };
      const transfer = TransferEvent.decode(event);
      if (transfer) {
        const { amount } = transfer.fields;
        if (!amount) continue;
        add(transfer.topics.from, -amount, 0n);
        add(transfer.topics.to, amount, 0n);
        continue;
      }
      const mint = MintEvent.decode(event);
      if (mint?.fields.amount) add(mint.topics.to, 0n, mint.fields.amount, true);
      const exit = mint ? null : ExitEvent.decode(event);
      if (exit) add(exit.topics.player, 0n, -exit.fields.amount);
      const times = mint || exit ? null : HoldTimesEvent.decode(event);
      if (times) holds.push({ token, holder: toBase58(times.topics.holder), id: String(times.fields.id), times: Number(times.fields.times) });
      const hold = mint || exit || times ? null : HoldEvent.decode(event);
      if (hold) {
        const { id, amount } = hold.fields;
        holds.push({ token, holder: toBase58(hold.topics.holder), id: String(id), player: toBase58(hold.topics.player), amount });
      }
    }
    const hold = this.#db.prepare(`INSERT INTO held (token, holder, id, player, amount, times) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET amount = excluded.amount, times = excluded.times`);
    const drop = this.#db.prepare("DELETE FROM held WHERE token = ? AND holder = ? AND id = ? AND player = ? RETURNING player, counts");
    const dropAll = this.#db.prepare("DELETE FROM held WHERE token = ? AND holder = ? AND id = ? RETURNING player, counts");
    const isHolder = this.#db.prepare("SELECT 1 FROM held WHERE token = ? AND holder = ? LIMIT 1");
    const touch = this.#db.prepare("INSERT OR IGNORE INTO moved VALUES (?, ?)");
    const isHeld = this.#db.prepare("SELECT 1 FROM held WHERE token = ? AND holder = ? AND id = ? LIMIT 1");
    const multiply = this.#db.prepare(`INSERT INTO times VALUES (?, ?, ?, 1, ?)
      ON CONFLICT DO UPDATE SET number = number + 1, times = excluded.times`);
    const number = this.#db.prepare("SELECT number FROM times WHERE token = ? AND holder = ? AND id = ?");
    const forget = this.#db.prepare("DELETE FROM times WHERE token = ? AND holder = ? AND id = ?");
    this.#together(() => {
      for (const { token, player, won, other, came } of moved.values()) {
        const now = this.#row(token, player);
        this.#put({ ...now, won: String(BigInt(now.won) + won), other: String(BigInt(now.other) + other), came: came ? 1 : now.came });
        if (isHolder.get(token, player)) touch.run(token, player);
      }
      for (const h of holds) {
        const which = [h.token, h.holder, h.id] as const;
        let gone: { player: string; counts: string }[] = [];
        if ("times" in h) {
          // Final for what was said so far. Only a new `hold_for` counts again.
          if (h.times === 0) gone = dropAll.all(...which) as typeof gone;
          else if (isHeld.get(...which)) multiply.run(...which, h.times);
        } else if (h.amount > 0n) {
          hold.run(...which, h.player, String(h.amount), (number.get(...which)?.number as number | undefined) ?? 0);
        } else gone = drop.all(...which, h.player) as typeof gone;
        this.#give(h.token, h.holder, new Map(gone.map(({ player, counts }) => [player, -BigInt(counts)])));
        if (("times" in h ? h.times === 0 : h.amount <= 0n) && !isHeld.get(...which)) forget.run(...which);
        touch.run(h.token, h.holder);
      }
      this.#write("height", upTo);
    });
  }

  /** Counts so much more of what `holder` has for each of these. */
  #give(token: string, holder: string, more: Map<string, bigint>) {
    let all = 0n;
    for (const [player, amount] of more) {
      if (!amount) continue;
      const row = this.#row(token, player);
      this.#put({ ...row, part: String(BigInt(row.part) + amount) });
      all += amount;
    }
    if (!all) return;
    const own = this.#row(token, holder);
    this.#put({ ...own, part: String(BigInt(own.part) - all) });
  }

  /** Works out anew what counts of all that a holder said, for those where anything changed. What a contract holds for others is theirs and
   * not its own. */
  #settle() {
    const all = this.#db.prepare("SELECT token, holder FROM moved").all() as { token: string; holder: string }[];
    if (!all.length) return;
    // Only what was said before the last `times` counts that often.
    const said = this.#db.prepare(`SELECT player, id, amount, CASE WHEN t.number > h.times THEN t.times ELSE 1 END AS times
      FROM held h LEFT JOIN times t USING (token, holder, id) WHERE token = ? AND holder = ?
      ORDER BY LENGTH(amount) DESC, amount DESC, player, id LIMIT ?`);
    const counting = this.#db.prepare("SELECT player, id, counts FROM held WHERE token = ? AND holder = ? AND counts <> '0'");
    const count = this.#db.prepare("UPDATE held SET counts = ? WHERE token = ? AND holder = ? AND id = ? AND player = ?");
    this.#together(() => {
      for (const { token, holder } of all) {
        const { won, other } = this.#row(token, holder);
        const has = BigInt(won) + BigInt(other);
        const most = has / LEAST < MOST_HELD ? Number(has / LEAST) : MOST_HELD;
        const lines = said.all(token, holder, Math.max(0, most)) as { player: string; id: string; amount: string; times: number }[];
        const now = shares(has, new Map(lines.map((l) => [`${l.player} ${l.id}`, BigInt(l.amount) * BigInt(l.times)])));
        const before = new Map((counting.all(token, holder) as { player: string; id: string; counts: string }[]).map((l) => [`${l.player} ${l.id}`, BigInt(l.counts)]));
        const more = new Map<string, bigint>();
        for (const line of new Set([...now.keys(), ...before.keys()])) {
          const [counts, was] = [now.get(line) ?? 0n, before.get(line) ?? 0n];
          if (counts === was) continue;
          const [player, id] = line.split(" ") as [string, string];
          count.run(String(counts), token, holder, id, player);
          more.set(player, (more.get(player) ?? 0n) + counts - was);
        }
        this.#give(token, holder, more);
      }
      this.#db.exec("DELETE FROM moved");
    });
  }

  /** Every account's result, or those of the next few after one. */
  results(after?: { token: string; player: string }, most = -1): Change[] {
    this.#settle();
    return (this.#db.prepare(`SELECT token, player, won, other, part, came, said FROM account WHERE (token, player) > (?, ?) ORDER BY token, player LIMIT ?`)
      .all(after?.token ?? "", after?.player ?? "", most) as Row[]).map(changeOf);
  }

  /** What to post next, how many are due in all, with the tiny losses that a win needs, and the ids of the `wins` that all losses cover.
   * `waiting` has the ids of those who wait for it, and `without` of those whom the hub refuses. Reads only what changed: anyone can make
   * millions of accounts. */
  next({ waiting = new Set(), mostNew = MOST, without, most }: Next = {}) {
    this.#settle();
    const rows = [
      ...this.#db.prepare("SELECT * FROM account WHERE gap <> 0 AND (came = 1 OR said IS NOT NULL)").all(),
      ...this.#db.prepare(`SELECT * FROM account WHERE gap >= ${LEAST_NEW} AND came = 0 AND said IS NULL ORDER BY gap DESC LIMIT ?`).all(mostNew),
    ] as Row[];
    const changes = new Map(rows.map((row) => [idOf(row), changeOf(row)]));
    for (const id of waiting) {
      const one = this.find(id);
      if (one) changes.set(id, one);
    }
    for (const id of without ?? []) changes.delete(id);
    const all = [...changes.values()];
    const room = new Map([...this.#tokens.values()].map((token) => [token, -this.#note(`said ${token}`)]));
    const whole = pick(all, room, waiting, mostNew, Infinity);
    const wins = whole.filter((c) => by(c) > 0n).map(idOf);
    return { changes: pick(all, room, waiting, mostNew, most), due: new Set([...all.filter(isWorth), ...whole]).size, wins };
  }

  find(id: string): Change | undefined {
    this.#settle();
    const [token, player] = id.split(" ") as [string, string];
    const row = this.#find.get(token, player) as Row | undefined;
    return row && changeOf(row);
  }

  /** Notes whom the next post is about. If its answer gets lost, only these have to be asked about. */
  sending(players: { token: string; player: string }[]) {
    const put = this.#db.prepare("INSERT OR IGNORE INTO sent VALUES (?, ?)");
    this.#together(() => players.forEach(({ token, player }) => put.run(token, player)));
  }

  sent() {
    return (this.#db.prepare("SELECT token, player FROM sent").all() as { token: string; player: string }[]).map((s) => this.find(idOf(s)) ?? { ...s, result: 0n, isNew: true });
  }

  /** What the hub has of these, or of nobody but them after `everything`. */
  told(number: bigint, results: OnHub[], everything = false) {
    this.#together(() => {
      const wasKnown = this.#isKnown;
      if (number !== this.number) this.#db.exec("DELETE FROM sent");
      this.#write("number", number);
      const sums = new Map([...this.#tokens.values()].map((token) => [token, everything ? 0n : this.#note(`said ${token}`)]));
      const say = (row: Row, said: string | null) => {
        sums.set(row.token, (sums.get(row.token) ?? 0n) + BigInt(said ?? 0) - (everything ? 0n : BigInt(row.said ?? 0)));
        this.#put({ ...row, said });
      };
      if (everything) {
        const now = new Set(results.flatMap((r) => (r.result === undefined ? [] : idOf(r))));
        const old = this.#db.prepare("SELECT token, player FROM account WHERE said IS NOT NULL").all() as { token: string; player: string }[];
        for (const { token, player } of old) if (!now.has(idOf({ token, player }))) say(this.#row(token, player), null);
      }
      for (const { token, player, result } of results) if (!everything || result !== undefined) say(this.#row(token, player), result === undefined ? null : String(result));
      for (const [token, sum] of sums) this.#write(`said ${token}`, sum);
      if (!wasKnown || everything) this.#db.exec("DELETE FROM account WHERE gap = 0 AND came = 0 AND said IS NULL AND won = '0' AND other = '0' AND part = '0'");
    });
  }

  /** Whether each of these is what this session's events say at `height`. Returns the first that isn't. */
  wrong(results: { token: string; player: string; result: bigint }[]) {
    return results.find((r) => (this.find(idOf(r))?.result ?? 0n) !== r.result);
  }

  close() {
    this.#db.close();
  }
}

/** Reads on until `books` has everything up to and including `height` and nothing after it, or until this many milliseconds are over,
 * as there can be a whole session to read. Returns the block it has come to. */
export async function countTo(books: Books, client: Client, tokens: Token[], height: bigint, ms: number) {
  const topic0 = [MintEvent, TransferEvent, ExitEvent, HoldEvent, HoldTimesEvent].map((e) => e.signature);
  const wanted = allOf(tokens.map((t) => t.engine)).map((f) => ({ ...f, topics: { topic0 } }));
  for (const end = performance.now() + ms; books.height < height && performance.now() < end; ) {
    const read = await readEvents(client, wanted, books.height + 1n).catch(async (e) => {
      if (!isThruputError(e, "nativeRpcError") || e.context.data?.kind !== "historyUnavailable") throw e;
      // The engine doesn't say it in the error.
      const { oldestIndexedBlockHeight } = await client.getEvents({ filters: wanted.slice(0, 1), limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } });
      throw oldestIndexedBlockHeight > books.height + 1n ? new Error(COUNT_LOST) : e;
    });
    const upTo = read.upTo < height ? read.upTo : height;
    if (upTo > books.height) books.add(read.events.filter((e) => e.blockHeight <= upTo), upTo);
    else await sleep(5);
  }
  return books.height;
}
const COUNT_MS = 500;
export const COUNT_LOST = "The count of what players won lacks blocks that are gone. It is in results-….db: put that file back from the newest backup, without the -wal and -shm files beside it";
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

type Ask =
  | { what: "count"; height: bigint }
  | { what: "next"; how: Next }
  | { what: "told"; number: bigint; results: OnHub[]; everything?: boolean }
  | { what: "check"; height: bigint; results: { token: string; player: string; result: bigint }[] }
  | { what: "find"; id: string }
  | { what: "some"; after?: { token: string; player: string } }
  | { what: "sending"; players: { token: string; player: string }[] }
  | { what: "sent" }
  | { what: "number" };

/** Books on a thread of their own, as adding up a busy session's transfers would hold up its calls. One question at a time. */
export function openBooks(url: string, file: string, tokens: Token[]) {
  const waiting = new Map<number, { done: (value: any) => void; fail: (why: unknown) => void }>();
  let asked = 0;
  let worker: Worker | undefined;
  let isClosed = false;
  const start = () => {
    const started = new Worker(new URL(import.meta.url), { workerData: { books: { url, file, tokens: tokens.map((t) => ({ stellar: t.stellar, engine: toBase58(t.engine) })) } } });
    started.unref();
    started.on("message", ({ id, value, why }) => {
      const one = waiting.get(id);
      waiting.delete(id);
      if (why === undefined) one?.done(value);
      else one?.fail(new Error(why));
    });
    const ended = (why: unknown) => {
      if (worker === started) worker = undefined;
      for (const { fail } of waiting.values()) fail(why);
      waiting.clear();
    };
    started.on("error", ended);
    started.on("exit", () => worker === started && ended(new Error("The count of results has stopped")));
    return started;
  };
  const ask = <T>(question: Ask) =>
    new Promise<T>((done, fail) => {
      if (isClosed) return fail(new Error("The count of results is closed"));
      const id = asked++;
      waiting.set(id, { done, fail });
      (worker ??= start()).postMessage({ id, question });
    });
  const count = (height: bigint) => ask<bigint>({ what: "count", height });
  return {
    /** Goes on for up to half a second, and returns the block it has come to. That can be a later one, if it was there before. */
    count,
    /** As of the block it has come to, which goes with them: another question may have moved it on. */
    next: (how: Next) => ask<{ changes: Change[]; due: number; wins: string[]; block: bigint }>({ what: "next", how }),
    told: (number: bigint, results: OnHub[], everything?: boolean) => ask<void>({ what: "told", number, results, everything }),
    /** Counts like `count`, and once it has come to that block and no further, names the first of these that isn't so. In one go, or another question could move it on in between. */
    check: (height: bigint, results: { token: string; player: string; result: bigint }[]) => ask<{ at: bigint; wrong?: { token: string; player: string } }>({ what: "check", height, results }),
    find: (id: string) => ask<Change | undefined>({ what: "find", id }),
    /** The next few that it knows, after this one. None if there are no more. */
    some: (after?: { token: string; player: string }) => ask<Change[]>({ what: "some", after }),
    sending: (players: { token: string; player: string }[]) => ask<void>({ what: "sending", players }),
    /** Whom the posts since the last known number were about. */
    sent: () => ask<Change[]>({ what: "sent" }),
    /** The number of the last results that `told` was given. */
    number: () => ask<bigint>({ what: "number" }),
    stop: async () => {
      isClosed = true;
      await worker?.terminate();
    },
  };
}
export type OpenBooks = ReturnType<typeof openBooks>;

if (workerData?.books && parentPort) {
  const port = parentPort;
  const { url, file } = workerData.books as { url: string; file: string };
  const tokens = (workerData.books.tokens as { stellar: string; engine: string }[]).map((t) => ({ stellar: t.stellar, engine: engineAddress(t.engine) }));
  let books: Books;
  try {
    books = new Books(file, tokens);
  } catch (e) {
    // Damaged. All that is in it can be counted again, unless the session has let blocks go. So the first one is put aside.
    if (![SQLITE_CORRUPT, SQLITE_NOTADB].includes((e as { errcode?: number }).errcode!)) throw e;
    const aside = `${file}.damaged`, isFirst = !existsSync(aside);
    for (const end of ["-wal", "-shm", ""]) {
      if (isFirst && existsSync(file + end)) renameSync(file + end, aside + end);
      else rmSync(file + end, { force: true });
    }
    books = new Books(file, tokens);
  }
  let client: Promise<Client> | undefined;
  const count = async (height: bigint) => {
    client ??= connect(url).catch((e) => {
      client = undefined;
      throw e;
    });
    return countTo(books, await client, tokens, height, COUNT_MS);
  };
  const answer = async (question: Ask) => {
    switch (question.what) {
      case "count": return count(question.height);
      case "next": return { ...books.next(question.how), block: books.height };
      case "told": return books.told(question.number, question.results, question.everything);
      case "check": {
        const at = await count(question.height);
        return { at, wrong: at === question.height ? books.wrong(question.results) : undefined };
      }
      case "find": return books.find(question.id);
      case "some": return books.results(question.after, PAGE);
      case "sending": return books.sending(question.players.map(({ token, player }) => ({ token, player })));
      case "sent": return books.sent();
      case "number": return books.number;
    }
  };
  let turn: Promise<unknown> = Promise.resolve();
  port.on("message", ({ id, question }: { id: number; question: Ask }) => {
    turn = turn.then(async () => {
      try {
        port.postMessage({ id, value: await answer(question) });
      } catch (e) {
        port.postMessage({ id, why: e instanceof Error ? e.message : String(e) });
      }
    });
  });
}
