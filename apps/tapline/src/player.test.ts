import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { type Flyby, NoAnswer, NotTaken } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { address, session } from "../../pretend.ts";
import { DOLLAR, inUnits, STAKES } from "./market.ts";
import { Player } from "./player.ts";
import { tapline } from "./tapline.ts";

const [XLMS, DOLLARS] = [toBase58(address(8)), toBase58(address(9))];

const TOKENS = [{ symbol: "XLM", engine: XLMS, stellar: "XLM" }, { symbol: "TESTUSD", engine: DOLLARS, stellar: "TESTUSD" }];

/** A session whose faucet gives dollars, and whose game may take none until it is allowed to. */
function fresh() {
  const { flyby, asked, balances } = session();
  const done = { gifts: 0, leaves: 0, tokens: [] as (number | undefined)[] };
  let may = 0n;
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: may }));
  flyby.approve = (async (...[, , , amount]: Parameters<Flyby["approve"]>) => {
    done.leaves++;
    may += amount;
  }) as never;
  flyby.faucet = async (_player, _account, tokens) => {
    done.gifts++;
    done.tokens.push(tokens);
    balances[DOLLARS]! += 1000n * DOLLAR;
    return false;
  };
  return { flyby, asked, balances, done, leave: (now?: bigint) => (now === undefined ? may : (may = now)) };
}

test("a new player gets dollars and lets the game take them once, however many taps wait for it", async () => {
  const { flyby, balances, done } = fresh();
  const player = new Player(flyby, address(1));
  assert.deepEqual(await Promise.all([player.ready(), player.ready(), player.ready()]), [false, false, false]);
  assert.equal(await player.ready(), false);
  await new Player(flyby, address(1)).ready();
  assert.deepEqual([done.gifts, done.leaves, balances[DOLLARS]], [1, 1, 1000n * DOLLAR]);
  // Fewer tokens for storage, so that more players behind one address get in.
  assert(done.tokens[0]! < 20);
});

test("the game may take ten times what a player starts with, and what it could take before comes down to that", async () => {
  const { flyby, leave } = fresh();
  const player = new Player(flyby, address(1));
  await player.ready();
  assert.equal(leave(), 10_000n * DOLLAR);
  for (const had of [100_000n, 4999n]) {
    leave(had * DOLLAR);
    await player.funds();
    await new Promise((done) => setTimeout(done));
    assert.equal(leave(), 10_000n * DOLLAR, `${had} before`);
  }
});

test("the sign-in brings the dollars once, together with a tap, and none to one who can still tap", async () => {
  const { flyby, balances, done } = fresh();
  const player = new Player(flyby, address(1));
  const arrival = player.arrival({} as HTMLElement);
  assert.equal(await arrival.isHere(), false);
  assert.equal(await player.arrival({} as HTMLElement, () => true).isHere(), true, "theirs are on their way from Stellar");
  const places: number[] = [];
  await Promise.all([arrival.bring((place) => places.push(place)), player.ready()]);
  assert.deepEqual([places, done.gifts, done.leaves, balances[DOLLARS]], [[0, 1], 1, 1, 1000n * DOLLAR]);
  balances[DOLLARS] = inUnits(STAKES[0]!);
  assert.equal(await arrival.isHere(), true);
});

test("on a phone the dollars come without a window over the squares", (t) => {
  const player = new Player(fresh().flyby, address(1));
  let isPhone = true;
  t.after(() => Reflect.deleteProperty(globalThis, "matchMedia"));
  Object.assign(globalThis, { matchMedia: (query: string) => ({ matches: isPhone && query === "(max-width: 639px), (max-height: 480px)" }) });
  // Where the page's look is that of a phone.
  assert(readFileSync(new URL("style.css", import.meta.url), "utf8").includes("@media (max-width: 639px), (max-height: 480px) {"));
  assert.equal(player.arrival({} as HTMLElement).isAside, true);
  isPhone = false;
  assert.equal(player.arrival({} as HTMLElement).isAside, false);
});

test("where no window tells why the dollars don't come, the page is told", async (t) => {
  t.after(() => Reflect.deleteProperty(globalThis, "matchMedia"));
  const { flyby } = fresh(), refusal = new NotTaken("This session has nearly run out of room");
  flyby.faucet = async () => { throw refusal; };
  const told: unknown[] = [];
  for (const matches of [true, false]) {
    Object.assign(globalThis, { matchMedia: () => ({ matches }) });
    const { bring } = new Player(flyby, address(1)).arrival({} as HTMLElement, undefined, (e) => told.push(e));
    await assert.rejects(bring(() => {}), refusal);
    assert.deepEqual(told, [refusal], "the window tells it by itself");
  }
});

test("a player who ran out gets more and is told so, and one who lost only the leave is not", async () => {
  const { flyby, balances, done } = fresh();
  const player = new Player(flyby, address(1));
  await player.ready();
  // Enough for the smallest stake is enough.
  balances[DOLLARS] = inUnits(STAKES[0]!);
  await player.funds();
  assert.equal(await player.ready(), false);
  assert.equal(done.gifts, 1);
  balances[DOLLARS] = inUnits(STAKES[0]!) - 1n;
  await player.funds();
  assert.equal(await player.ready(), true);
  assert.deepEqual([done.gifts, done.leaves], [2, 1]);
});

test("a page opened again or twice while the faucet is asked waits for that answer", async () => {
  const { flyby, balances, done } = fresh();
  const give = flyby.faucet;
  let answer = () => {};
  flyby.faucet = async (...args) => {
    await new Promise<void>((go) => (answer = go));
    return give(...args);
  };
  const first = new Player(flyby, address(1)).ready();
  await new Promise((go) => setTimeout(go, 20));
  const second = new Player(flyby, address(1)).ready();
  await new Promise((go) => setTimeout(go, 150));
  answer();
  await Promise.all([first, second]);
  assert.deepEqual([done.gifts, balances[DOLLARS]], [1, 1000n * DOLLAR]);
});

test("a gift whose answer was lost is found, not asked for again", async () => {
  const { flyby, done } = fresh();
  const give = flyby.faucet;
  flyby.faucet = async (...args) => {
    await give(...args);
    throw new TypeError("the connection was lost");
  };
  const player = new Player(flyby, address(1));
  await assert.rejects(player.ready(), /connection was lost/);
  assert.equal(await player.ready(), false);
  assert.equal(done.gifts, 1);
});

test("dollars that came since the page last looked, by another tab or an answer that was lost late, are found", async () => {
  const { flyby, done } = fresh();
  const [one, two] = [new Player(flyby, address(1)), new Player(flyby, address(1))];
  await Promise.all([one.funds(), two.funds()]);
  await one.ready();
  await two.ready();
  assert.equal(done.gifts, 1);
});

test("a faucet that refuses is asked again by the next tap, and one that is out of dollars says so", async () => {
  const { flyby, balances, done } = fresh();
  const give = flyby.faucet;
  flyby.faucet = async () => {
    throw new NotTaken("Too many faucet requests; try again later");
  };
  const player = new Player(flyby, address(1));
  await assert.rejects(player.ready(), /Too many/);
  flyby.faucet = give;
  const from = Date.now();
  await player.ready();
  assert(Date.now() - from < 1000 && done.gifts === 1);
  let asked = 0;
  balances[DOLLARS] = 0n;
  await player.funds();
  flyby.faucet = async () => !asked++ && false;
  await assert.rejects(player.ready(), NotTaken);
  assert.equal(asked, 3);
});

test("a tap without an answer is given up after three seconds, when its call can't run any more", async () => {
  const { flyby } = fresh();
  let asked: [{ expiryBlocks: bigint }, { timeoutMs?: number }] | undefined;
  flyby.wallet = (() => ({ account: { address: address(2) }, executeAndWait: async (...args: NonNullable<typeof asked>) => {
    asked = args;
    throw new Error("the wait is over");
  } })) as never;
  const player = new Player(flyby, address(1));
  await assert.rejects(player.tap(1, 1, DOLLAR, 0n), NoAnswer);
  assert.deepEqual([asked![0].expiryBlocks * BigInt(flyby.status.blockMs), asked![1].timeoutMs], [3000n, 3000]);
});

test("one who cashed out gets new dollars with the next tap", async () => {
  const { flyby, balances } = fresh();
  const player = new Player(flyby, address(1));
  await player.ready();
  await player.payOut(player.account, address(9), 1000n * DOLLAR, async () => {});
  assert.equal(balances[DOLLARS], 0n);
  assert.equal(await player.ready(), true);
});

/** A session after some taps, 20 to a column: all but the last `open` are settled, latest first. The first of these was turned
 * down before, and the last is not decided. */
function played(taps: number, open: number) {
  const player = { addresses: [address(1)], topics: { player: address(2) } };
  const KINDS = ["TapEvent", "LandEvent", "SettleEvent"] as const;
  const made = (kind: (typeof KINDS)[number], row: number, block: number, counted = true) => {
    const { topics: wanted } = tapline.v0_1[kind].filter(player);
    const data = new CxsWriter();
    data.writeUint64(BigInt(1000 + Math.floor(row / 20)));
    data.writeUint64(BigInt(row));
    data.writeInt128(DOLLAR / 10n);
    if (kind !== "TapEvent") data.writeInt128(DOLLAR / 2n);
    if (kind !== "LandEvent") data.writeUint64(5n);
    if (kind === "SettleEvent") data.writeBool(counted);
    return { kind, event: { topics: [wanted!.topic0![0]!, wanted!.topic1![0]!], data: data.finish() }, blockHeight: BigInt(block) };
  };
  const rows = Array.from({ length: taps }, (_, i) => i), first = taps - open;
  const all = [
    ...rows.map((i) => made("TapEvent", i, 100 + 5 * i)), ...rows.slice(0, -1).map((i) => made("LandEvent", i, 101 + 5 * i)),
    made("TapEvent", first, 97 + 5 * first), made("SettleEvent", first, 99 + 5 * first, false),
    ...rows.slice(0, first).map((i) => made("SettleEvent", i, 1000 - i)),
  ].sort((a, b) => Number(b.blockHeight - a.blockHeight));
  const topicOf = (kind: (typeof KINDS)[number]) => toBase58(tapline.v0_1[kind].filter(player).topics!.topic0![0]! as ContractAddress);
  return {
    status: { hub: "hub", tokens: TOKENS },
    wallet: () => ({ account: { address: address(2) } }),
    client: {
      getEvents: async ({ filters, cursor }: { filters: { topics: { topic0: ContractAddress[] } }[]; cursor?: string }) => {
        const log = all.filter(({ kind }) => topicOf(kind) === toBase58(filters[0]!.topics.topic0[0]!));
        const from = Number(cursor ?? 0);
        return { events: log.slice(from, from + 50), nextCursor: from + 50 < log.length ? String(from + 50) : null };
      },
    },
  } as unknown as Flyby;
}

for (const taps of [3, 50, 51, 120]) {
  test(`of ${taps} taps, exactly those not settled come back as open, and one that was turned down only as it was tapped again`, async () => {
    const { squares, settlements, isWhole } = await new Player(played(taps, 3), address(1)).history();
    assert(isWhole);
    assert.deepEqual(squares.map(({ row, stake, waiting }) => [row, stake > 0, waiting > 0]), [[taps - 3, true, false], [taps - 2, true, false], [taps - 1, false, true]]);
    assert.equal(settlements.filter((e) => e.name === "SettleEvent" && !e.fields.counted).length, 1);
  });
}

test("what a player has on the other board is read with the key of this page's", async (t) => {
  const flyby = played(3, 1), asked = new Set<unknown>();
  const { getEvents } = flyby.client;
  t.mock.method(flyby.client, "getEvents", (all: Parameters<typeof getEvents>[0]) => {
    for (const { addresses, topics } of all.filters ?? []) asked.add(JSON.stringify([addresses, topics?.topic1]));
    return getEvents(all);
  });
  const { settlements } = await new Player(flyby, address(1)).history(address(3));
  assert.equal(settlements.length, 3);
  assert.deepEqual([...asked], [JSON.stringify([[address(3)], [address(2)]])]);
});

test("a look back that ends before the player's own taps says so", async () => {
  let pages = 0;
  const flyby = {
    status: { hub: "hub", tokens: TOKENS },
    wallet: () => ({ account: { address: address(2) } }),
    client: { getEvents: async () => ({ events: [], nextCursor: String(++pages) }) },
  } as unknown as Flyby;
  assert.deepEqual(await new Player(flyby, address(1)).history(), { squares: [], taps: [], settlements: [], isWhole: false, from: 0 });
  assert.equal(pages, 20);
});

test("a look back says from which column on the session surely has all taps", async () => {
  let oldest = 1n;
  const flyby = {
    status: { hub: "hub", tokens: TOKENS },
    wallet: () => ({ account: { address: address(2) } }),
    client: {
      getEvents: async () => ({ events: [], nextCursor: null, oldestIndexedBlockHeight: oldest }),
      getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: blockHeight * 1_000_000_000n }),
    },
  } as unknown as Flyby;
  const from = async () => (await new Player(flyby, address(1)).history()).from;
  assert.equal(await from(), 0);
  // It began in column 1000. Until then taps went up to eight columns ahead.
  oldest = 5001n;
  assert.equal(await from(), 1009);
});

test("a balance read after a change is never from before it", async () => {
  const asked: (bigint | undefined)[] = [];
  const flyby = {
    status: { hub: "hub", tokens: TOKENS },
    wallet: () => ({ account: { address: address(2) } }),
    balance: async (_token: unknown, _player: unknown, since?: bigint) => (asked.push(since), 0n),
  } as unknown as Flyby;
  const player = new Player(flyby, address(1));
  player.changed(9n);
  player.changed(7n);
  await player.balance();
  assert.deepEqual(asked, [9n]);
});
