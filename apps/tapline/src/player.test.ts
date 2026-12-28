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
  return { flyby, asked, balances, done };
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

test("the sign-in brings the dollars once, together with a tap, and none to one who can still tap", async () => {
  const { flyby, balances, done } = fresh();
  const player = new Player(flyby, address(1));
  const arrival = player.arrival({} as HTMLElement);
  assert.equal(await arrival.isHere(), false);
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
  assert.equal(await player.cashOutDollars(), 1000n * DOLLAR);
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
  assert.deepEqual(await new Player(flyby, address(1)).history(), { taps: [], settlements: [], isWhole: false });
  assert.equal(pages, 20);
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

/** Stellar and an account on it that `held` dollars, and what became of a transaction that this page did not hear of. */
function bringing(t: TestContext, held: bigint) {
  const { flyby } = fresh();
  Object.assign(flyby.status, { network: NETWORKS.local });
  const world = { held, hears: true, found: { status: "NOT_FOUND", latestLedgerCloseTime: 1000 }, signed: [] as bigint[] };
  const key = Keypair.random();
  t.mock.method(rpc.Server.prototype, "getTransaction", async () => world.found);
  t.mock.method(rpc.Server.prototype, "sendTransaction", async () => { throw new NoAnswer("no answer"); });
  t.mock.method(rpc.Server.prototype, "getAccount", async () => new Account(key.publicKey(), "1"));
  flyby.deposit = async (_from, token, to, amount, kept) => {
    assert.deepEqual([token, toBase58(to), kept!.get()], ["TESTUSD", toBase58(address(2)), undefined]);
    world.signed.push(amount);
    const tx = new TransactionBuilder(new Account(key.publicKey(), "1"), { fee: "100", networkPassphrase: NETWORKS.local.passphrase, timebounds: { minTime: 0, maxTime: 1300 } })
      .addOperation(Operation.bumpSequence({ bumpTo: "0" })).build();
    tx.sign(key);
    kept!.set(tx.toXdr());
    if (!world.hears) throw new NoAnswer("no answer");
    world.held -= amount;
    return "new";
  };
  /** As after a reload. */
  const open = () => {
    const player = new Player(flyby, address(1));
    player.outside = async () => world.held;
    return player;
  };
  return { world, open, wallet: signer("GWALLET") };
}

test("dollars brought back are sent once, also if the page never heard the end of it", async (t) => {
  const { world, open, wallet } = bringing(t, 7n * DOLLAR);
  world.hears = false;
  await assert.rejects(open().bringBack(wallet, 7n * DOLLAR), NoAnswer);
  // Nobody knows yet, and nothing new is signed.
  await assert.rejects(open().bringBack(wallet, 7n * DOLLAR), NoAnswer);
  assert.equal(open().isComing, true);
  Object.assign(world, { hears: true, held: 0n, found: { status: "SUCCESS", latestLedgerCloseTime: 1010 } });
  // The balance need not be read for that, nor be able to.
  const last = open();
  last.outside = async () => { throw new Error("offline"); };
  const { hash, ...rest } = await last.bringBack(wallet, 7n * DOLLAR);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(rest, { sum: 7n * DOLLAR, isEarlier: true });
  assert.deepEqual(world.signed, [7n * DOLLAR]);
  assert.equal(open().isComing, false);
});

test("what became of one that nobody heard the end of can be asked without signing", async (t) => {
  const { world, open, wallet } = bringing(t, 7n * DOLLAR);
  assert.equal(await open().hear(), undefined);
  world.hears = false;
  await assert.rejects(open().bringBack(wallet, 7n * DOLLAR), NoAnswer);
  await assert.rejects(open().hear(), NoAnswer);
  assert.equal(open().isComing, true);
  Object.assign(world, { hears: true, held: 0n, found: { status: "SUCCESS", latestLedgerCloseTime: 1010 } });
  assert.equal((await open().hear())!.sum, 7n * DOLLAR);
  assert.deepEqual([await open().hear(), open().isComing, world.signed], [undefined, false, [7n * DOLLAR]]);
});

test("one that landed long ago is told first, and another sum takes another press", async (t) => {
  const { world, open, wallet } = bringing(t, 50n * DOLLAR);
  world.hears = false;
  await assert.rejects(open().bringBack(wallet, 50n * DOLLAR), NoAnswer);
  // It landed, and they cashed out again since: another sum, and then the same.
  Object.assign(world, { hears: true, held: 30n * DOLLAR, found: { status: "SUCCESS", latestLedgerCloseTime: 9000 } });
  const told = await open().bringBack(wallet, 30n * DOLLAR);
  assert.deepEqual([told.sum, told.isEarlier, world.held, open().isComing], [50n * DOLLAR, true, 30n * DOLLAR, false]);
  assert.deepEqual(await open().bringBack(wallet, 30n * DOLLAR), { hash: "new", sum: 30n * DOLLAR, isEarlier: false });
  assert.deepEqual([world.held, world.signed], [0n, [50n * DOLLAR, 30n * DOLLAR]]);
});

test("one that can't land any more is forgotten, and the sum asked for now is signed", async (t) => {
  const { world, open, wallet } = bringing(t, 50n * DOLLAR);
  world.hears = false;
  await assert.rejects(open().bringBack(wallet, 20n * DOLLAR), NoAnswer);
  Object.assign(world, { hears: true, found: { status: "NOT_FOUND", latestLedgerCloseTime: 1331 } });
  assert.equal((await open().bringBack(wallet, 50n * DOLLAR)).hash, "new");
  assert.deepEqual(world.signed, [20n * DOLLAR, 50n * DOLLAR]);
  assert.equal(open().isComing, false);
});

test("what another tab brought back already is not signed for again", async (t) => {
  const { world, open, wallet } = bringing(t, 0n);
  await assert.rejects(open().bringBack(wallet, 7n * DOLLAR), /fewer dollars by now, so nothing was sent/);
  assert.deepEqual(world.signed, []);
  assert.equal(open().isComing, false);
});

test("an account without the dollar's line has none, and any other trouble is told", async (t) => {
  const { flyby } = fresh();
  Object.assign(flyby.status, { network: NETWORKS.local });
  const player = new Player(flyby, address(1));
  const says = t.mock.method(contract.AssembledTransaction, "build", async () => { throw new Error("HostError: Error(Contract, #13)"); });
  assert.equal(await player.outside(), 0n);
  says.mock.mockImplementation(async () => { throw new Error("HostError: Error(Contract, #1)"); });
  await assert.rejects(player.outside(), /#1\)/);
});
