import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { type Flyby, gas, NETWORKS, NoAnswer, NotTaken } from "@flyby/sdk";
import { flyby_engine, FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
import { nativeToScVal, StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { load, sameCode, save } from "../../saved.ts";
import { COLUMN, columnAt, DOLLAR, LEAD, type Pair, PAIRS, WAIT } from "../src/market.ts";
import { Tapline, tapline } from "../src/tapline.ts";
import { MOST_LANDED, startKeeper } from "./keeper.ts";
import { olderMarket } from "./older.ts";
import { verdictOf } from "../src/verdict.ts";
import { onStellar } from "./stellar.ts";

/** What the market says it was made with. */
const made = ({ row, wildest, feed, name, mostLost, digits, file, ...share }: Pair) => ({ lead: BigInt(LEAD), row, wildest, share });
const rules = made(PAIRS.btc);
Object.assign(Tapline.v0_1.config, { view: async () => ({ value: rules }) });

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

/** A tap or its result as the contract logs it. */
/** What the contract has of a square: `counts` or not, with so many taps that wait. */
const square = (counts: boolean, waits: number, block: bigint) => ({ value: { stake: counts ? 10n : 0n, waits: Array.from({ length: waits }, () => ({ came: BigInt(Date.now()) * 1_000_000n })) }, stateBlockHeight: block });
mock.method(Tapline.v0_1.tapOf, "view", (async () => square(false, 1, 7n)) as never);
/** So many milliseconds before it came, what a price is made of was seen. */
let age = 0;
mock.method(FlybyMoments.v0_1.first, "view", (async ({ args: { at } }: { args: { at: bigint } }) => ({ value: { seen: at - BigInt(age) * 1_000_000n } })) as never);
mock.method(FlybyMoments.v0_1.seenSince, "view", (async () => ({ value: undefined })) as never);

function event(kind: "TapEvent" | "LandEvent" | "SettleEvent", player: number, column: bigint, height = PAIRS.btc.row, counted = true) {
  const { topics: wanted } = tapline.v0_1[kind].filter({ addresses: [address(1)], topics: { player: address(player) } });
  const topics = [wanted!.topic0![0]!, wanted!.topic1![0]!];
  const data = new CxsWriter();
  data.writeUint64(column);
  data.writeUint64(12_000n);
  data.writeInt128(10n);
  if (kind !== "TapEvent") data.writeInt128(30n);
  if (kind !== "LandEvent") data.writeUint64(height);
  if (kind === "SettleEvent") data.writeBool(counted);
  return { event: { topics, data: data.finish() }, blockHeight: 7n };
}

/** Someone opens or closes a column. */
function change(kind: "OpenEvent" | "CloseEvent", column: number) {
  const data = new CxsWriter();
  data.writeUint64(BigInt(column));
  return { event: { topics: [tapline.v0_1[kind].signature], data: data.finish() }, blockHeight: 5n };
}

test("a keeper closes a column it never heard was opened, and remembers it until then", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true, block: 5 }));
  const old = Math.floor(Date.now() / 5000) - 100;

  const jobs = new Set<unknown>();
  let stream: { connected: () => void; take: (events: unknown[]) => void } | undefined;
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) } }),
    client: {
      getEvents: async () => ({
        events: [change("OpenEvent", old), change("OpenEvent", old + 1), change("CloseEvent", old + 1)],
        nextCursor: null,
      }),
    },
    follow: (options: typeof stream) => {
      stream = options;
      return () => {};
    },
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: ({ job }) => jobs.add(job) });
  t.after(() => rmSync(dir, { recursive: true }));

  // The clock runs for a while before the gateway answers.
  await new Promise((done) => setTimeout(done, 600));
  stream!.connected();
  stream!.take([{ contract: app, ...change("CloseEvent", old + 1).event, block: 900 }]);
  for (let i = 0; !jobs.has(`close ${old}`) && i < 60; i++) await new Promise((done) => setTimeout(done, 50));
  await new Promise((done) => setTimeout(done, 300));
  await keeper.stop();
  assert.ok(jobs.has(`close ${old}`));
  assert.ok(!jobs.has(`close ${old + 1}`), "someone closed that one already");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).block, 5, "a restart reads from the open column on");
});

test("a close in the engine's newest block is not relied on until there is a later one", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  t.after(() => rmSync(dir, { recursive: true }));
  const old = Math.floor(Date.now() / 5000) - 100;
  for (const [later, block] of [[false, 10], [true, 30]] as const) {
    writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true, block: 10 }));
    let stream: { connected: () => void; take: (events: unknown[]) => void } | undefined;
    const events = [{ ...change("OpenEvent", old), blockHeight: 10n }, { ...change("OpenEvent", old + 1), blockHeight: 30n }];
    const flyby = {
      status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
      wallet: () => ({ account: { address: address(7) } }),
      client: { getEvents: async () => ({ events, nextCursor: null }) },
      follow: (options: typeof stream) => ((stream = options), () => {}),
    } as unknown as Flyby;
    const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: () => {} });
    stream!.connected();
    await new Promise((done) => setTimeout(done, 300));
    stream!.take([{ contract: app, ...change("CloseEvent", old).event, block: 900 }]);
    await new Promise((done) => setTimeout(done, 600));
    if (later) stream!.take([{ contract: app, topics: [], data: new Uint8Array(), block: 901 }]);
    await new Promise((done) => setTimeout(done, 600));
    await keeper.stop();
    assert.equal(JSON.parse(readFileSync(file, "utf8")).block, block);
  }
});

test("a keeper that starts late finds every open tap, page by page, after a failed read", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));

  const far = BigInt(Math.floor(Date.now() / 5000) + 1000);
  const pages = [
    [event("TapEvent", 1, far), event("TapEvent", 2, far)],
    [event("SettleEvent", 1, far), event("TapEvent", 3, far)],
    [event("TapEvent", 4, far), event("SettleEvent", 4, far), event("TapEvent", 5, far)],
  ];
  const asked: unknown[] = [];
  let connected = () => {};
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) } }),
    client: {
      getEvents: async ({ cursor }: { cursor?: string }) => {
        asked.push(cursor);
        if (asked.length === 2) throw new Error("gone for a moment");
        const page = Number(cursor ?? 0);
        return { events: pages[page], nextCursor: page < 2 ? String(page + 1) : null };
      },
    },
    follow: (options: { connected: () => void }) => {
      connected = options.connected;
      return () => {};
    },
  } as unknown as Flyby;

  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: () => {} });
  t.after(async () => {
    await keeper.stop();
    rmSync(dir, { recursive: true });
  });
  connected();
  for (let i = 0; asked.length < 5 && i < 100; i++) await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(asked.slice(0, 5), [undefined, "1", undefined, "1", "2"]);
  assert.equal(keeper.openTaps(), 3, "players 2, 3 and 5 are still waiting");
});

test("a keeper that catches up on many squares goes on when one of them ends meanwhile", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
  const far = BigInt(Math.floor(Date.now() / 5000) + 1000);
  const events = Array.from({ length: 40 }, (_, i) => event("TapEvent", i + 1, far));
  let stream!: Pick<Parameters<Flyby["follow"]>[0], "connected" | "take">;
  let [reads, asked] = [0, 0];
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => {
    if (++reads === 1) stream.take([{ contract: app, ...event("SettleEvent", 40, far).event, block: 8, tx: "t" }]);
    return square(true, 0, 7n);
  }) as never);
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) } }),
    client: { getEvents: async () => (asked++, { events, nextCursor: null }) },
    follow: (options: typeof stream) => ((stream = options), () => {}),
  } as unknown as Flyby;
  const failed: unknown[] = [];
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: ({ job, why }) => job === "catch up" && failed.push(why) });
  stream.connected!();
  await new Promise((done) => setTimeout(done, 300));
  await keeper.stop();
  assert.deepEqual([failed, asked, reads, keeper.openTaps()], [[], 1, 39, 39]);
});

test("a keeper that starts again and hears only of a square's last tap keeps what counts there when that one goes back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const app = toBase58(address(1));
  const far = BigInt(Math.floor(Date.now() / 5000) + 1000);
  let [has, isDown] = [square(true, 0, 0n), true];
  // Mocked once: a second mock of it would outlast the test.
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => {
    if (isDown) return (isDown = false), Promise.reject(new Error("gone for a moment"));
    return has;
  }) as never);
  for (const [had, many, left] of [[true, 1, 1], [false, 2, 1], [false, 1, 0]] as const) {
    const file = join(dir, `${had}-${many}.json`);
    writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
    let stream!: { connected: () => Promise<void>; take: (events: unknown[]) => void };
    const flyby = {
      status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
      wallet: () => ({ account: { address: address(7) } }),
      client: { getEvents: async () => ({ events: [event("TapEvent", 1, far)], nextCursor: null }) },
      follow: (options: typeof stream) => ((stream = options), () => {}),
    } as unknown as Flyby;
    [has, isDown] = [square(had, many, 20n), true];
    const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: () => {} });
    t.after(keeper.stop);
    await stream.connected();
    const goesBack = event("SettleEvent", 1, far, PAIRS.btc.row, false).event;
    stream.take([{ contract: app, ...goesBack, block: 20, tx: "t" }]);
    assert.equal(keeper.openTaps(), 1, "what was read already is not counted twice");
    stream.take([{ contract: app, ...goesBack, block: 21, tx: "t" }]);
    assert.equal(keeper.openTaps(), left);
  }
});

test("a square is settled as soon as its own pair's price is in it, whatever its height, in the column's first second too", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const app = toBase58(address(1));
  const column = Math.floor(Date.now() / 5000) + 1000;
  for (const [pair, row] of [[PAIRS.btc, PAIRS.btc.row], [PAIRS.xlm, PAIRS.xlm.row], [PAIRS.btc, PAIRS.btc.row / 2n], [PAIRS.xlm, 1000n]] as const) {
    const file = join(dir, `${pair.name}-${row}.json`);
    writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
    let stream: { connected: () => void; take: (events: unknown[]) => void };
    const flyby = {
      status: { feeds: [{ name: pair.feed, engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
      wallet: () => ({ account: { address: address(7) }, executeAndWait: async () => { throw new Error("sent"); } }),
      client: { getEvents: async () => ({ events: [event("TapEvent", 1, BigInt(column), row)], nextCursor: null }) },
      follow: (options: typeof stream) => ((stream = options), () => {}),
    } as unknown as Flyby;
    const tried: string[] = [];
    const keeper = await startKeeper(flyby, { file, pair, pool: 0n, leastStake: 1n, report: ({ job }) => tried.push(String(job)) });
    t.after(keeper.stop);
    stream!.connected();
    for (let i = 0; !keeper.openTaps() && i < 60; i++) await new Promise((done) => setTimeout(done, 50));
    const quote = (at: bigint, second: number) => {
      const data = new CxsWriter();
      data.writeUint64(at * row + 1n);
      data.writeUint64(BigInt(column * 5 + second) * 1_000_000_000n);
      stream.take([{ contract: toBase58(address(9)), topics: [flyby_engine.v0_1.PriceEvent.signature], data: data.finish(), block: 8 }]);
    };
    const settled = () => tried.filter((job) => job.startsWith("settle"));
    for (const second of [-1, 0]) quote(11_999n, second);
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(settled(), [], `${pair.name}, ${row}: one row below`);
    quote(12_000n, 0);
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(settled().length, 1, `${pair.name}, ${row}: in it`);
  }
  t.after(() => rmSync(dir, { recursive: true }));
});

for (const pair of [PAIRS.btc, PAIRS.xlm]) {
  test(`a rush of ended taps leaves room to open the columns that ${pair.name} sells, and a pool that loses fast is left to rest`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    const file = join(dir, "keeper.json");
    const app = toBase58(address(1));
    t.after(() => rmSync(dir, { recursive: true }));
    writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
    // One second into a column, as the next one would be opened too.
    const clock = Date.now, shift = 1000 - (clock() % 5000);
    t.mock.method(Date, "now", () => clock() + shift);
    const ended = BigInt(Math.floor(Date.now() / 5000) - 10);

    let now = 0;
    let most = 0;
    let connected = () => {};
    const flyby = {
      status: { feeds: [{ name: pair.feed, engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
      wallet: () => ({
        account: { address: address(7) },
        executeAndWait: async () => {
          most = Math.max(most, ++now);
          await new Promise((done) => setTimeout(done, 100));
          now--;
          throw new Error("LosingFast");
        },
      }),
      client: {
        getEvents: async () => ({ events: ["TapEvent", "LandEvent"].flatMap((kind) => Array.from({ length: 200 }, (_, i) => event(kind as "TapEvent", i, ended))), nextCursor: null }),
      },
      follow: (options: { connected: () => void }) => ((connected = options.connected), () => {}),
    } as unknown as Flyby;
    const tried: string[] = [];
    const keeper = await startKeeper(flyby, { file, pair, pool: 0n, leastStake: 1n, report: ({ job }) => tried.push(String(job)) });
    connected();
    await new Promise((done) => setTimeout(done, 3000));
    await keeper.stop();
    assert.ok(most <= 32 + 7, `${most} at once`);
    assert.equal(tried.filter((job) => job.startsWith("open")).length, 7, "each column once, then a rest");
    assert.ok(new Set(tried.filter((job) => job.startsWith("settle"))).size > 64, "all get their turn");
  });
}

/** A keeper of a market whose calls to decide taps go to `land`, each with the players that it names. */
async function landing(t: TestContext, land: (players: number[], tell: (kind: "TapEvent" | "LandEvent", player: number, column?: bigint) => void) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  t.after(() => rmSync(dir, { recursive: true }));
  const app = toBase58(address(1)), far = BigInt(columnAt(Date.now()) + 1000);
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
  const settled: number[] = [], closed: number[] = [];
  let stream!: { connected: () => void; take: (events: unknown[]) => void };
  const tell = (kind: "TapEvent" | "LandEvent", player: number, column = far) => stream.take([{ contract: app, ...event(kind, player, column).event, block: 8 }]);
  const price = (at = Date.now()) => {
    const data = new CxsWriter();
    data.writeUint64(5n);
    data.writeUint64(BigInt(at) * 1_000_000n);
    stream.take([{ contract: toBase58(address(9)), topics: [flyby_engine.v0_1.PriceEvent.signature], data: data.finish(), block: 8 }]);
  };
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async ({ invocation }: { invocation: { entrypoint: Uint8Array; calldata: Uint8Array } }) => {
        const name = toBase58(invocation.entrypoint);
        if (name === toBase58(Tapline.v0_1.settle.entrypoint)) settled.push(invocation.calldata.at(-1)!);
        if (name === toBase58(Tapline.v0_1.close.entrypoint)) closed.push(Date.now());
        if (name !== toBase58(Tapline.v0_1.land.entrypoint)) throw new Error("LosingFast");
        await land(Array.from({ length: 255 }, (_, i) => i + 1).filter((n) => Buffer.from(invocation.calldata).includes(address(n))), tell);
        return { receipt: { blockHeight: 9n } };
      },
    }),
    client: { getEvents: async () => ({ events: [], nextCursor: null }) },
    follow: (options: typeof stream) => ((stream = options), () => {}),
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: () => {} });
  t.after(keeper.stop);
  stream.connected();
  const open = (column: number) => stream.take([{ contract: app, ...change("OpenEvent", column).event, block: 8 }]);
  return { tell, price, open, settled, closed };
}

for (const many of [MOST_LANDED + 1, 230]) {
  test(`${many} taps that wait at once are each decided once, at most ${MOST_LANDED} in a call`, async (t) => {
    const calls: number[][] = [];
    let [underWay, most] = [0, 0];
    const { tell, price } = await landing(t, async (players, tell) => {
      calls.push(players);
      most = Math.max(most, ++underWay);
      await new Promise((done) => setTimeout(done, 20));
      underWay--;
      for (const player of players) tell("LandEvent", player);
    });
    const all = Array.from({ length: many }, (_, i) => i + 1);
    for (const player of all) tell("TapEvent", player);
    await new Promise((done) => setTimeout(done, WAIT + 10));
    price();
    await new Promise((done) => setTimeout(done, 900));
    assert.deepEqual(calls.flat().sort((a, b) => a - b), all);
    assert(calls.every(({ length }) => length <= MOST_LANDED) && most <= 8, `${calls.map(({ length }) => length)}, ${most} at once`);
  });
}

test("a tap from the last second of sales is decided as soon as its second is over, though its column runs, which is closed only then", async (t) => {
  const calls: number[] = [];
  let ends = 0;
  const { tell, open, settled, closed } = await landing(t, (players, tell) => {
    calls.push(...players);
    ends = Date.now();
    for (const player of players) tell("LandEvent", player, BigInt(column));
  });
  const left = () => (columnAt(Date.now()) + 1) * COLUMN * 1000 - Date.now();
  if (left() < 2000) await new Promise((done) => setTimeout(done, left() + 10));
  const column = columnAt(Date.now());
  tell("TapEvent", 5, BigInt(column));
  open(column);
  await new Promise((done) => setTimeout(done, 900));
  assert.equal(calls.length, 0);
  await new Promise((done) => setTimeout(done, 400));
  assert.deepEqual([calls, settled], [[5], []]);
  assert(closed.length && closed.every((at) => at >= ends), `closed at ${closed}, decided at ${ends}`);
});

test("taps are decided together once their price came, and one that this fails for holds up no other", async (t) => {
  const calls: { players: number[]; at: number }[] = [];
  const { tell, price, settled } = await landing(t, (players, tell) => {
    calls.push({ players, at: Date.now() });
    if (players.includes(2)) throw new Error("no");
    // The news of one of them gets lost.
    for (const player of players) if (player !== 4) tell("LandEvent", player);
  });
  const from = Date.now();
  for (const player of [1, 2, 3]) tell("TapEvent", player);
  price();
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(calls.length, 0, "no price came for them yet");
  price();
  assert(Date.now() - from >= WAIT);
  await new Promise((done) => setTimeout(done, 700));
  const [first, ...rest] = calls;
  assert.deepEqual(first!.players, [1, 2, 3]);
  for (const player of [1, 3]) assert.equal(rest.filter(({ players }) => players.length === 1 && players[0] === player).length, 1);
  assert(rest.filter(({ players }) => players[0] === 2).length > 1, "it is tried again");
  let before = calls.length;
  tell("TapEvent", 4);
  await new Promise((done) => setTimeout(done, WAIT + 10));
  price();
  await new Promise((done) => setTimeout(done, 500));
  assert(calls.slice(before).filter(({ players }) => players[0] === 4).length > 1, "without news it is asked again");
  before = calls.length;
  tell("TapEvent", 3);
  await new Promise((done) => setTimeout(done, 1300));
  assert(calls.slice(before).some(({ players }) => players.includes(3)), "after a second without a price its stake can go back");
  assert.deepEqual(settled, []);
});

test("a tap from right before the computer's clock is set back is decided all the same, at the latest once the clock is there again", async (t) => {
  const calls: number[] = [];
  const { tell, price } = await landing(t, (players, tell) => {
    calls.push(...players);
    for (const player of players) tell("LandEvent", player);
  });
  const clock = Date.now, warned: string[] = [];
  const hear = ({ name }: Error) => void warned.push(name);
  process.on("warning", hear);
  t.after(() => process.off("warning", hear));
  let back = 0;
  t.mock.method(Date, "now", () => clock() - back);
  tell("TapEvent", 1);
  back = 86_400_000;
  await new Promise((done) => setTimeout(done, WAIT + 10));
  price(clock());
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(calls, [1], "at once by the next price, if the session's own clock went on");
  back = 0;
  tell("TapEvent", 2);
  back = 40 * 86_400_000;
  await new Promise((done) => setTimeout(done, 1300));
  price();
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(calls, [1], "the session's went back too, and it takes no calls now");
  back = 0;
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(warned, [], "a timer can't wait for so many days");
});

test("squares that fail each time hold up neither each other nor a new one", async (t) => {
  const last = MOST_LANDED, tries = new Map<number, number>();
  let hadNew = 0;
  const { tell, price } = await landing(t, (players, tell) => {
    if (players.length > 1) throw new Error("too much gas");
    const [player] = players as [number];
    tries.set(player, (tries.get(player) ?? 0) + 1);
    if (player > last) hadNew = Date.now();
    else if (player < last) throw new Error("no");
    tell("LandEvent", player);
  });
  for (let player = 1; player <= last; player++) tell("TapEvent", player);
  await new Promise((done) => setTimeout(done, WAIT + 10));
  price();
  await new Promise((done) => setTimeout(done, 1500));
  assert.deepEqual([...tries.keys()].sort((a, b) => a - b), Array.from({ length: last }, (_, i) => i + 1), "each by itself");
  assert.equal(tries.get(last), 1);
  assert(Math.max(...tries.values()) - Math.min(...[...tries].filter(([player]) => player < last).map(([, times]) => times)) <= 1, `in turn: ${[...tries.values()]}`);
  const from = Date.now();
  tell("TapEvent", last + 1);
  await new Promise((done) => setTimeout(done, WAIT + 10));
  price();
  await new Promise((done) => setTimeout(done, 600));
  assert(hadNew - from < 500, `the new one had to wait for ${hadNew - from} ms`);
});

test("taps wait for a price of offers that are newer than they are", async (t) => {
  const calls: number[] = [];
  const { tell, price } = await landing(t, (players, tell) => {
    calls.push(...players);
    for (const player of players) tell("LandEvent", player);
  });
  t.after(() => (age = 0));
  age = 300;
  tell("TapEvent", 1);
  for (let i = 0; i < 3; i++) {
    await new Promise((done) => setTimeout(done, 80));
    price();
  }
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(calls, []);
  await new Promise((done) => setTimeout(done, WAIT + age - 240));
  price();
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual(calls, [1]);
});

test("a square stays open when a tap on top of what counts there is given back, and goes when nothing counted", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  t.after(() => rmSync(dir, { recursive: true }));
  const app = toBase58(address(1)), far = BigInt(columnAt(Date.now()) + 1000);
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
  let stream!: { connected: () => void; take: (events: unknown[]) => void };
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) }, executeAndWait: async () => { throw new Error("no"); } }),
    client: { getEvents: async () => ({ events: [], nextCursor: null }) },
    follow: (options: typeof stream) => ((stream = options), () => {}),
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: () => {} });
  t.after(keeper.stop);
  const tell = (kind: "TapEvent" | "LandEvent" | "SettleEvent", player: number, counted = true) =>
    stream.take([{ contract: app, ...event(kind, player, far, PAIRS.btc.row, counted).event, block: 8 }]);
  tell("TapEvent", 1);
  tell("LandEvent", 1);
  tell("TapEvent", 1);
  tell("SettleEvent", 1, false);
  assert.equal(keeper.openTaps(), 1);
  // Of two that wait where nothing counts, one is still there.
  for (const kind of ["TapEvent", "TapEvent", "SettleEvent"] as const) tell(kind, 3, false);
  assert.equal(keeper.openTaps(), 2);
  tell("SettleEvent", 3, false);
  assert.equal(keeper.openTaps(), 1);
  tell("TapEvent", 2);
  tell("SettleEvent", 2, false);
  assert.equal(keeper.openTaps(), 1);
  tell("SettleEvent", 1);
  assert.equal(keeper.openTaps(), 0);
});

test("on a session whose feed is too old no market is made or gone on with, and it says so", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const seen: string[] = [];
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => new Proxy({}, { get: (_, asked) => (seen.push(String(asked)), undefined) }),
    client: {},
  } as unknown as Flyby;
  const said: Record<string, unknown>[] = [];
  const start = (saved: object) => {
    const file = join(dir, "keeper.json");
    writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), ...saved }));
    return startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: (e) => void said.push(e) });
  };
  let isDown = false;
  t.mock.method(FlybyMoments.v0_1.seenSince, "view", (async () => Promise.reject(new Error("no such call"))) as never);
  t.mock.method(FlybyFeed.v0_1.quote, "view", (async () => (isDown ? Promise.reject(new Error("no answer")) : { value: undefined })) as never);
  await assert.rejects(start({}), /price feed is too old for Tapline/);
  await assert.rejects(start({ app: toBase58(address(1)), funded: true }), /price feed is too old for Tapline/);
  isDown = true;
  await assert.rejects(start({}), /no answer/);
  await assert.rejects(start({ app: toBase58(address(1)), funded: true }), /no answer/, "that says nothing of the feed");
  assert.deepEqual([seen, said], [[], []], "nothing was sent");
});

test("a pool waits for a faucet that waits for Stellar, says each minute how full it is, and opens nothing before", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "market.json");
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ engine: "22".repeat(32), app: toBase58(address(1)) }));
  let now = Date.UTC(2030, 0, 1);
  t.mock.method(performance, "now", () => now);
  t.mock.method(Tapline.v0_1.free, "view", async () => ({ value: BigInt(free) }));
  t.mock.method(Tapline.v0_1.fund, "invocation", ((_app: unknown, _gas: unknown, { amount }: { amount: bigint }) => amount) as never);
  let [held, free, dry, most, asked, looks, tip] = [0, 0, 0, 0, 0, 0, 0n];
  let [stock, short, least] = [116_000, 0, Infinity];
  const said: Record<string, unknown>[] = [];
  const flyby = {
    status: { account: toBase58(address(5)), feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async ({ invocation }: { invocation: unknown }) => {
        if (typeof invocation === "bigint") [free, held] = [Number(invocation / DOLLAR), held - Number(invocation / DOLLAR)];
        return { receipt: { blockHeight: 1n } };
      },
    }),
    balance: async (_token: unknown, who: ContractAddress) => {
      // One look at the balance fails too.
      if (++looks === 5) throw new NoAnswer("busy");
      if (toBase58(who) === toBase58(address(7))) return BigInt(held) * DOLLAR;
      // After two looks at what is left for players, the faucet's next order is there.
      if (stock < 101_000 && ++short === 3) stock = 1_000_000;
      return BigInt(stock) * DOLLAR;
    },
    faucet: async () => {
      most = Math.max(most, ++asked);
      await null;
      asked--;
      if (held === 18_000 && dry < 5) {
        // It answers without dollars, and once not at all.
        now += 30_000;
        if (++dry === 5) throw new NoAnswer("too late");
      } else {
        held += 1000;
        stock -= 1000;
        least = Math.min(least, stock);
        // Players take some too, so one more gift is there and eight are not.
        if (held === 8000) stock = 102_500;
      }
    },
    approve: async () => {},
    client: { getChainTip: async () => ({ blockHeight: tip++ }) },
    follow: () => () => {},
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 20_000n * DOLLAR, leastStake: 1n, ending: false, report: (event) => {
    if (event.kind === "filling the pool") assert.equal(free, 0);
    if (["filling the pool", "stocked"].includes(String(event.kind))) said.push(event);
  } });
  await keeper.stop();
  assert.deepEqual([free, held, most, short], [20_000, 0, 8, 3]);
  assert.ok(least >= 100_000, `nothing is asked of what is left for players, but ${least} were left`);
  assert.deepEqual(said, [
    { kind: "filling the pool", has: 18_000, of: 20_000, why: "Error: The faucet gives no TESTUSD" },
    { kind: "filling the pool", has: 18_000, of: 20_000, why: said[1]!.why },
    { kind: "stocked", pool: 20_000 },
  ]);
  assert.match(String(said[1]!.why), /too late/);
});

test("the pool is stocked from the faucet, and a keeper stopped halfway asks only for the rest", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "market.json");
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ engine: "22".repeat(32), app: toBase58(address(1)) }));
  let [held, free, gifts, tip] = [0n, 0n, 0, 0n];
  let broken = true;
  let now = Date.UTC(2030, 0, 1);
  t.mock.method(performance, "now", () => now);
  t.mock.method(Tapline.v0_1.free, "view", async () => ({ value: free }));
  const flyby = {
    status: { account: toBase58(address(5)), feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "XLM", engine: toBase58(address(7)) }, { symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async () => {
        // The one call that is not to do with columns moves the pool into the contract.
        [free, held] = [free + 5000n, held - 5000n];
        return { receipt: { blockHeight: 1n } };
      },
    }),
    balance: async (_token: unknown, who: ContractAddress) => (toBase58(who) === toBase58(address(7)) ? held : 1_000_000n * DOLLAR),
    faucet: async () => {
      if (broken && gifts === 2) {
        now += 45 * 60_000;
        throw new NoAnswer("the gateway stopped");
      }
      gifts++;
      // Once it has no dollars itself.
      if (gifts !== 5) held += 1000n;
    },
    approve: async () => {},
    client: { getChainTip: async () => ({ blockHeight: tip++ }) },
    follow: () => () => {},
  } as unknown as Flyby;
  const start = () => startKeeper(flyby, { file, pair: PAIRS.btc, pool: 5000n, leastStake: 1n, ending: false, report: () => {} });
  await assert.rejects(start(), /gateway stopped/);
  assert.equal(held, 2000n);
  broken = false;
  await (await start()).stop();
  assert.deepEqual([held, gifts], [0n, 6]);
  assert(free >= 5000n);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).funded, true);
  await (await start()).stop();
  assert.equal(gifts, 6, "a pool that is there is not filled twice");
  const { funded: _, ...unsaid } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(unsaid));
  await (await start()).stop();
  assert.deepEqual([gifts, JSON.parse(readFileSync(file, "utf8")).funded], [6, true], "nor if that was not written down, which it is then");
});

test("a market that is ending opens nothing, and is done once its last bet is settled, also with a feed that can't tell when a price was seen", async (t) => {
  const clock = Date.now;
  const ahead = 600_000 - (clock() % 3_600_000);
  t.mock.method(Date, "now", () => clock() + ahead);
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
  const ended = BigInt(Math.floor(Date.now() / 5000) - 10);
  const [calls, said]: [number[], Record<string, unknown>[]] = [[], []];
  t.mock.method(FlybyMoments.v0_1.seenSince, "view", (async () => Promise.reject(new Error("no such call"))) as never);
  t.mock.method(FlybyFeed.v0_1.quote, "view", (async () => ({ value: undefined })) as never);
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => (calls.length ? { value: undefined, stateBlockHeight: 9n } : square(true, 0, 7n))) as never);
  let stream!: Pick<Parameters<Flyby["follow"]>[0], "connected" | "take">;
  const flyby = {
    // It was in XLM, so the session need not have dollars for it.
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [] },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async () => (calls.push(1), { receipt: { blockHeight: 9n } }),
    }),
    client: { getEvents: async () => ({ events: [event("TapEvent", 1, ended), event("LandEvent", 1, ended)], nextCursor: null }) },
    follow: (options: typeof stream) => ((stream = options), () => {}),
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 0n, ending: true, report: (e) => void said.push(e) });
  await new Promise((done) => setTimeout(done, 600));
  assert(!keeper.isDone() && !calls.length, "it cannot know before it has read what is open");
  stream.connected!();
  for (let i = 0; !calls.length && i < 60; i++) await new Promise((done) => setTimeout(done, 50));
  await new Promise((done) => setTimeout(done, 600));
  assert(!keeper.isDone(), "a stream that is behind may hold back another tap");
  stream.take([{ contract: toBase58(address(9)), topics: [], data: new Uint8Array(), block: 10, tx: "t" }]);
  for (let i = 0; !keeper.isDone() && i < 60; i++) await new Promise((done) => setTimeout(done, 50));
  await new Promise((done) => setTimeout(done, 600));
  await keeper.stop();
  assert(keeper.isDone());
  assert.equal(calls.length, 1, "the settlement alone");
  assert.deepEqual(said.filter(({ kind }) => kind === "warning"), []);
});

test("no pool is filled in a session that is about to end, and one that has no room for a moment or doesn't answer is asked again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "market.json");
  t.after(() => rmSync(dir, { recursive: true }));
  let [held, tip, full, asked, status] = [0n, 0n, 0, 0, { closing: true } as object | undefined];
  t.mock.method(Tapline.v0_1.free, "view", async () => ({ value: 0n }));
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "http://session/status");
    if (!status) throw new Error("no answer");
    if (full) full--;
    return Response.json({ ...status, full: !!full });
  });
  const flyby = {
    url: "http://session",
    status: { account: toBase58(address(5)), feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) }, executeAndWait: async () => ({ receipt: { blockHeight: 1n } }) }),
    balance: async (_token: unknown, who: ContractAddress) => (toBase58(who) === toBase58(address(7)) ? held : 1_000_000n * DOLLAR),
    faucet: async () => {
      asked ||= full;
      held += 1000n;
    },
    approve: async () => {},
    client: { getChainTip: async () => ({ blockHeight: tip++ }) },
    follow: () => () => {},
  } as unknown as Flyby;
  const start = () => {
    writeFileSync(file, JSON.stringify({ engine: "22".repeat(32), app: toBase58(address(1)) }));
    return startKeeper(flyby, { file, pair: PAIRS.btc, pool: 5000n, leastStake: 1n, ending: false, report: () => {} });
  };
  await assert.rejects(start(), /is about to end/);
  assert.equal(held, 0n);
  for ([status, full] of [[{}, 2], [undefined, 0]] as const) {
    held = 0n;
    await (await start()).stop();
    assert.deepEqual([held, full, asked], [5000n, 0, 0], "and gives nothing meanwhile");
  }
});

test("a new market has its limit in dollars before it has a pool, as anyone may open a column from then on", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "market-P.json");
  t.after(() => rmSync(dir, { recursive: true }));
  const { fund, limit } = Tapline.v0_1;
  const calls: string[] = [];
  let tip = 0n;
  t.mock.method(Tapline.v0_1.free, "view", async () => ({ value: 0n }));
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({
      account: { address: address(7) },
      deployContractAndWait: async () => ({ address: address(1) }),
      executeAndWait: async ({ invocation }: { invocation: { entrypoint: Uint8Array } }) => {
        for (const [name, { entrypoint }] of Object.entries({ fund, limit })) if (toBase58(entrypoint) === toBase58(invocation.entrypoint)) calls.push(name);
        return { receipt: { blockHeight: 1n } };
      },
    }),
    balance: async () => 5000n,
    approve: async () => {},
    faucet: async () => {},
    client: { getChainTip: async () => ({ blockHeight: tip++ }) },
    follow: () => () => {},
  } as unknown as Flyby;
  await (await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 5000n, leastStake: 1n, report: () => {} })).stop();
  assert.deepEqual(calls, ["limit", "fund"]);
});

test("a market that the keeper makes is one that it goes on with, also after an older version ran it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "market-P.json");
  t.after(() => rmSync(dir, { recursive: true }));
  let [made, tip] = [0, 0n];
  t.mock.method(Tapline.v0_1.free, "view", async () => ({ value: 5000n }));
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({
      account: { address: address(7) },
      deployContractAndWait: async () => (made++, { address: address(1) }),
      executeAndWait: async () => ({ receipt: { blockHeight: 1n } }),
    }),
    faucet: async () => {},
    client: { getChainTip: async () => ({ blockHeight: tip++ }) },
    follow: () => () => {},
  } as unknown as Flyby;
  const start = async () => (await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 5000n, leastStake: 1n, report: () => {} })).stop();
  await start();
  assert.deepEqual([made, olderMarket(dir, "P")], [1, undefined]);
  // Whatever version saves the file, it keeps what it doesn't know.
  save(file, load(file, () => assert.fail()));
  await start();
  assert.deepEqual([made, olderMarket(dir, "P")], [1, undefined]);
});

test("a market with other numbers than this version's says once which, unless it is ending", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  t.after(() => rmSync(dir, { recursive: true }));
  const flyby = {
    status: { feeds: [{ name: "XLM/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) } }),
    client: { getEvents: async () => ({ events: [], nextCursor: null }) },
    follow: () => () => {},
  } as unknown as Flyby;
  const warns = async (its: Pair, ending = false) => {
    writeFileSync(file, JSON.stringify({ engine: "22".repeat(32), app: toBase58(address(1)), funded: true }));
    const said: string[] = [];
    t.mock.method(Tapline.v0_1.config, "view", (async () => ({ value: made(its) })) as never);
    const keeper = await startKeeper(flyby, { file, pair: PAIRS.xlm, pool: 0n, leastStake: 1n, ending, report: (e) => e.kind === "warning" && said.push(String(e.why)) });
    await new Promise((done) => setTimeout(done, 300));
    await keeper.stop();
    return said;
  };
  const older = { ...PAIRS.xlm, lean: 100n, wildest: 900n };
  assert.deepEqual(await warns(older), ["This market keeps the numbers that it was made with. A new one gets others: lean 50 instead of 100, wildest 990 instead of 900"]);
  assert.deepEqual(await warns(older, true), []);
  assert.deepEqual(await warns(PAIRS.xlm), []);
});

test("a keeper that was away longer than the session keeps its events says so, and settles what it can still see", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app: toBase58(address(1)), funded: true, block: 3 }));
  const ended = BigInt(Math.floor(Date.now() / 5000) - 100);
  const [asked, calls, said]: [bigint[], number[], object[]] = [[], [], []];
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => (calls.length ? { value: undefined, stateBlockHeight: 9n } : square(true, 0, 9n))) as never);
  let stream!: Pick<Parameters<Flyby["follow"]>[0], "connected">;
  const gone = new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 6n } } } as never);
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [] },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async () => (calls.push(1), { receipt: { blockHeight: 9n } }),
    }),
    client: {
      getEvents: async ({ start }: { start: { anchor: { blockHeight: bigint } } }) => {
        asked.push(start.anchor.blockHeight);
        if (start.anchor.blockHeight < 6n) throw gone;
        return { events: [event("TapEvent", 1, ended)], nextCursor: null };
      },
    },
    follow: (options: typeof stream) => ((stream = options), () => {}),
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 0n, ending: true, report: (e) => void said.push(e) });
  stream.connected!();
  for (let i = 0; !calls.length && i < 60; i++) await new Promise((done) => setTimeout(done, 50));
  await keeper.stop();
  assert.deepEqual(asked, [3n, 6n]);
  assert.deepEqual(said.filter((e) => (e as { kind: string }).kind === "unseen"), [{ kind: "unseen", from: 3, until: 6 }]);
  assert.equal(calls.length, 1);
});

test("what was open when a keeper went away is settled and closed after the session let go of its events", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true, block: 3 }));
  const ended = Math.floor(Date.now() / 5000) - 100;
  const gone = new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 60n } } } as never);
  let isSettled = false;
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => (isSettled ? { value: undefined, stateBlockHeight: 90n } : square(true, 0, 9n))) as never);
  const start = async (events: object[], oldest: bigint, isOn: boolean) => {
    const [done, tried]: [number[], Set<unknown>] = [[], new Set()];
    let stream!: Pick<Parameters<Flyby["follow"]>[0], "connected" | "take">;
    const flyby = {
      status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [] },
      wallet: () => ({
        account: { address: address(7) },
        executeAndWait: async ({ invocation }: { invocation: { entrypoint: Uint8Array } }) => {
          if (!isOn) throw new Error("The session is going off");
          isSettled ||= toBase58(invocation.entrypoint) === toBase58(Tapline.v0_1.settle.entrypoint);
          return done.push(1), { receipt: { blockHeight: 90n } };
        },
      }),
      client: {
        getEvents: async ({ start }: { start: { anchor: { blockHeight: bigint } } }) => {
          if (start.anchor.blockHeight < oldest) throw gone;
          return { events, nextCursor: null };
        },
      },
      follow: (options: typeof stream) => ((stream = options), () => {}),
    } as unknown as Flyby;
    const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 0n, ending: true, report: ({ job }) => tried.add(job) });
    stream.connected!();
    await new Promise((done) => setTimeout(done, 400));
    const later = (block: number) => stream.take([{ contract: app, topics: [], data: new Uint8Array(), block, tx: "t" }]);
    return { keeper, done, tried, later };
  };
  const first = await start([change("OpenEvent", ended), event("TapEvent", 1, BigInt(ended))], 1n, false);
  first.later(10);
  await new Promise((done) => setTimeout(done, 300));
  first.later(11);
  await new Promise((done) => setTimeout(done, 300));
  await first.keeper.stop();
  assert.equal(first.tried.size, 2, "it tried to close the column and to settle the tap");

  const second = await start([], 60n, true);
  await new Promise((done) => setTimeout(done, 1500));
  second.later(91);
  await new Promise((done) => setTimeout(done, 300));
  second.later(92);
  await new Promise((done) => setTimeout(done, 300));
  await second.keeper.stop();
  assert.equal(second.done.length, 2, "the column is closed and the tap settled");
  assert(second.keeper.isDone());

  const third = await start([], 60n, true);
  await third.keeper.stop();
  assert.equal(third.done.length, 0, "and neither is tried again");
});

/** The hub's log on Stellar, with its answers to the reports of any market. It gives two events a page. */
function hubLog() {
  const log: { app: string; number: bigint; ok: boolean; ledger?: number }[] = [];
  const world = { isDown: false, latest: LATEST, oldest: 10, slow: 0 };
  const cursorAt = (n: number) => `${(BigInt(world.latest) << 32n) + BigInt(n)}-0`;
  const server = {
    // The oldest ledger goes right after it was told.
    getHealth: async () => ({ latestLedger: world.latest, oldestLedger: world.oldest++ }),
    getEvents: async ({ filters: [filter], cursor, startLedger = 0 }: { filters: { contractIds: string[]; topics: string[][] }[]; cursor?: string; startLedger?: number }) => {
      await new Promise((done) => setTimeout(done, world.slow));
      if (world.isDown) throw new Error("Stellar does not answer");
      const first = cursor ? Number(BigInt(cursor.split("-")[0]!) >> 32n) : startLedger;
      if (first < world.oldest || first > world.latest) throw { code: -32600, message: "startLedger must be within the ledger range" };
      assert.deepEqual(filter!.contractIds, [HUB]);
      const [, operator, app] = filter!.topics[0]!;
      assert.equal(operator, nativeToScVal(1, { type: "u32" }).toXDR("base64"));
      const from = cursor ? Number(BigInt(cursor.split("-")[0]!) & 0xffffffffn) : log.filter(({ ledger = world.latest }) => ledger < startLedger).length;
      const page = log.slice(from, from + 2);
      const events = page.filter((one) => nativeToScVal(one.app, { type: "address" }).toXDR("base64") === app)
        .map(({ number, ok }) => ({ value: nativeToScVal({ number, ok }, { type: { number: ["symbol", "u64"], ok: ["symbol", null] } }) }));
      return { events, cursor: cursorAt(from + page.length), latestLedger: from + 2 < log.length ? world.latest + 1 : world.latest };
    },
  };
  return { log, world, verdict: (home: string, last?: Parameters<typeof verdictOf>[2]) => verdictOf({ network: NETWORKS.local, hub: HUB, operator: 1 }, home, last, server as never) };
}
const LATEST = 100_000;
const HUB = StrKey.encodeContract(Buffer.alloc(32, 5));

test("a square from the keeper's file stays open while only a tap there goes back that this never heard of", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  t.after(() => rmSync(dir, { recursive: true }));
  const far = BigInt(Math.floor(Date.now() / 5000) + 1000);
  const kept = { column: String(far), row: "12000", player: toBase58(address(1)), height: String(PAIRS.btc.row), block: 5 };
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app: toBase58(address(1)), funded: true, block: 5, open: { taps: [kept], columns: [] } }));
  let reads = 0;
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => (reads++, square(false, 1, 9n))) as never);
  let connected = () => {};
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [] },
    wallet: () => ({ account: { address: address(7) } }),
    client: { getEvents: async () => ({ events: [event("SettleEvent", 1, far, PAIRS.btc.row, false)], nextCursor: null }) },
    follow: (options: { connected: () => void }) => ((connected = options.connected), () => {}),
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 0n, ending: true, report: () => {} });
  t.after(keeper.stop);
  connected();
  for (let i = 0; !reads && i < 100; i++) await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual([reads, keeper.openTaps()], [1, 1]);
});

test("a keeper that settles a square before it has read of the last tap there still settles what counts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  t.after(() => rmSync(dir, { recursive: true }));
  const app = toBase58(address(1)), past = BigInt(columnAt(Date.now()) - 2);
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
  /** What the contract has there: a tap that counts, and one after it that nobody decided on. */
  let [counts, waits] = [true, 1];
  let connected = () => {};
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => (counts ? square(true, waits, 9n) : { value: undefined, stateBlockHeight: 9n })) as never);
  const until = async (done: () => boolean) => {
    for (let i = 0; !done() && i < 40; i++) await new Promise((next) => setTimeout(next, 50));
  };
  const flyby = {
    status: { feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async ({ invocation }: { invocation: { entrypoint: Uint8Array } }) => {
        if (toBase58(invocation.entrypoint) !== toBase58(Tapline.v0_1.settle.entrypoint)) throw new Error("no");
        if (waits) waits--;
        else if (counts) counts = false;
        else throw new Error("NoTap");
        return { receipt: { blockHeight: 9n } };
      },
    }),
    client: {
      getEvents: async ({ cursor }: { cursor?: string }) => {
        if (!cursor) return { events: [event("TapEvent", 1, past), event("LandEvent", 1, past)], nextCursor: "1" };
        await until(() => !waits);
        await new Promise((next) => setTimeout(next, 20));
        return { events: [event("TapEvent", 1, past), event("SettleEvent", 1, past, PAIRS.btc.row, false)], nextCursor: null };
      },
    },
    follow: (options: { connected: () => void }) => ((connected = options.connected), () => {}),
  } as unknown as Flyby;
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, report: () => {} });
  t.after(keeper.stop);
  connected();
  await until(() => !counts);
  assert(!counts, "what counts there was never settled");
});

/** A keeper of a market that is up, on a session and a Stellar that are made up here. */
async function keeping(t: TestContext, saved: object) {
  // Ten past the hour, as no column is opened just after one.
  const clock = Date.now;
  let ahead = 600_000 - (clock() % 3_600_000);
  t.mock.method(Date, "now", () => clock() + ahead);
  const passed = performance.now.bind(performance), began = ahead;
  t.mock.method(performance, "now", () => passed() + ahead - began);
  t.mock.timers.enable({ apis: ["setInterval"] });
  // Its file is written every five seconds, which takes too long where hours go by. A stop writes it too.
  const every = globalThis.setInterval;
  t.mock.method(globalThis, "setInterval", (job: () => void, ms: number) => (ms === 5000 ? undefined : every(job, ms)));
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "market.json");
  const app = toBase58(address(1));
  writeFileSync(file, JSON.stringify({ engine: "22".repeat(32), app, funded: true, ...saved }));
  const calls: string[] = [];
  const said: Record<string, unknown>[] = [];
  const world = {
    /** What the hub holds, and what the market's contract on the session has. */
    lent: undefined as bigint | undefined, here: undefined as bigint | undefined,
    refuses: false, full: false, stellarIsDown: false, fails: false, isLosing: false,
    /** What the market's contract says of itself: the pool that is free, and whether a report would send nothing. */
    free: 5n, told: false,
    /** Stellar's server does not know of a new record yet. */
    isBehind: false, slow: 0,
    /** The record goes home as the next report is on its way. */
    leaves: false,
    /** What Stellar says to the next reports: nothing, unless it is given here. */
    says: undefined as boolean | undefined,
  };
  const did = (call: string) => calls.filter((name) => name === call).length;
  t.mock.method(onStellar, "make", async () => {
    calls.push("make");
    await new Promise((done) => setTimeout(done, world.slow));
    if (world.stellarIsDown) throw new Error("Stellar does not answer");
    return HOME;
  });
  t.mock.method(onStellar, "open", async () => {
    calls.push("lend");
    if (world.stellarIsDown) throw new Error("Stellar does not answer");
    world.lent = BigInt(did("lend"));
    return world.lent;
  });
  const hub = hubLog();
  let looking = 0;
  t.mock.method(onStellar, "verdict", (_: Flyby, home: string, last?: Parameters<typeof hub.verdict>[1]) => {
    looking++;
    return hub.verdict(home, last).finally(() => looking--);
  });
  t.mock.method(onStellar, "renew", async () => {
    calls.push("renew");
    if (world.stellarIsDown) throw new Error("Stellar does not answer");
  });
  const wrong = new Set<string>();
  const signs = { went: (job: string, well: boolean) => void (well ? wrong.delete(job) : wrong.add(job)), over: (job: string) => void wrong.delete(job), alive() {} };
  t.mock.method(Tapline.v0_1.isTold, "view", async () => ({ value: world.told }));
  t.mock.method(Tapline.v0_1.free, "view", async () => ({ value: world.free }));
  t.mock.method(Tapline.v0_1.tapOf, "view", (async () => (world.fails ? square(true, 0, 9n) : { value: undefined, stateBlockHeight: 9n })) as never);
  let tip = 0n;
  let stream!: Pick<Parameters<Flyby["follow"]>[0], "connected" | "take">;
  const names = new Map((["open", "close", "settle", "keep", "report", "withdraw"] as const).map((name) => [toBase58(Tapline.v0_1[name].entrypoint), name]));
  const flyby = {
    status: {
      feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }],
      port: toBase58(address(6)),
    },
    wallet: () => ({
      account: { address: address(7) },
      executeAndWait: async ({ invocation }: { invocation: { entrypoint: Uint8Array } }) => {
        const name = names.get(toBase58(invocation.entrypoint))!;
        calls.push(name);
        if (world.fails) throw new Error("not now");
        if (world.isLosing) throw new Error("LosingFast");
        if (name === "withdraw") world.told = false;
        if (name === "report") {
          await new Promise((done) => setTimeout(done, world.slow));
          if (world.leaves) world.lent = world.here = undefined;
          world.leaves = false;
          if (world.here === undefined) throw new Error("WrongRecord");
          world.told = true;
          if (world.says !== undefined) hub.log.push({ app: HOME, number: BigInt(100 + did("report")), ok: world.says });
        }
        return { receipt: { blockHeight: 9n } };
      },
    }),
    record: async (home: string) => (assert.equal(home, HOME), world.lent === undefined || world.isBehind ? undefined : { delegation: world.lent }),
    arrived: async (delegation: bigint, left?: () => Promise<boolean>) => {
      if (world.here === delegation) return true;
      if (world.refuses) world.lent = undefined;
      if (await left?.()) return false;
      if (world.refuses) throw new Error("This is taking longer than it should");
      world.here = delegation;
      return true;
    },
    hasRoom: async () => {
      if (world.full) throw new Error("no room");
    },
    faucet: async () => void calls.push("faucet"),
    client: { getEvents: async () => ({ events: [], nextCursor: null }), getChainTip: async () => ({ blockHeight: tip++ }) },
    follow: (options: typeof stream) => ((stream = options), () => {}),
  } as unknown as Flyby;
  const start = (ending: boolean) => startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, ending, signs, report: (event) => said.push(event) });
  const settled = () => {
    world.told = false;
    stream.take([{ contract: app, ...event("SettleEvent", 1, 5n).event, block: 8, tx: "t" }]);
  };
  /** The owner withdraws or adds to the pool, which the contract logs no event for. */
  const moves = (amount: bigint) => {
    world.told = false;
    world.free += amount;
  };
  /** Someone bets on row 12,000 of a column, or its price comes to that row. */
  const bets = (player: number, column: number) => stream.take((["TapEvent", "LandEvent"] as const).map((kind) => ({ contract: app, ...event(kind, player, BigInt(column)).event, block: 8, tx: "t" })));
  const touches = (column: number) => {
    const data = new CxsWriter();
    data.writeUint64(12_000n * PAIRS.btc.row + 1n);
    data.writeUint64(BigInt(column * 5) * 1_000_000_000n);
    stream.take([{ contract: toBase58(address(9)), topics: [flyby_engine.v0_1.PriceEvent.signature], data: data.finish(), block: 8, tx: "t" }]);
  };
  /** An hour later on the clocks alone, and then a minute. */
  const hourLater = async () => {
    ahead += 3_600_000;
    await minutes();
  };
  let running!: Awaited<ReturnType<typeof start>>;
  /** Until what is under way with Stellar is over, or for a moment if the test has it take long. */
  const pause = async () => {
    do await new Promise((done) => setTimeout(done, 20));
    while ((running.isTelling() && !world.slow) || (looking && !hub.world.slow));
  };
  const minutes = async (count = 1) => {
    for (; count > 0; count--) {
      t.mock.timers.tick(60_000);
      await pause();
    }
  };
  const kept = () => said.filter(({ kind }) => kind === "kept").length;
  t.after(() => rmSync(dir, { recursive: true }));
  const begin = async (ending = false) => {
    const keeper = (running = await start(ending));
    stream.connected!();
    // The stream has come past all that it was told.
    stream.take([{ contract: toBase58(address(9)), topics: [], data: new Uint8Array(), block: 10, tx: "t" }]);
    t.after(keeper.stop);
    await pause();
    return keeper;
  };
  /** How many columns it opens once it heard Stellar's answer and all that it opened before are over. */
  const opened = async () => {
    t.mock.timers.tick(10_000);
    await pause();
    ahead += 60_000;
    return soon();
  };
  /** And how many right now. */
  const soon = async () => {
    const before = did("open");
    t.mock.timers.tick(100);
    await pause();
    return did("open") - before;
  };
  return { calls, did, kept, said, hub, world, wrong, begin, settled, bets, touches, moves, minutes, hourLater, opened, soon, pause, file };
}
const HOME = StrKey.encodeContract(Buffer.alloc(32, 7));
const OWNER = { owner: "33".repeat(32) };

test("a market's contract on Stellar is made and its record lent once, and then it is told each minute if there is something new", async (t) => {
  const { calls, did, kept, world, begin, settled, moves, minutes, pause, file } = await keeping(t, OWNER);
  await begin();
  assert.deepEqual(calls.filter((name) => !["open", "close"].includes(name)), ["faucet", "make", "keep", "lend", "report"]);
  assert.equal(kept(), 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).home, HOME);
  await minutes(2);
  assert.deepEqual([did("report"), did("renew")], [1, 1], "nothing is new, and its contract is looked at");
  settled();
  world.fails = true;
  await minutes();
  world.fails = false;
  t.mock.timers.tick(10_000);
  await pause();
  assert.equal(did("report"), 3, "one that failed is made up for soon");
  world.told = false;
  t.mock.timers.tick(40_000);
  await pause();
  assert.equal(did("report"), 3, "and then it is each minute again");
  world.told = true;
  await minutes(2);
  assert.equal(did("report"), 3);
  // Nobody plays, and no event says that the owner moved money.
  for (const [amount, reports] of [[-3n, 4], [2n, 5]] as const) {
    moves(amount);
    await minutes(3);
    assert.equal(did("report"), reports, `${amount} once`);
  }

  // A restart finds all of it done.
  await begin();
  assert.deepEqual([did("make"), did("lend"), did("report"), kept()], [1, 1, 5, 2]);
  world.refuses = true;
  world.lent = undefined;
  assert.equal((await begin()).home(), HOME, "said whether or not its record is lent");
  assert.equal(kept(), 2);
});

test("a record that the session refuses is lent again, each time later, and never said to be there", async (t) => {
  const { did, kept, world, begin, minutes } = await keeping(t, { ...OWNER, home: HOME });
  world.refuses = true;
  await begin();
  assert.deepEqual([did("lend"), kept(), did("report")], [1, 0, 0]);
  await minutes(7);
  assert.equal(did("lend"), 4, "after 1, 2 and 4 minutes");
  world.refuses = false;
  await minutes(8);
  assert.deepEqual([did("lend"), kept(), did("report")], [5, 1, 1]);
});

test("a record that goes home while the keeper runs is lent again", async (t) => {
  const { did, kept, world, begin, settled, minutes } = await keeping(t, { ...OWNER, home: HOME });
  await begin();
  assert.deepEqual([did("lend"), did("report")], [1, 1]);
  world.leaves = true;
  settled();
  await minutes(2);
  assert.deepEqual([did("lend"), did("report"), kept()], [2, 3, 2]);
  await minutes();
  assert.equal(did("report"), 3);
});

test("a record that goes home while nobody plays is lent again within a minute", async (t) => {
  const { did, kept, world, begin, minutes } = await keeping(t, { ...OWNER, home: HOME });
  await begin();
  await minutes(2);
  assert.deepEqual([did("lend"), kept()], [1, 1]);
  world.lent = world.here = undefined;
  await minutes();
  assert.deepEqual([did("lend"), did("report"), kept()], [2, 1, 2]);
});

test("a new record counts as lent while Stellar's server is behind", async (t) => {
  const { did, kept, world, begin } = await keeping(t, { ...OWNER, home: HOME });
  world.isBehind = true;
  await begin();
  assert.deepEqual([did("lend"), kept(), did("report")], [1, 1, 1]);
});

test("a stop waits for the contract that is being made on Stellar, and writes it down", async (t) => {
  const { world, begin, file } = await keeping(t, OWNER);
  world.slow = 1500;
  const keeper = await begin();
  await keeper.stop();
  assert.equal(JSON.parse(readFileSync(file, "utf8")).home, HOME);
});

test("a market that is ending is watched until its owner took the pool out and Stellar was told", async (t) => {
  const { did, world, begin, settled, moves, minutes } = await keeping(t, { ...OWNER, home: HOME });
  const keeper = await begin(true);
  settled();
  await minutes(3);
  assert.equal(did("report"), 2, "its last settlement");
  assert(!keeper.isDone(), "the pool is still there");
  world.fails = true;
  moves(-5n);
  await minutes(2);
  assert(!keeper.isDone(), "not told");
  world.fails = false;
  await minutes(2);
  assert(keeper.isDone());
  assert(world.told);
});

test("a stop tells what is untold, but does not wait long for it", async (t) => {
  const { did, world, begin, settled } = await keeping(t, { ...OWNER, home: HOME });
  const keeper = await begin();
  settled();
  await keeper.stop();
  assert.equal(did("report"), 2);
  assert(world.told);
  const next = await begin();
  settled();
  world.slow = 15_000;
  const from = performance.now();
  await next.stop();
  const took = performance.now() - from;
  assert(took > 9000 && took < 12_000, `${took} ms`);
});

test("nothing is lent to a session without room", async (t) => {
  const { did, world, begin } = await keeping(t, { ...OWNER, home: HOME });
  world.full = true;
  await begin();
  assert.deepEqual([did("keep"), did("lend")], [0, 0]);
});

test("its contract on Stellar is looked after once an hour while nothing can be told, and it's told if that fails", async (t) => {
  const { did, wrong, world, begin, minutes, hourLater } = await keeping(t, { ...OWNER, home: HOME });
  [world.full, world.stellarIsDown] = [true, true];
  const keeper = await begin();
  await minutes(3);
  assert.deepEqual([did("renew"), did("keep"), wrong.size], [1, 0, 0]);
  await hourLater();
  assert.deepEqual([did("renew"), [...wrong]], [2, [`renew ${HOME}`]]);
  world.stellarIsDown = false;
  await hourLater();
  assert.deepEqual([did("renew"), did("keep"), wrong.size], [3, 0, 0]);
  world.stellarIsDown = true;
  await hourLater();
  await hourLater();
  assert.equal(wrong.size, 1);
  await keeper.stop();
  assert.equal(wrong.size, 0, "a market that is over has nothing left to renew");
});

test("a market goes on while Stellar does not answer, and asks the faucet once", async (t) => {
  const { did, kept, world, begin, minutes } = await keeping(t, OWNER);
  world.stellarIsDown = true;
  const keeper = await begin();
  await minutes(3);
  assert(did("open") > 0, "columns still open");
  assert.deepEqual([did("make"), did("faucet"), kept()], [3, 1, 0]);
  await keeper.stop();
  await begin();
  assert.equal(did("faucet"), 1, "nor after a restart");
});

const refusals = (said: Record<string, unknown>[]) => said.map(({ kind }) => kind).filter((kind) => kind === "refused" || kind === "accepted");

test("while Stellar refuses the totals no column is opened, but bets are settled, and new totals go out until it takes them", async (t) => {
  const { did, said, world, begin, settled, minutes, opened } = await keeping(t, { ...OWNER, home: HOME });
  world.says = true;
  await begin();
  assert(await opened() > 0);
  world.says = false;
  settled();
  await minutes();
  assert.deepEqual([did("report"), did("withdraw")], [2, 0]);
  assert.equal(await opened(), 0);
  assert.deepEqual(refusals(said), ["refused"]);
  const closed = did("close");
  assert(closed > 0, "what is open still ends");
  settled();
  await minutes();
  assert.deepEqual([did("report"), did("withdraw")], [3, 0], "the last bets are reported as ever");
  // Nothing is new to the session, so it has to be told anew: after 1, 2 and 4 minutes.
  await minutes(7);
  assert.deepEqual([did("report"), did("withdraw")], [6, 3]);
  assert.equal(await opened(), 0);
  world.says = true;
  await minutes(8);
  assert.deepEqual([did("report"), did("withdraw")], [7, 4]);
  assert(await opened() > 0);
  assert.deepEqual(refusals(said), ["refused", "accepted"]);
  await minutes(3);
  assert.equal(did("withdraw"), 4);
});

test("while Stellar refuses the totals a bet is settled as soon as it is touched, and any other as its column ends", async (t) => {
  const { did, said, world, begin, bets, touches, minutes, opened, soon } = await keeping(t, { ...OWNER, home: HOME });
  world.says = false;
  const keeper = await begin();
  await minutes();
  assert.equal(await opened(), 0);
  assert.deepEqual(refusals(said), ["refused"]);
  const column = Math.floor(Date.now() / 5000) + 3;
  bets(1, column);
  await soon();
  assert.deepEqual([did("settle"), keeper.openTaps()], [0, 1]);
  touches(column);
  await soon();
  assert.deepEqual([did("settle"), keeper.openTaps()], [1, 0], "touched");
  bets(2, column);
  await soon();
  assert.deepEqual([did("settle"), keeper.openTaps()], [1, 1]);
  assert.equal(await opened(), 0, "still refused");
  await soon();
  assert.deepEqual([did("settle"), keeper.openTaps()], [2, 0], "its column ended");
});

test("a keeper that starts again while its totals are refused opens nothing, also if Stellar is silent then", async (t) => {
  const { did, hub, world, begin, minutes, opened, file } = await keeping(t, { ...OWNER, home: HOME });
  world.says = false;
  const keeper = await begin();
  await minutes();
  assert.equal(await opened(), 0);
  await keeper.stop();
  assert.equal(JSON.parse(readFileSync(file, "utf8")).verdict.ok, false);
  hub.world.isDown = true;
  const before = did("open");
  await begin();
  assert.equal(await opened(), 0);
  assert.equal(did("open"), before, "not even at the start");
  // Its place in Stellar's log is gone by now, so it reads from further back.
  [world.says, hub.world.isDown, hub.world.latest, hub.world.oldest] = [true, false, LATEST + 1000, LATEST + 1];
  await minutes(4);
  assert(await opened() > 0);
});

test("a silent Stellar and a market without a report stop no board", async (t) => {
  const { did, said, hub, world, begin, settled, minutes, opened } = await keeping(t, { ...OWNER, home: HOME });
  await begin();
  assert.equal(did("report"), 1);
  assert(await opened() > 0, "no answer yet");
  hub.world.isDown = true;
  settled();
  await minutes(5);
  assert(await opened() > 0, "none at all");
  assert.deepEqual([refusals(said), did("withdraw")], [[], 0]);
  assert(said.some(({ job }) => job === "hear Stellar's answer"));
  world.lent = world.here = undefined;
  assert(await opened() > 0);
});

test("new totals go out once an hour at least while they are refused, and soon again after the next refusal", async (t) => {
  const { did, said, world, begin, settled, minutes } = await keeping(t, { ...OWNER, home: HOME });
  world.says = false;
  await begin();
  /** After how many minutes each time. */
  const gaps = async (count: number) => {
    const found: number[] = [];
    for (let minute = 1, last = 0; found.length < count && minute < 130; minute++) {
      const before = did("withdraw");
      await minutes();
      if (did("withdraw") > before) [found[found.length], last] = [minute - last, minute];
    }
    return found;
  };
  assert.deepEqual((await gaps(8)).slice(1), [1, 2, 4, 8, 16, 32, 60]);
  world.says = true;
  await gaps(1);
  await minutes(2);
  assert.deepEqual(refusals(said), ["refused", "accepted"]);
  world.says = false;
  settled();
  assert.deepEqual((await gaps(4)).slice(1), [1, 2, 4]);
  assert.deepEqual(refusals(said), ["refused", "accepted", "refused"]);
});

test("a refusal that came while no keeper ran is heard before a column opens, and a silent Stellar is not waited for", async (t) => {
  const { hub, world, begin, opened, soon } = await keeping(t, { ...OWNER, home: HOME, verdict: { number: "4", ok: true } });
  world.told = true;
  hub.world.slow = 300;
  hub.log.push({ app: HOME, number: 5n, ok: false });
  const keeper = await begin();
  assert.equal(await soon(), 0, "no answer yet");
  await new Promise((done) => setTimeout(done, 1200));
  assert.equal(await soon(), 0, "refused");
  await keeper.stop();

  // That one was accepted later, and then Stellar falls silent.
  hub.log.push({ app: HOME, number: 6n, ok: true });
  hub.world.slow = 0;
  const next = await begin();
  await new Promise((done) => setTimeout(done, 50));
  assert(await soon() > 0, "as soon as it is heard");
  await next.stop();
  hub.world.isDown = true;
  await begin();
  assert.equal(await soon(), 0);
  assert(await opened() > 0, "a few seconds later");
});

test("a computer's clock that was a day ahead and is set right keeps no column from opening", async (t) => {
  const { hub, world, begin, opened, soon } = await keeping(t, { ...OWNER, home: HOME });
  hub.world.isDown = true;
  world.isLosing = true;
  await begin();
  assert.equal(await soon(), 0, "no answer from Stellar yet");
  const setBack = () => {
    const ahead = Date.now;
    t.mock.method(Date, "now", () => ahead() - 86_400_000);
  };
  setBack();
  assert(await opened() > 0);
  world.isLosing = false;
  assert.equal(await soon(), 0, "a rest, as the market lost too much");
  setBack();
  assert(await opened() > 0);
});

test("a look that fails, or reaches a server that is behind, goes on from the same place later", async (t) => {
  const cursor = `${BigInt(LATEST - 9000) << 32n}-0`;
  const { said, hub, world, begin, opened } = await keeping(t, { ...OWNER, home: HOME, verdict: { number: "4", ok: true, cursor } });
  world.told = true;
  hub.log.push({ app: HOME, number: 5n, ok: false, ledger: LATEST - 8999 });
  hub.world.isDown = true;
  await begin();
  assert(await opened() > 0);
  [hub.world.isDown, hub.world.latest] = [false, LATEST - 9001];
  assert(await opened() > 0);
  assert.deepEqual(new Set(said.filter(({ job }) => job === "hear Stellar's answer").map(({ why }) => why)),
    new Set(["Stellar does not answer", "startLedger must be within the ledger range"]));
  hub.world.latest = LATEST;
  assert.equal(await opened(), 0, "further back than a first look goes");
  assert.deepEqual(refusals(said), ["refused"]);
});

test("a report's answer is heard within ten seconds, however long there was none before", async (t) => {
  const { did, said, world, begin, settled, minutes, opened } = await keeping(t, { ...OWNER, home: HOME });
  await begin();
  await minutes(4);
  assert.equal(did("report"), 1);
  world.says = false;
  settled();
  await minutes();
  assert.equal(did("report"), 2);
  assert.equal(await opened(), 0);
  assert.deepEqual(refusals(said), ["refused"]);
});

test("an answer is heard while the next hand-over waits its turn", async (t) => {
  const { did, hub, world, begin, minutes, opened } = await keeping(t, { ...OWNER, home: HOME, verdict: { number: "4", ok: false } });
  world.refuses = true;
  await begin();
  await minutes(4);
  assert.equal(did("lend"), 3, "after 1 and 2 minutes, and the next is due after 4");
  hub.log.push({ app: HOME, number: 5n, ok: true });
  await minutes();
  assert(await opened() > 0);
  assert.equal(did("lend"), 3);
});

test("a page finds a refusal of the last 8,000 ledgers, or as far back as Stellar goes", async () => {
  const { log, world, verdict } = hubLog();
  log.push({ app: HOME, number: 5n, ok: false, ledger: LATEST - 8001 });
  assert.equal((await verdict(HOME)).ok, undefined);
  log.push({ app: HOME, number: 6n, ok: false, ledger: LATEST - 8000 });
  assert.equal((await verdict(HOME)).ok, false);
  world.oldest = LATEST - 100;
  assert.equal((await verdict(HOME)).ok, undefined);
  log.push({ app: HOME, number: 7n, ok: false, ledger: LATEST - 50 });
  assert.equal((await verdict(HOME)).ok, false);
});

test("an old refusal says nothing once later totals were taken over", async (t) => {
  const { said, hub, begin, minutes, opened } = await keeping(t, { ...OWNER, home: HOME });
  hub.log.push({ app: HOME, number: 7n, ok: false }, { app: HOME, number: 8n, ok: false }, { app: HOME, number: 9n, ok: true });
  await begin();
  assert(await opened() > 0);
  hub.log.push({ app: HOME, number: 6n, ok: false });
  await minutes(2);
  assert(await opened() > 0, "heard late");
  assert.deepEqual(refusals(said), []);
  hub.log.push({ app: HOME, number: 10n, ok: false });
  await minutes();
  assert.equal(await opened(), 0);
});

test("of two markets only the one that is refused stops", async (t) => {
  const { said, hub, begin, minutes, opened } = await keeping(t, { ...OWNER, home: HOME });
  const other = StrKey.encodeContract(Buffer.alloc(32, 8));
  hub.log.push({ app: HOME, number: 7n, ok: true }, { app: other, number: 8n, ok: false }, { app: other, number: 9n, ok: false });
  await begin();
  await minutes();
  assert(await opened() > 0);
  assert.deepEqual(refusals(said), []);
  assert.equal((await hub.verdict(other)).ok, false);
  assert.equal((await hub.verdict(HOME)).ok, true);
});

test("a market from before there were totals gets no calls that its contract does not know", async (t) => {
  const { did, begin, settled, minutes } = await keeping(t, {});
  await begin();
  settled();
  await minutes();
  assert.deepEqual(["faucet", "make", "keep", "lend", "report"].map(did), [0, 0, 0, 0, 0]);
});

test("a program that goes on with a contract made from other code says so", () => {
  const said: unknown[] = [];
  const look = (saved: Parameters<typeof sameCode>[0], code: string) =>
    sameCode(saved, [Buffer.from(code)], (event) => said.push(event.app));
  const saved: Parameters<typeof sameCode>[0] = {};
  look(saved, "one");
  look(saved, "two");
  saved.app = "here";
  look(saved, "two");
  assert.deepEqual(said, []);
  look(saved, "three");
  assert.deepEqual(said, ["here"]);
});

test("a market is made on its own pair's feed, with that pair's row and margin", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tapline-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const stop = new Error("enough was seen");
  let made: Uint8Array | undefined;
  const flyby = {
    wallet: () => ({
      account: { address: address(1) },
      deployContractAndWait: async (_: unknown, { initializer }: { initializer: { calldata: Uint8Array } }) => {
        made = initializer.calldata;
        throw stop;
      },
    }),
    client: {},
    faucet: async () => {},
    status: {
      feeds: [{ name: "BTC/USD", engine: toBase58(address(9)) }, { name: "XLM/USD", engine: toBase58(address(10)) }],
      tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }],
    },
  } as unknown as Flyby;
  const file = join(dir, "market.json");
  await assert.rejects(startKeeper(flyby, { file, pair: PAIRS.xlm, pool: 0n, leastStake: 1n, report: () => {} }), stop);
  const asked = { owner: address(1), token: address(8), feed: address(10), row: PAIRS.xlm.row, share: PAIRS.xlm, wildest: PAIRS.xlm.wildest, lead: BigInt(LEAD), leastStake: 1n, mostPayout: 500n * DOLLAR };
  assert.deepEqual(made, Tapline.v0_1.initialize.invocation(address(5), gas(), asked).calldata);
});

test("with nobody there no column is opened, but a bet is still settled, and the first who comes has columns within a second", async (t) => {
  // Ten past the hour, as no column is opened just after one.
  const clock = Date.now;
  const ahead = 600_000 - (clock() % 3_600_000);
  t.mock.method(Date, "now", () => clock() + ahead);
  const dir = mkdtempSync(join(tmpdir(), "keeper-"));
  const file = join(dir, "keeper.json");
  const app = toBase58(address(1));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, funded: true }));
  let connected = () => {};
  const opens: { at: number; column: number }[] = [];
  const hex = (column: number) => Buffer.from(Tapline.v0_1.open.invocation(address(1), gas(), { column: BigInt(column) }).calldata).toString("hex");
  const executeAndWait = async ({ invocation }: { invocation: { entrypoint: Uint8Array; calldata: Uint8Array } }) => {
    if (toBase58(invocation.entrypoint) === toBase58(Tapline.v0_1.open.entrypoint))
      for (let column = Math.floor(Date.now() / 5000), i = 0; i < 12; i++) if (hex(column + i) === Buffer.from(invocation.calldata).toString("hex")) opens.push({ at: performance.now(), column: column + i });
    throw new Error("no");
  };
  const flyby = {
    status: { feeds: [{ name: PAIRS.btc.feed, engine: toBase58(address(9)) }], tokens: [{ symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(7) }, executeAndWait }),
    client: { getEvents: async () => ({ events: [event("TapEvent", 3, BigInt(Math.floor(Date.now() / 5000) - 10))], nextCursor: null }) },
    follow: (options: { connected: () => void }) => ((connected = options.connected), () => {}),
  } as unknown as Flyby;
  let alone = true;
  const tried: string[] = [];
  const keeper = await startKeeper(flyby, { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, isAlone: () => alone, report: ({ job }) => tried.push(String(job)) });
  t.after(keeper.stop);
  connected();
  await new Promise((done) => setTimeout(done, 1500));
  assert.ok(tried.some((job) => job.startsWith("settle")), "the bet is seen to");
  // This is what keeps the session awake.
  assert.equal(keeper.openTaps(), 1);
  assert.ok(!tried.some((job) => job.startsWith("open")));
  // Whoever comes waits for the nearest one, so nothing goes before or beside it.
  for (let i = 0; i < 6; i++) {
    [alone, opens.length] = [false, 0];
    const from = performance.now();
    await new Promise((done) => setTimeout(done, 400));
    const [nearest, next] = opens;
    assert(nearest && nearest.at - from < 150, `the first after ${nearest && nearest.at - from} ms`);
    assert(next && next.at - nearest.at > 20 && opens.length > 6, "then the others");
    assert(opens.every(({ column }) => column >= nearest.column));
    alone = true;
    await new Promise((done) => setTimeout(done, 300 + 40 * i));
  }
});
