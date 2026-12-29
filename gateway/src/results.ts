// What every account of a session won less what it lost, which the hub needs so that players can leave without the operator.
//
// It is added up from the tokens' events, up to one block for all. The operator and each council member keep their own. Without
// the file it's counted again from the first block. If the engine let old ones go, that can't be done, so none goes before it is in here.

import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { type ContractAddress, fromBase58, toBase58 } from "@thruputchain/client";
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
const LEAST_NEW = 1_000_000n;
/** A contract that says of more owners than this what it holds for them is not listened to. Each row costs time in every round. */
const MOST_HELD = 10_000;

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

/** The results to post next, no more than fit in one transaction, and with at most `mostNew` new accounts that nobody waits for.
 * The hub refuses results that together are above zero, so losses go first and make room for wins. */
export function pick(changes: Change[], waiting = new Set<string>(), mostNew = MOST, most = MOST) {
  const isWaiting = (c: Change) => waiting.has(idOf(c));
  const isWorth = (c: Change) => {
    const size = by(c) < 0n ? -by(c) : by(c);
    return size >= (c.isNew ? LEAST_NEW : LEAST) || (size > 0n && isWaiting(c));
  };
  const bySize = (a: Change, b: Change) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0);
  const wins = changes
    .filter((c) => by(c) > 0n && isWorth(c))
    .sort((a, b) => Number(isWaiting(b)) - Number(isWaiting(a)) || bySize(b, a));
  const room = new Map<string, bigint>();
  const add = (sums: Map<string, bigint>, token: string, amount: bigint) => sums.set(token, (sums.get(token) ?? 0n) + amount);
  for (const { token, said = 0n } of changes) add(room, token, -said);
  const lacks = new Map([...room].map(([token, has]) => [token, -has]));
  for (const c of wins) add(lacks, c.token, by(c));
  for (const c of changes) if (by(c) < 0n && isWorth(c)) add(lacks, c.token, by(c));
  // Many tiny losses can make one win, which then needs them all.
  const losses = changes.filter((c) => by(c) < 0n && (isWorth(c) || lacks.get(c.token)! > 0n)).sort(bySize);
  for (const c of losses) if (!isWorth(c)) add(lacks, c.token, by(c));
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
    if (by(c) <= room.get(c.token)!) take(c);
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

/** What the hub has of one. With a result under `least` it would have been paid more than it had, which the hub refuses. */
export interface OnHub {
  token: string;
  player: string;
  result?: bigint;
  least?: bigint;
}

type Row = { token: string; player: string; won: string; other: string; came: number; said: string | null; least: string | null };

/** Not in two threads at once. */
export class Books {
  readonly #db: DatabaseSync;
  readonly #tokens: Map<string, string>;

  constructor(file: string, tokens: Token[]) {
    this.#tokens = new Map(tokens.map((t) => [toBase58(t.engine), t.stellar]));
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS account (
        token TEXT, player TEXT, won TEXT NOT NULL DEFAULT '0', other TEXT NOT NULL DEFAULT '0',
        came INTEGER NOT NULL DEFAULT 0, said TEXT, least TEXT, PRIMARY KEY (token, player)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS held (
        token TEXT, holder TEXT, id TEXT, player TEXT, amount TEXT NOT NULL, times INTEGER NOT NULL, PRIMARY KEY (token, holder, id, player)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS times (
        token TEXT, holder TEXT, id TEXT, number INTEGER NOT NULL, times INTEGER NOT NULL, PRIMARY KEY (token, holder, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS note (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    `);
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
        add(transfer.topics.from, -amount, 0n);
        add(transfer.topics.to, amount, 0n);
        continue;
      }
      const mint = MintEvent.decode(event);
      if (mint) add(mint.topics.to, 0n, mint.fields.amount, true);
      const exit = mint ? null : ExitEvent.decode(event);
      if (exit) add(exit.topics.player, 0n, -exit.fields.amount);
      const times = mint || exit ? null : HoldTimesEvent.decode(event);
      if (times) holds.push({ token, holder: toBase58(times.topics.holder), id: String(times.fields.id), times: Number(times.fields.times) });
      const hold = mint || exit || times ? null : HoldEvent.decode(event);
      if (hold) {
        const { id, amount } = hold.fields;
        holds.push({ token, holder: toBase58(hold.topics.holder), id: String(id), player: toBase58(hold.topics.player), amount });
        // So that the player has a row, too.
        add(hold.topics.player, 0n, 0n);
      }
    }
    const find = this.#db.prepare("SELECT won, other FROM account WHERE token = ? AND player = ?");
    const put = this.#db.prepare(`INSERT INTO account (token, player, won, other, came) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET won = excluded.won, other = excluded.other, came = MAX(came, excluded.came)`);
    const hold = this.#db.prepare("INSERT OR REPLACE INTO held VALUES (?, ?, ?, ?, ?, ?)");
    const drop = this.#db.prepare("DELETE FROM held WHERE token = ? AND holder = ? AND id = ? AND player = ?");
    const dropAll = this.#db.prepare("DELETE FROM held WHERE token = ? AND holder = ? AND id = ?");
    const isHeld = this.#db.prepare("SELECT 1 FROM held WHERE token = ? AND holder = ? AND id = ? LIMIT 1");
    const multiply = this.#db.prepare(`INSERT INTO times VALUES (?, ?, ?, 1, ?)
      ON CONFLICT DO UPDATE SET number = number + 1, times = excluded.times`);
    const number = this.#db.prepare("SELECT number FROM times WHERE token = ? AND holder = ? AND id = ?");
    const forget = this.#db.prepare("DELETE FROM times WHERE token = ? AND holder = ? AND id = ?");
    this.#together(() => {
      for (const { token, player, won, other, came } of moved.values()) {
        const now = find.get(token, player) as Pick<Row, "won" | "other"> | undefined;
        put.run(token, player, String(BigInt(now?.won ?? 0) + won), String(BigInt(now?.other ?? 0) + other), Number(came));
      }
      for (const h of holds) {
        const which = [h.token, h.holder, h.id] as const;
        if ("times" in h) {
          // Final for what was said so far. Only a new `hold_for` counts again.
          if (h.times === 0) dropAll.run(...which);
          else if (isHeld.get(...which)) multiply.run(...which, h.times);
        } else if (h.amount > 0n) {
          hold.run(...which, h.player, String(h.amount), (number.get(...which)?.number as number | undefined) ?? 0);
        } else drop.run(...which, h.player);
        if (("times" in h ? h.times === 0 : h.amount <= 0n) && !isHeld.get(...which)) forget.run(...which);
      }
      this.#write("height", upTo);
    });
  }

  /** Every account's result. What a contract holds for others is theirs and not its own. */
  results(): Change[] {
    const rows = this.#db.prepare("SELECT * FROM account").all() as Row[];
    const extra = new Map<string, bigint>();
    const give = (token: string, player: string, amount: bigint) => {
      const id = idOf({ token, player });
      extra.set(id, (extra.get(id) ?? 0n) + amount);
    };
    const holders = this.#db.prepare("SELECT token, holder, COUNT(*) AS count FROM held GROUP BY token, holder").all() as { token: string; holder: string; count: number }[];
    // Only what was said before the last `times` counts that often.
    const said = this.#db.prepare(`SELECT player, id, amount, CASE WHEN t.number > h.times THEN t.times ELSE 1 END AS times
      FROM held h LEFT JOIN times t USING (token, holder, id) WHERE token = ? AND holder = ?`);
    const has = this.#db.prepare("SELECT won, other FROM account WHERE token = ? AND player = ?");
    for (const { token, holder, count } of holders) {
      if (count > MOST_HELD) continue;
      const own = has.get(token, holder) as Pick<Row, "won" | "other"> | undefined;
      const lines = said.all(token, holder) as { player: string; id: string; amount: string; times: number }[];
      const parts = shares(own ? BigInt(own.won) + BigInt(own.other) : 0n, new Map(lines.map((l) => [`${l.player} ${l.id}`, BigInt(l.amount) * BigInt(l.times)])));
      for (const { player, id } of lines) {
        const part = parts.get(`${player} ${id}`) ?? 0n;
        give(token, player, part);
        give(token, holder, -part);
      }
    }
    return rows.map(({ token, player, won, came, said }) => ({
      token,
      player,
      result: BigInt(won) + (extra.get(idOf({ token, player })) ?? 0n),
      ...(said !== null ? { said: BigInt(said) } : !came && { isNew: true }),
    }));
  }

  /** Results as the hub takes them. It paid someone too much only if the operator's key was in other hands, and that must not hold up the rest. */
  #postable() {
    const least = new Map((this.#db.prepare("SELECT token, player, least FROM account WHERE least IS NOT NULL").all() as Row[]).map((r) => [idOf(r), BigInt(r.least!)]));
    return this.results().map((c) => {
      const lowest = least.get(idOf(c));
      return lowest !== undefined && c.result < lowest ? { ...c, result: lowest } : c;
    });
  }

  /** What to post next. `waiting` has the ids of those who wait for it. */
  next(waiting?: Set<string>, mostNew?: number) {
    return pick(this.#postable(), waiting, mostNew);
  }

  /** Whether this one has won more than the hub knows. */
  gains(id: string) {
    const change = this.#postable().find((c) => idOf(c) === id);
    return !!change && by(change) > 0n;
  }

  /** What the hub was told, by us or, after `everything`, by whoever could sign it. */
  told(number: bigint, results: OnHub[], everything = false) {
    const put = this.#db.prepare(`INSERT INTO account (token, player, said, least) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET said = excluded.said, least = IFNULL(excluded.least, least)`);
    this.#together(() => {
      if (everything) this.#db.exec("UPDATE account SET said = NULL, least = NULL");
      for (const { token, player, result, least } of results) if (result !== undefined) put.run(token, player, String(result), least === undefined ? null : String(least));
      this.#write("number", number);
    });
  }

  /** Whether each of these is what this session's events say at `height`. Returns the first that isn't. */
  wrong(results: { token: string; player: string; result: bigint }[]) {
    const all = new Map(this.results().map((c) => [idOf(c), c.result]));
    return results.find((r) => all.get(idOf(r)) !== r.result);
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
  for (const end = Date.now() + ms; books.height < height && Date.now() < end; ) {
    const read = await readEvents(client, wanted, books.height + 1n);
    const upTo = read.upTo < height ? read.upTo : height;
    if (upTo > books.height) books.add(read.events.filter((e) => e.blockHeight <= upTo), upTo);
    else await sleep(5);
  }
  return books.height;
}
const COUNT_MS = 500;

type Ask =
  | { what: "count"; height: bigint }
  | { what: "next"; waiting?: Set<string>; mostNew?: number }
  | { what: "told"; number: bigint; results: OnHub[]; everything?: boolean }
  | { what: "wrong"; results: { token: string; player: string; result: bigint }[] }
  | { what: "gains"; id: string }
  | { what: "everyone" }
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
    /** Until the blocks before this one are counted, so that they can go. */
    countBefore: async (block: number, signal: AbortSignal) => {
      while (await count(BigInt(block - 1)) < BigInt(block - 1)) signal.throwIfAborted();
    },
    next: (waiting?: Set<string>, mostNew?: number) => ask<Change[]>({ what: "next", waiting, mostNew }),
    told: (number: bigint, results: OnHub[], everything?: boolean) => ask<void>({ what: "told", number, results, everything }),
    wrong: (results: { token: string; player: string; result: bigint }[]) => ask<{ token: string; player: string } | undefined>({ what: "wrong", results }),
    gains: (id: string) => ask<boolean>({ what: "gains", id }),
    /** Everyone it knows, by token. */
    everyone: () => ask<{ token: string; player: string }[]>({ what: "everyone" }),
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
  const books = new Books(file, tokens);
  let client: Promise<Client> | undefined;
  const answer = async (question: Ask) => {
    switch (question.what) {
      case "count":
        client ??= connect(url).catch((e) => {
          client = undefined;
          throw e;
        });
        return countTo(books, await client, tokens, question.height, COUNT_MS);
      case "next": return books.next(question.waiting, question.mostNew);
      case "told": return books.told(question.number, question.results, question.everything);
      case "wrong": return books.wrong(question.results);
      case "gains": return books.gains(question.id);
      case "everyone": return books.results().map(({ token, player }) => ({ token, player }));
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
