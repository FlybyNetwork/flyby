// Runs a Tapline market through a public Flyby gateway: deploys and funds it
// once, then opens and closes columns and settles taps. All it does after the
// funding is allowed to anyone, so a second keeper can take over.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { deploy, engineAddress, type Flyby, friendbot, gas, openRpc, run, sendOnce, type StellarNetwork, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import { lasting, load, save } from "../../saved.ts";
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
  /** The pool's deposit, so that a restart does not make a second one. */
  deposit?: string;
  /** Every tap made and column opened before this block has been settled or closed. */
  block?: number;
}

export interface KeeperOptions {
  /** Keys and progress; reusing it resumes the same market. */
  file: string;
  pool: bigint;
  leastStake: bigint;
  report: (event: Record<string, unknown>) => void;
}

export async function startKeeper(flyby: Flyby, options: KeeperOptions) {
  const saved = load(options.file, fresh);
  const store = () => save(options.file, saved);
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const feed = engineAddress(flyby.status.feeds[0]!.engine);
  const app = await setUp(flyby, wallet, feed, saved, options, store);
  const { client } = flyby;
  const view = { client, address: app };

  const taps = new Map<string, OpenTap & { block: number }>();
  /** Open columns, and the block each opened in. */
  const columns = new Map<number, number>();
  const busy = new Set<string>();
  const report = options.report;

  /** Does a job unless it is under way; a failed one is due again next round.
   * True if it failed, so what it was about needs another look. */
  async function once(job: string, invocation: Invocation, done: () => void) {
    if (busy.has(job)) return false;
    busy.add(job);
    try {
      const { receipt } = await run(wallet, invocation, Tapline.v0_1.close);
      reached(receipt.blockHeight);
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
      reached(left.stateBlockHeight);
      if (!left.value) taps.delete(key);
    }).catch(() => {});
  }

  function take(event: ReturnType<typeof decodeEvent>, block: number) {
    if (!event) return;
    if (event.name === "OpenEvent") return void columns.set(Number(event.fields.column), block);
    if (event.name === "CloseEvent") return void columns.delete(Number(event.fields.column));
    const tap = { ...event.fields, player: event.topics.player };
    if (event.name === "TapEvent") taps.set(tapKey(tap), { ...tap, block });
    else taps.delete(tapKey(tap));
  }

  /** Finds taps and columns this did not hear of, whoever opened them. */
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
      for (const { event, blockHeight } of page.events) {
        heard = Math.max(heard, Number(blockHeight));
        reached(blockHeight);
        take(decodeEvent(event), Number(blockHeight));
      }
      cursor = page.nextCursor;
    } while (cursor);
  }

  let last = 0n;
  /** The newest block that anything here came from. A kill can undo that one, but
   * none before it, so `next` is written only once the stream is past it: after a
   * kill, answers can come before the stream is back and all is read again. */
  let newest = 0;
  let heard = 0;
  let next: { block: number; seen: number } | undefined;
  const reached = (block: number | bigint) => (newest = Math.max(newest, Number(block)));
  let caughtUp = false;
  let streams = 0;
  const unfollow = flyby.follow({
    contracts: [app, feed],
    connected: async () => {
      caughtUp = false;
      next = undefined;
      for (const stream = ++streams; stream === streams; ) {
        try {
          await catchUp();
          if (stream === streams) caughtUp = true;
          return;
        } catch (e) {
          report({ kind: "retrying", job: "catch up", why: String(e) });
          await sleep(1000);
        }
      }
    },
    take: (events) => {
      for (const { contract, topics, data, block } of events) {
        heard = Math.max(heard, block);
        reached(block);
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
      if (columns.has(column)) continue;
      const open = Tapline.v0_1.open.invocation(app, gas(), { column: BigInt(column) });
      void once(`open ${column}`, open, () => {
        if (!columns.has(column)) columns.set(column, newest);
      }).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const column of [...columns.keys()].filter((c) => c <= now)) {
      const close = Tapline.v0_1.close.invocation(app, gas(), { column: BigInt(column) });
      void once(`close ${column}`, close, () => columns.delete(column)).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const tap of taps.values()) if (tap.column < now) settle(tap);
    if (caughtUp && heard) {
      if (next && heard > next.seen) {
        saved.block = next.block;
        next = undefined;
      }
      const open = [...[...taps.values()].map((t) => t.block), ...columns.values()];
      next ??= { block: Math.min(heard, ...open), seen: newest };
    }
  }, 250);
  const saver = setInterval(store, 5000);

  /** Someone else may have opened or closed it; the contract knows. */
  async function reconcile(column: number) {
    const args = { column: BigInt(column) };
    const answer = await Tapline.v0_1.room.view({ ...view, args }).catch(() => undefined);
    if (answer) reached(answer.stateBlockHeight);
    if (answer?.value === null) columns.delete(column);
    else if (answer && !columns.has(column)) columns.set(column, newest);
  }

  return {
    app,
    openTaps: () => taps.size,
    stop: async () => {
      unfollow();
      streams++;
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
    await lasting(flyby);
    saved.app = toBase58(app);
    store();
    report({ kind: "deployed", app: saved.app });
  }
  const app = engineAddress(saved.app);
  const free = async () => (await Tapline.v0_1.free.view({ client: flyby.client, address: app, args: undefined })).value;
  // A stop right after funding leaves it done but not written down.
  if (!saved.funded && !(await free())) {
    if ((await flyby.balance(coin, me)) < pool) {
      if (!saved.deposit) await gather(flyby.status.network, owner, pool);
      const hash = await flyby.deposit(owner, token.stellar, me, pool, {
        get: () => saved.deposit,
        set: (xdr) => {
          saved.deposit = xdr;
          store();
        },
      });
      report({ kind: "deposited", pool: Number(pool / XLM), hash });
      for (let i = 0; (await flyby.balance(coin, me)) < pool; i++) {
        if (i > 600) throw new Error("The pool's deposit did not arrive");
        await sleep(100);
      }
    }
    await flyby.approve(wallet, coin, app, pool);
    await run(wallet, Tapline.v0_1.fund.invocation(app, gas(), { amount: pool }));
    await lasting(flyby);
    saved.funded = true;
    store();
  }
  return app;
}

/** Friendbot gives one account 10,000 XLM, so more takes more accounts. */
async function gather(net: StellarNetwork, owner: Keypair, wanted: bigint) {
  const others = Array.from({ length: Number(wanted / (10_000n * XLM)) }, () => Keypair.random());
  await Promise.all(others.map(async (other) => {
    await friendbot(net, other.publicKey());
    await sendOnce(net, async () => {
      const account = await openRpc(net).getAccount(other.publicKey());
      const tx = new TransactionBuilder(account, { fee: "100000", networkPassphrase: net.passphrase })
        .addOperation(Operation.accountMerge({ destination: owner.publicKey() }))
        .setTimeout(60)
        .build();
      tx.sign(other);
      return tx;
    }, { get: () => undefined, set: () => {} });
  }));
}

function fresh(): Saved {
  const seed = () => randomBytes(32).toString("hex");
  return { stellar: seed(), engine: seed() };
}
