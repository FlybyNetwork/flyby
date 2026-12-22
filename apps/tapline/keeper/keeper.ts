// Runs a Tapline market through a public Flyby gateway: deploys and funds it
// once, then opens and closes columns and settles taps. All it does after the
// funding is allowed to anyone, so a second keeper can take over.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { deploy, engineAddress, type Flyby, gas, run, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import { COLUMNS, columnAt, type OpenTap, ROW, tapKey, XLM } from "../src/market.ts";
import { decodeEvent, Tapline } from "../src/tapline.ts";

const CODE = new URL("../../../contracts/engine/tapline.rv32a", import.meta.url);
/** Opening is refused within a second of the start; this leaves time to spare. */
const FIRST = 2;

interface Saved {
  stellar: string;
  engine: string;
  app?: string;
  funded?: boolean;
  /** Every tap made before this block has been settled. */
  block?: number;
  /** Columns opened and not yet closed. */
  columns: number[];
}

export interface KeeperOptions {
  /** Keys and progress; reusing it resumes the same market. */
  file: string;
  pool: bigint;
  leastStake: bigint;
  report: (event: Record<string, unknown>) => void;
}

export async function startKeeper(flyby: Flyby, options: KeeperOptions) {
  const saved = load(options.file);
  const store = () => save(options.file, saved);
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const feed = engineAddress(flyby.status.feeds[0]!.engine);
  const app = await setUp(flyby, wallet, feed, saved, options, store);
  const { client } = flyby;
  const view = { client, address: app };

  const taps = new Map<string, OpenTap & { block: number }>();
  const busy = new Set<string>();
  const report = options.report;

  /** Does a job unless it is under way; a failed one is due again next round.
   * True if it failed, so what it was about needs another look. */
  async function once(job: string, invocation: Invocation, done: () => void) {
    if (busy.has(job)) return false;
    busy.add(job);
    try {
      await run(wallet, invocation, Tapline.v0_1.close);
      done();
      return false;
    } catch (e) {
      report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
      await sleep(200);
      return true;
    } finally {
      busy.delete(job);
    }
  }

  function settle(tap: OpenTap) {
    const { column, row, player } = tap;
    const key = tapKey(tap);
    const invocation = Tapline.v0_1.settle.invocation(app, gas(), { column, row, player });
    void once(`settle ${key}`, invocation, () => taps.delete(key)).then(async (failed) => {
      // Someone else may have settled it first.
      if (!failed || !taps.has(key)) return;
      const left = await Tapline.v0_1.tapOf.view({ ...view, args: { column, row, player } });
      if (!left.value) taps.delete(key);
    }).catch(() => {});
  }

  function take(event: ReturnType<typeof decodeEvent>, block: number) {
    if (!event) return;
    const tap = { ...event.fields, player: event.topics.player };
    if (event.name === "TapEvent") taps.set(tapKey(tap), { ...tap, block });
    else taps.delete(tapKey(tap));
  }

  /** Finds taps made while this was not listening. */
  async function catchUp() {
    let cursor: string | null = null;
    do {
      const filters = [{ addresses: [app] }];
      const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor
          ? { filters, cursor }
          : {
              filters,
              start: {
                order: "ascending",
                anchor: { kind: "atHeight", blockHeight: BigInt(saved.block ?? 0) },
              },
            },
      );
      for (const { event, blockHeight } of page.events) take(decodeEvent(event), Number(blockHeight));
      cursor = page.nextCursor;
    } while (cursor);
  }

  let last = 0n;
  let newest = 0;
  let caughtUp = false;
  const unfollow = flyby.follow({
    contracts: [app, feed],
    connected: () => {
      caughtUp = false;
      catchUp().then(
        () => {
          caughtUp = true;
        },
        (e) => report({ kind: "retrying", job: "catch up", why: String(e) }),
      );
    },
    take: (events) => {
      for (const { contract, topics, data, block } of events) {
        newest = Math.max(newest, block);
        if (contract === toBase58(app)) {
          take(decodeEvent({ topics, data }), block);
          continue;
        }
        const price = flyby_engine.v0_1.PriceEvent.decode({ topics, data })?.fields.price;
        if (price === undefined) continue;
        const [low, high] = last && last < price ? [last, price] : [price, last || price];
        last = price;
        const now = BigInt(columnAt(Date.now()));
        for (const tap of taps.values()) {
          if (tap.column === now && tap.row >= low / ROW && tap.row <= high / ROW) settle(tap);
        }
      }
    },
  });

  const timer = setInterval(() => {
    const now = columnAt(Date.now());
    for (let column = now + FIRST; column <= now + COLUMNS; column++) {
      if (saved.columns.includes(column)) continue;
      const open = Tapline.v0_1.open.invocation(app, gas(), { column: BigInt(column) });
      void once(`open ${column}`, open, () => {
        saved.columns.push(column);
        store();
      }).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const column of saved.columns.filter((c) => c <= now)) {
      const close = Tapline.v0_1.close.invocation(app, gas(), { column: BigInt(column) });
      void once(`close ${column}`, close, () => forget(column)).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const tap of taps.values()) if (tap.column < now) settle(tap);
    if (caughtUp && newest) {
      saved.block = Math.min(newest, ...[...taps.values()].map((t) => t.block));
    }
  }, 250);
  const saver = setInterval(store, 5000);

  function forget(column: number) {
    saved.columns = saved.columns.filter((c) => c !== column);
    store();
  }

  /** Someone else may have opened or closed it; the contract knows. */
  async function reconcile(column: number) {
    try {
      const { value } = await Tapline.v0_1.room.view({ ...view, args: { column: BigInt(column) } });
      const known = saved.columns.includes(column);
      if (value === null) {
        if (known && column <= columnAt(Date.now())) forget(column);
      } else if (!known) {
        saved.columns.push(column);
        store();
      }
    } catch {}
  }

  return {
    app,
    openTaps: () => taps.size,
    stop: async () => {
      unfollow();
      clearInterval(timer);
      clearInterval(saver);
      while (busy.size) await sleep(20);
      store();
    },
  };
}

async function setUp(
  flyby: Flyby,
  wallet: ReturnType<Flyby["wallet"]>,
  feed: ContractAddress,
  saved: Saved,
  { pool, leastStake, report }: KeeperOptions,
  store: () => void,
) {
  const me = wallet.account.address;
  const token = flyby.status.tokens[0]!;
  const coin = engineAddress(token.engine);
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  if (!saved.app) {
    await flyby.faucet(me, owner.publicKey());
    const app = await deploy(wallet, readFileSync(CODE), 150n * TOKEN, (at) =>
      Tapline.v0_1.initialize.invocation(at, gas(), {
        owner: me,
        token: coin,
        feed,
        row: ROW,
        leastStake,
      }),
    );
    saved.app = toBase58(app);
    store();
    report({ kind: "deployed", app: saved.app });
  }
  const app = engineAddress(saved.app);
  if (!saved.funded) {
    if ((await flyby.balance(coin, me)) < pool) {
      const hash = await flyby.deposit(owner, token.stellar, me, pool);
      report({ kind: "deposited", pool: Number(pool / XLM), hash });
      for (let i = 0; (await flyby.balance(coin, me)) < pool; i++) {
        if (i > 600) throw new Error("The pool's deposit did not arrive");
        await sleep(100);
      }
    }
    await flyby.approve(wallet, coin, app, pool);
    await run(wallet, Tapline.v0_1.fund.invocation(app, gas(), { amount: pool }));
    saved.funded = true;
    store();
  }
  return app;
}

function load(file: string): Saved {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const seed = () => randomBytes(32).toString("hex");
  const fresh = { stellar: seed(), engine: seed(), columns: [] };
  save(file, fresh);
  return fresh;
}

function save(file: string, value: Saved) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.new`, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}
