import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { type Flyby, NETWORKS, NoAnswer, NotTaken } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Account, contract, Keypair, Operation, rpc, TransactionBuilder } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { address, session, signer } from "../../pretend.ts";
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

test("one who cashed out gets new dollars with the next tap", async () => {
  const { flyby, balances } = fresh();
  const player = new Player(flyby, address(1));
  await player.ready();
  await player.payOut(player.account, address(9), 1000n * DOLLAR, async () => {});
  assert.equal(balances[DOLLARS], 0n);
  assert.equal(await player.ready(), true);
});

/** A session after some taps, 20 to a column: all but the last `open` are settled, latest first. */
function played(taps: number, open: number) {
  const made = (kind: "TapEvent" | "SettleEvent", rows: number[], from: number) =>
    rows.map((i, n) => {
      const { topics: wanted } = tapline.v0_1[kind].filter({ addresses: [address(1)], topics: { player: address(2) } });
      const data = new CxsWriter();
      data.writeUint64(BigInt(1000 + Math.floor(i / 20)));
      data.writeUint64(BigInt(i));
      data.writeInt128(10n);
      data.writeInt128(30n);
      const event = { topics: [wanted!.topic0![0]!, wanted!.topic1![0]!], data: data.finish() };
      return { event, blockHeight: BigInt(from + n) };
    }).reverse();
  const rows = Array.from({ length: taps }, (_, i) => i);
  const logs = { TapEvent: made("TapEvent", rows, 100), SettleEvent: made("SettleEvent", rows.slice(0, taps - open).reverse(), 230) };
  const topic = (kind: keyof typeof logs) => tapline.v0_1[kind].filter({ addresses: [address(1)], topics: { player: address(2) } }).topics!.topic0![0]!;
  const tapTopic = toBase58(topic("TapEvent") as ContractAddress);
  return {
    status: { hub: "hub", tokens: TOKENS },
    wallet: () => ({ account: { address: address(2) } }),
    client: {
      getEvents: async ({ filters, cursor }: { filters: { topics: { topic0: ContractAddress[] } }[]; cursor?: string }) => {
        const log = logs[toBase58(filters[0]!.topics.topic0[0]!) === tapTopic ? "TapEvent" : "SettleEvent"];
        const from = Number(cursor ?? 0);
        return { events: log.slice(from, from + 50), nextCursor: from + 50 < log.length ? String(from + 50) : null };
      },
    },
  } as unknown as Flyby;
}

for (const taps of [3, 50, 51, 120]) {
  test(`of ${taps} taps, exactly those not settled come back as open`, async () => {
    const { taps: seen, settlements, isWhole } = await new Player(played(taps, 3), address(1)).history();
    assert(isWhole);
    const done = new Set(settlements.map((e) => e.fields.row));
    const open = [taps - 3, taps - 2, taps - 1].map(BigInt);
    assert.deepEqual(seen.map((e) => e.fields.row).filter((row) => !done.has(row)), open);
  });
}

test("a look back that ends before the player's own taps says so", async () => {
  let pages = 0;
  const flyby = {
    status: { hub: "hub", tokens: TOKENS },
    wallet: () => ({ account: { address: address(2) } }),
    client: { getEvents: async () => ({ events: [], nextCursor: String(++pages) }) },
  } as unknown as Flyby;
  assert.deepEqual(await new Player(flyby, address(1)).history(), { taps: [], settlements: [], isWhole: false, from: 0 });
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
