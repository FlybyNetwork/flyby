import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ThruputError, toBase58 } from "@thruputchain/client";
import { engineAddress } from "@flyby/sdk";
import { flyby_engine, thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import { Posting } from "../src/posting.ts";
import { Books, type Change, countTo, idOf, openBooks, pick } from "../src/results.ts";
import { Refused } from "../src/stellar.ts";
import type { EngineEvent } from "../src/tail.ts";
import { bothClocks } from "./clocks.ts";
import { asOpen, PretendResults } from "./pretend-results.ts";
import { countAlong } from "../src/member.ts";

// Made by hand: how the engine writes them down is for the tests on a real one.
const kinds = { ...thruput_erc20_if.v0_1.events, ...flyby_engine.v0_1 } as unknown as Record<string, { decode?: (e: any) => unknown }>;
for (const [name, kind] of Object.entries(kinds)) if (kind.decode) kind.decode = (e) => (e.name === name ? e : null);
const event = (address: Uint8Array, name: string, topics: object, fields: object) => ({ event: { address, name, topics, fields } }) as unknown as EngineEvent;

const address = (n: number) => engineAddress(toBase58(Buffer.alloc(32, n) as never));
const [TOKEN, OTHER] = [address(200), address(201)];
const TOKENS = [{ stellar: "USD", engine: TOKEN }];
const [ANN, BEN, HOUSE] = [address(1), address(2), address(3)];
const UNIT = 10_000_000n;
const usd = (units: number) => BigInt(Math.round(units * 1e7));

const mint = (to: Uint8Array, amount: bigint) => event(TOKEN, "MintEvent", { to }, { amount });
const send = (from: Uint8Array, to: Uint8Array, amount: bigint) => event(TOKEN, "TransferEvent", { from, to }, { amount });
const exit = (player: Uint8Array, amount: bigint) => event(TOKEN, "ExitEvent", { player }, { to: address(9), amount, total: amount });
const hold = (holder: Uint8Array, player: Uint8Array, id: bigint, amount: bigint) => event(TOKEN, "HoldEvent", { holder, player }, { id, amount });
const times = (holder: Uint8Array, id: bigint, times: number) => event(TOKEN, "HoldTimesEvent", { holder }, { id, times });

function open(t: TestContext, name = "results.db") {
  const dir = mkdtempSync(join(tmpdir(), "flyby-results-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const books = new Books(join(dir, name), TOKENS);
  t.after(() => books.close());
  let height = 0n;
  /** What came from Stellar, as the hub counts it. */
  const deposited = new Map<string, bigint>();
  const add = (...events: EngineEvent[]) => {
    for (const { event: e } of events as unknown as { event: { name: string; topics: { to: never }; fields: { amount: bigint } } }[]) {
      const id = e.name === "MintEvent" && idOf({ token: "USD", player: toBase58(e.topics.to) });
      if (id) deposited.set(id, (deposited.get(id) ?? 0n) + e.fields.amount);
    }
    books.add(events, ++height);
  };
  const result = (player: Uint8Array) => books.results().find((c) => c.player === toBase58(player as never))?.result ?? 0n;
  return { books, add, result, deposited };
}

/** With what this session's own events say came from Stellar. */
const poster = (books: Books, hub: PretendResults, block = () => books.height, everyMs = 0) => new Posting(asOpen(books, block), hub, block, async () => new Uint8Array(32), everyMs);

test("a damaged count is put aside, as a session that let blocks go can't make it again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-results-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "results.db");
  for (const damaged of ["first ", "second "]) {
    writeFileSync(file, damaged.repeat(1000));
    const books = openBooks("http://127.0.0.1:1", file, []);
    assert.equal(await books.number(), 0n);
    await books.stop();
    assert.equal(readFileSync(`${file}.damaged`, "utf8"), "first ".repeat(1000));
  }
});

test("a count that lacks blocks that are gone says what to do", async (t) => {
  const { books } = open(t);
  const gone = new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable" } } } as never);
  let oldest = 5000n;
  const getEvents = async ({ start }: { start: { order: string } }) => {
    if (start.order === "ascending") throw gone;
    return { events: [], oldestIndexedBlockHeight: oldest };
  };
  await assert.rejects(countTo(books, { getEvents } as never, TOKENS, 6000n, 50), /put that file back from the newest backup/);
  // The engine says the same of a place that it has not come to yet.
  oldest = 1n;
  await assert.rejects(countTo(books, { getEvents } as never, TOKENS, 6000n, 50), gone);
  assert.equal(books.height, 0n);
});

test("what came from Stellar and went back there is no result", (t) => {
  const { add, result } = open(t);
  add(mint(ANN, 100n), mint(BEN, 50n), send(ANN, BEN, 30n), exit(BEN, 80n));
  add(event(OTHER, "TransferEvent", { from: BEN, to: ANN }, { amount: 5n }));
  assert.deepEqual([result(ANN), result(BEN)], [-30n, 30n]);
});

test("what a contract holds counts for whom it names", (t) => {
  const { add, result } = open(t);
  add(mint(ANN, usd(100)), mint(BEN, usd(100)), send(ANN, HOUSE, usd(40)), send(BEN, HOUSE, usd(10)));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(-40), usd(-10), usd(50)]);
  add(hold(HOUSE, ANN, 1n, usd(40)), hold(HOUSE, BEN, 1n, usd(10)));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(0), usd(0), usd(0)]);
  // A newer word replaces the one before, and zero ends it.
  add(hold(HOUSE, ANN, 1n, usd(25)), hold(HOUSE, BEN, 1n, usd(0)));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(-15), usd(-10), usd(25)]);
});

test("a contract is believed only up to what it has", (t) => {
  const { add, result } = open(t);
  add(mint(ANN, usd(100)), send(ANN, HOUSE, usd(30)), hold(HOUSE, ANN, 1n, usd(40)), hold(HOUSE, BEN, 1n, usd(20)));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(-10), usd(10), usd(0)]);
  add(exit(HOUSE, usd(30)));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(-30), usd(0), usd(30)]);
});

test("what a contract pays out is its recipient's, and a word for them left standing takes nothing from outside the contract", (t) => {
  const { add, result, books } = open(t);
  const sum = () => books.results().reduce((all, c) => all + c.result, 0n);
  add(mint(ANN, usd(100)), send(ANN, HOUSE, usd(40)), hold(HOUSE, address(9), 1n, usd(30)), hold(HOUSE, BEN, 1n, usd(10)));
  assert.deepEqual([result(address(9)), result(BEN), result(HOUSE)], [usd(30), usd(10), usd(0)]);
  // As `pay_out` says it.
  add(send(HOUSE, address(9), usd(30)), exit(address(9), usd(30)));
  // The ten that are left go by what it says, forty: only its own users lose by the word that it forgot to take back.
  assert.deepEqual([result(ANN), result(address(9)), result(BEN), result(HOUSE), sum()], [usd(-40), usd(37.5), usd(2.5), 0n, 0n]);
  add(hold(HOUSE, address(9), 1n, 0n));
  assert.deepEqual([result(ANN), result(address(9)), result(BEN), result(HOUSE), sum()], [usd(-40), usd(30), usd(10), 0n, 0n]);
});

test("nothing that contracts say takes from what a Stellar address was paid", (t) => {
  const { add, result } = open(t);
  let seed = 11;
  const draw = (sides: number) => (seed = (seed * 48271) % 2147483647) % sides;
  const [seller, payers] = [address(9), [ANN, BEN, HOUSE]];
  add(...payers.map((one) => mint(one, usd(1000))));
  let [paid, more] = [0n, 0];
  for (let i = 0; i < 1500; i++) {
    const [one, id, amount] = [payers[draw(3)]!, BigInt(draw(3)), BigInt(draw(30)) * UNIT / 10n];
    const what = draw(6);
    if (what === 0 && amount) add(send(one, seller, amount), exit(seller, amount)), (paid += amount);
    else if (what === 1) add(times(one, id, draw(4)));
    else if (what === 2) add(send(one, payers[draw(3)]!, amount));
    else add(hold(one, draw(2) ? seller : payers[draw(3)]!, id, amount));
    assert(result(seller) >= paid);
    more += Number(result(seller) > paid);
  }
  assert(more > 100 && more < 1500, `${more}`);
});

test("a word for all under an id counts for what was said before it", (t) => {
  const { add, result } = open(t);
  const all = () => [result(ANN), result(BEN), result(HOUSE)];
  add(mint(HOUSE, usd(1000)), hold(HOUSE, ANN, 1n, usd(10)), hold(HOUSE, BEN, 2n, usd(5)), times(HOUSE, 1n, 3), times(HOUSE, 2n, 0));
  assert.deepEqual(all(), [usd(30), usd(0), usd(-30)]);
  // Another holder's word is about its own.
  add(times(ANN, 1n, 9), hold(HOUSE, BEN, 1n, usd(7)));
  assert.deepEqual(all(), [usd(30), usd(7), usd(-37)]);
  add(times(HOUSE, 1n, 2));
  assert.deepEqual(all(), [usd(20), usd(14), usd(-34)]);
  add(times(HOUSE, 1n, 0), times(HOUSE, 1n, 36));
  assert.deepEqual(all(), [usd(0), usd(0), usd(0)]);
  add(hold(HOUSE, ANN, 1n, usd(4)));
  assert.deepEqual(all(), [usd(4), usd(0), usd(-4)]);
});

test("many small rows push nobody out", (t) => {
  const { add, result } = open(t);
  // Somebody has ten thousand of the smallest there, and the contract holds more than all of them.
  const small = Array.from({ length: 10_001 }, (_, i) => hold(HOUSE, BEN, BigInt(i), 1n));
  add(mint(HOUSE, usd(50)), ...small, hold(HOUSE, ANN, 1n, usd(40)));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(40), 10_001n, -usd(40) - 10_001n]);
  // As many count as it has thousandths, and the largest first.
  const all = Array.from({ length: 3000 }, (_, i) => hold(HOUSE, address(5), 100_000n + BigInt(i), i < 1000 ? 20_000n : 1n));
  add(send(HOUSE, address(6), usd(49)), ...all);
  assert.deepEqual([result(address(6)), result(HOUSE) + result(ANN) + result(address(5)) + result(BEN)], [usd(49), -usd(49)]);
  assert.equal(result(BEN), 0n);
  assert(result(ANN) > 0n);
});

test("of a contract's rows the largest hundred thousand count", (t) => {
  const { add, result } = open(t);
  const rows = Array.from({ length: 100_002 }, (_, i) => hold(HOUSE, i % 2 ? ANN : BEN, BigInt(i), i < 2 ? usd(0.002) : usd(0.003)));
  add(mint(HOUSE, usd(1000)), ...rows);
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(150), usd(150), usd(-300)]);
  // One that goes makes room for the next.
  add(hold(HOUSE, ANN, 99_999n, 0n));
  assert.equal(result(ANN) + result(BEN), usd(300) - usd(0.003) + usd(0.002));
  assert.equal(result(HOUSE), -result(ANN) - result(BEN));
});

test("what counts for each is the same as if all were worked out anew", (t) => {
  const { books, add } = open(t);
  const all: EngineEvent[] = [];
  let seed = 7;
  const draw = (sides: number) => (seed = (seed * 48271) % 2147483647) % sides;
  const who = [ANN, BEN, HOUSE, address(4)];
  const [say, has] = [(...events: EngineEvent[]) => (all.push(...events), add(...events)), new Map<Uint8Array, bigint>()];
  for (const one of who) say(mint(one, usd(20))), has.set(one, usd(20));
  for (let i = 0; i < 400; i++) {
    const [one, other, id, amount] = [who[draw(4)]!, who[draw(4)]!, BigInt(draw(3)), BigInt(draw(30)) * UNIT / 2n];
    if (draw(3) === 0 && has.get(one)! >= amount && one !== other) {
      has.set(one, has.get(one)! - amount).set(other, has.get(other)! + amount);
      say(send(one, other, amount));
    } else if (draw(4) === 0) say(times(one, id, draw(4)));
    else say(hold(one, other, id, amount));
    if (i % 7) continue;
    const anew = open(t);
    anew.add(...all);
    const plain = (of: Books) => of.results().filter((c) => c.result).map((c) => [c.player, c.result]);
    assert.deepEqual(plain(books), plain(anew.books));
    assert.equal(books.results().reduce((sum, c) => sum + c.result, 0n), 0n);
  }
});

test("an offer that is filled between two results counts once", async (t) => {
  const { books, add, result } = open(t);
  const hub = new PretendResults();
  const posting = poster(books, hub);
  const { signal } = new AbortController();
  const said = (...of: Uint8Array[]) => of.map((player) => hub.said.get(idOf({ token: "USD", player: toBase58(player as never) })) ?? 0n);
  add(mint(ANN, usd(100)), mint(BEN, usd(100)), send(ANN, HOUSE, usd(60)), hold(HOUSE, ANN, 0n, usd(60)));
  while (await posting.step(signal));
  assert.deepEqual(said(ANN, BEN, HOUSE), [0n, 0n, 0n]);
  // Ben gets it. What Ann has left there is taken off the contract's own in the same results.
  add(send(BEN, HOUSE, usd(5)), hold(HOUSE, ANN, 0n, usd(20)), hold(HOUSE, BEN, 0n, usd(45)));
  while (await posting.step(signal));
  assert.deepEqual(said(ANN, BEN, HOUSE), [usd(-40), usd(40), 0n]);
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [usd(-40), usd(40), 0n]);
  // And Ann takes the rest out of the contract.
  add(send(HOUSE, ANN, usd(20)), hold(HOUSE, ANN, 0n, 0n));
  while (await posting.step(signal));
  assert.deepEqual(said(ANN, BEN, HOUSE), [usd(-40), usd(40), 0n]);
});

test("moving nothing leaves nothing behind", (t) => {
  const { books, add } = open(t);
  books.told(1n, []);
  add(mint(ANN, 5n), send(BEN, HOUSE, 0n), hold(HOUSE, BEN, 1n, 0n), mint(address(4), 0n), send(ANN, BEN, 5n), send(BEN, ANN, 5n));
  assert.deepEqual(books.results().map((c) => c.player), [toBase58(ANN)]);
});

test("events are read on every page, once each, and only up to the block that is asked for", async (t) => {
  const { books } = open(t);
  // Each block has three, so that pages end inside of one.
  const all = Array.from({ length: 900 }, (_, i) => ({ ...send(ANN, BEN, 1n), blockHeight: BigInt(1 + Math.floor(i / 3)) }));
  const client = {
    getEvents: async ({ limit, cursor, start }: { limit: number; cursor?: string; start?: { anchor: { blockHeight: bigint } } }) => {
      const from = cursor ? Number(cursor) : all.findIndex((e) => e.blockHeight >= start!.anchor.blockHeight);
      const events = from < 0 ? [] : all.slice(from, from + limit);
      return { events, latestIndexedBlockHeight: 300n, nextCursor: from >= 0 && from + limit < all.length ? String(from + limit) : null };
    },
  };
  const count = (height: bigint) => countTo(books, client as never, TOKENS, height, 1000);
  const won = () => books.results().find((c) => c.player === toBase58(BEN))?.result;
  assert.equal(await count(100n), 100n);
  assert.equal(won(), 300n);
  assert.equal(await count(50n), 100n);
  assert.equal(await count(300n), 300n);
  assert.equal(won(), 900n);
  // One that isn't made yet is not waited for beyond the time.
  assert.equal(await countTo(books, client as never, TOKENS, 301n, 50), 300n);
});

test("a member that joins late has counted almost all before it is asked, however many goes that takes", async (t) => {
  const { books } = open(t);
  const [EACH, BLOCKS] = [20, 3000];
  const all = Array.from({ length: EACH * BLOCKS }, (_, i) => ({ ...send(ANN, BEN, 1n), blockHeight: BigInt(1 + Math.floor(i / EACH)) }));
  const client = {
    getEvents: async ({ limit, cursor, start }: { limit: number; cursor?: string; start?: { anchor: { blockHeight: bigint } } }) => {
      const from = cursor ? Number(cursor) : Number(start!.anchor.blockHeight - 1n) * EACH;
      return { events: all.slice(from, from + limit), latestIndexedBlockHeight: BigInt(BLOCKS), nextCursor: from + limit < all.length ? String(from + limit) : null };
    },
  };
  let goes = 0;
  const count = (height: bigint) => (goes++, countTo(books, client as never, TOKENS, height, 50));
  const newest = BigInt(BLOCKS);
  assert(await count(newest) < newest, "one go is not enough");
  const stop = new AbortController();
  let isReady = false;
  const done = countAlong({ count, upTo: () => BLOCKS - 100, tell: (text) => (isReady = !text), signal: stop.signal });
  while (!isReady) await sleep(10);
  assert(goes > 2, `${goes}`);
  // It stays behind, so that results of a block since then can still be compared.
  assert.equal(books.height, newest - 100n);
  assert.equal(await count(newest - 50n), newest - 50n);
  assert.equal(books.results().find((c) => c.player === toBase58(BEN as never))?.result, BigInt(EACH * (BLOCKS - 50)));
  stop.abort();
  await assert.rejects(done, /aborted/);
});

const change = (player: string, result: bigint, said?: bigint, isNew?: boolean): Change => ({ token: "USD", player, result, said, isNew });
const names = (picked: Change[]) => picked.map((c) => c.player);
const choose = (all: Change[], waiting?: Set<string>, mostNew?: number, most?: number) =>
  pick(all, new Map([["USD", -all.reduce((sum, { said = 0n }) => sum + said, 0n)]]), waiting, mostNew, most);

test("losses make room for wins, and those who wait go first", () => {
  const all = [change("big", usd(6)), change("small", usd(3)), change("lost", usd(-5)), change("lost more", usd(-7))];
  assert.deepEqual(names(choose(all)).sort(), ["big", "lost", "lost more", "small"]);
  // Only one loss fits, so only one win does.
  assert.deepEqual(names(choose(all, undefined, 9, 2)), ["lost more", "big"]);
  assert.deepEqual(names(choose(all, new Set(["USD small"]), 9, 2)), ["lost more", "small"]);
  // A large one that waits for room is not passed by smaller ones.
  const next = [change("large", usd(9)), change("small", usd(3)), change("a", usd(-6)), change("b", usd(-6))];
  assert.deepEqual(names(choose(next, undefined, 9, 2)), ["a", "b"]);
});

test("tiny amounts wait, unless somebody waits for them", () => {
  assert.deepEqual(choose([change("a", 9n, 0n), change("b", -9n, 0n)]), []);
  assert.deepEqual(names(choose([change("a", 9n, 0n), change("b", -9n, 0n)], new Set(["USD a"]))), ["b", "a"]);
  assert.deepEqual(names(choose([change("new", UNIT / 2n, undefined, true), change("old", UNIT / 20n), change("b", -UNIT)])), ["b", "old"]);
  // One win made of many tiny losses.
  const losses = Array.from({ length: 80 }, (_, i) => change(`l${i}`, -9_000n, 0n));
  assert.equal(choose([change("house", 720_000n, 0n), ...losses]).length, 81);
});

test("new accounts that nobody waits for have a limit of their own", () => {
  const all = [change("lost", usd(-90)), ...Array.from({ length: 9 }, (_, i) => change(`n${i}`, usd(1), undefined, true)), change("old", usd(1))];
  assert.equal(choose(all, undefined, 3).length, 5);
  assert.equal(choose(all, new Set(["USD n8"]), 0).filter((c) => c.isNew).length, 1);
});

const id = (player: Uint8Array) => idOf({ token: "USD", player: toBase58(player as never) });
const crowd = (n: number, first = 0) => Array.from({ length: n }, (_, i) => engineAddress(toBase58(Buffer.concat([Buffer.alloc(30, 5), Buffer.from([(i + first) >> 8, (i + first) & 255])]) as never)));

/** A hub that knows what came from Stellar, and what posts to it. */
function start(t: TestContext, everyMs = 0) {
  const it = open(t);
  const hub = new PretendResults();
  hub.deposited = it.deposited;
  const { signal } = new AbortController();
  const posting = poster(it.books, hub, undefined, everyMs);
  const round = async (by = posting) => {
    let posts = 0;
    while (await by.step(signal)) posts++;
    return posts;
  };
  const isRight = () => {
    for (const c of it.books.results()) assert.equal(hub.said.get(idOf(c)) ?? 0n, c.result);
  };
  return { ...it, hub, posting, signal, round, isRight, include: (player: Uint8Array) => posting.include({ token: "USD", player }, [], signal) };
}

test("a round posts all that changed, and nothing if nothing did", async (t) => {
  const { add, hub, posting, signal, round, isRight } = start(t);
  const players = crowd(250);
  assert.equal(await round(), 0);
  add(mint(HOUSE, usd(1000)), ...players.flatMap((p, i) => [mint(p, usd(9)), i % 2 ? send(p, HOUSE, usd(2)) : send(HOUSE, p, usd(1))]));
  assert.equal(await round(), 3);
  isRight();
  assert(hub.posts.every((p) => p.block === 1n && p.tokens.reduce((sum, { players }) => sum + players.length, 0) <= 100));
  assert.equal(await round(), 0);
  hub.closed = true;
  assert.equal(await round(), 0);
  await posting.answer(signal);
  assert.equal(posting.health().closed, true);
});

for (const [payers, each] of [[99, 9_000n], [100, 9_000n], [100, 10_000n], [101, 9_000n], [120, 9_000n], [250, 9_000n]] as const) {
  test(`one who won ${each} from each of ${payers} has it on Stellar after every round`, async (t) => {
    const { add, hub, result, round, isRight } = start(t);
    neverAboveZero(hub);
    const all = crowd(payers);
    add(mint(HOUSE, UNIT), ...all.map((p) => mint(p, UNIT)));
    await round();
    for (let i = 0; i < 12; i++) {
      add(...all.map((p) => send(p, HOUSE, each)));
      assert.equal(await round(), Math.ceil((payers + 1) / 100));
      assert.equal(hub.said.get(id(HOUSE)), result(HOUSE), `round ${i}`);
    }
    isRight();
  });
}

/** Checks after every post that it had no more than 100 accounts, and that the hub owes no more than was put in. */
function neverAboveZero(hub: PretendResults) {
  const { post } = hub;
  hub.post = async (results) => {
    assert(results.tokens.reduce((sum, { players }) => sum + players.length, 0) <= 100);
    const answer = await post(results);
    assert([...hub.said.values()].reduce((a, b) => a + b, 0n) <= 0n);
    return answer;
  };
}

test("tiny losses that no win needs are not posted along", async (t) => {
  const { add, hub, round } = start(t);
  const all = crowd(300);
  add(mint(HOUSE, UNIT), mint(ANN, UNIT), ...all.map((p) => mint(p, UNIT)));
  add(...all.slice(0, 150).map((p) => send(p, all[299]!, 50n)), send(ANN, HOUSE, 20_000n));
  assert.equal(await round(), 1);
  assert.deepEqual([...hub.said.keys()].sort(), [id(ANN), id(HOUSE)].sort());
});

test("many wins that need tiny losses all go in the round in which they are due", async (t) => {
  const { add, hub, round, isRight } = start(t);
  neverAboveZero(hub);
  const [winners, losers] = [crowd(51), crowd(561, 51)];
  add(...[...winners, ...losers].map((p) => mint(p, UNIT)));
  add(...losers.map((p, i) => send(p, winners[i % 51]!, 1_000n)));
  assert.equal(await round(), 7);
  isRight();
});

test("a new account's win of many tiny losses waits for its limit, and is then there after one round", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  const { add, hub, round, isRight } = start(t, 300_000);
  neverAboveZero(hub);
  const payers = crowd(1200, 1000);
  add(mint(HOUSE, usd(5000)), ...payers.map((p) => mint(p, UNIT)), ...crowd(300).map((p) => send(HOUSE, p, usd(2))));
  await round();
  add(...payers.map((p) => send(p, BEN, 9_000n)));
  assert.equal(await round(), 0);
  t.mock.timers.tick(300_000);
  assert.equal(await round(), 13);
  assert.equal(hub.said.get(id(BEN)), 10_800_000n);
  isRight();
});

test("a win of many tiny losses comes with the next round that the costs allow", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  const { add, hub, posting, round, isRight } = start(t, 300_000);
  const payers = crowd(250);
  add(mint(HOUSE, UNIT), ...payers.map((p) => mint(p, UNIT)));
  const pay = () => add(...payers.map((p) => send(p, HOUSE, 9_000n)));
  pay();
  // Three of these are 15 XLM, of 500 a day.
  hub.fee = 50_000_000n;
  assert.equal(await round(), 3);
  isRight();
  assert.equal(posting.health().putOff, 2592);
  pay();
  t.mock.timers.tick(2_591_000);
  assert.equal(await round(), 0);
  t.mock.timers.tick(1000);
  assert.equal(await round(), 3);
  isRight();
});

test("a cash-out of a win that many tiny losses cover gets them all, also in the middle of a round", async (t) => {
  const { add, hub, posting, signal, round, isRight, include } = start(t);
  neverAboveZero(hub);
  const payers = crowd(250);
  add(mint(HOUSE, UNIT), ...payers.map((p) => mint(p, UNIT)), ...payers.map((p) => send(p, HOUSE, 9_000n)));
  assert.equal(await posting.step(signal), true);
  assert.equal(hub.said.has(id(HOUSE)), false);
  await include(HOUSE);
  isRight();
  assert.equal(await round(), 0);
  assert.equal(hub.posts.length, 3);
});

/** Everybody in `payers` loses to the house once a round. After a transaction there can be more `play`, and then a cash-out of somebody else. */
function busy(t: TestContext, payers: Uint8Array[], each: bigint, play: (posts: number) => EngineEvent[]) {
  const it = start(t);
  neverAboveZero(it.hub);
  const { add, result, hub, posting, signal, include } = it;
  add(mint(HOUSE, UNIT), ...[ANN, ...payers, ...crowd(150, 1000)].map((p) => mint(p, usd(1000))));
  return async () => {
    add(...payers.map((p) => send(p, HOUSE, each)));
    const due = result(HOUSE);
    let posts = 0;
    while (await posting.step(signal)) {
      const events = play(++posts);
      if (!events.length) continue;
      add(...events, send(ANN, BEN, usd(1)));
      await include(BEN);
    }
    assert((hub.said.get(id(HOUSE)) ?? 0n) >= due, `the house won ${due}, and the hub has ${hub.said.get(id(HOUSE))}`);
    return posts;
  };
}

for (const each of [9_000n, 90_000n]) {
  test(`a win of ${each} from each of 600 is there after every round, although all lose again before a cash-out in the middle`, async (t) => {
    const payers = crowd(600);
    const round = busy(t, payers, each, (posts) => (posts === 3 ? payers.map((p) => send(p, HOUSE, each)) : []));
    for (let i = 0; i < 8; i++) await round();
  });
  test(`a win of ${each} from each of 250 is there after every round, although 150 of them go on losing`, async (t) => {
    const payers = crowd(250);
    const round = busy(t, payers, each, () => payers.slice(0, 150).map((p) => send(p, HOUSE, each)));
    for (let i = 0; i < 8; i++) await round();
  });
  test(`a win of ${each} from each of 250 is there after every round, although 150 others play between the transactions`, async (t) => {
    const others = crowd(150, 1000);
    const round = busy(t, crowd(250), each, () => others.map((p) => send(p, HOUSE, each + 500n)));
    for (let i = 0; i < 5; i++) await round();
  });
}

test("small wins are there after every round, although others win and lose more between the transactions", async (t) => {
  const others = crowd(150, 1000);
  const round = busy(t, crowd(250), 9_000n, (n) => others.map((p, i) => send(p, others[i ^ 1]!, usd(i % 2 ? 1 : (n % 3) + 2))));
  for (let i = 0; i < 5; i++) await round();
});

test("new accounts that are let in during a round don't keep out a win that was due when it began", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  const { add, hub, posting, signal, round } = start(t, 300_000);
  neverAboveZero(hub);
  const [news, known] = [crowd(900), crowd(200, 1000)];
  add(mint(HOUSE, usd(5000)), ...known.map((p) => mint(p, UNIT)));
  add(...news.map((p) => send(HOUSE, p, usd(2))), ...known.map((p) => send(HOUSE, p, 20_000n)));
  for (let i = 0; i < 3; i++) await posting.step(signal);
  const { post } = hub;
  hub.post = async () => Promise.reject(new Error("Stellar is busy"));
  t.mock.timers.tick(269_000);
  await assert.rejects(posting.step(signal), /busy/);
  hub.post = post;
  t.mock.timers.tick(30_000);
  assert.equal(await posting.step(signal), true);
  t.mock.timers.tick(1000);
  await round();
  assert(known.every((p) => hub.said.get(id(p)) === 20_000n));
});

for (const [more, isThere] of [[40, true], [150, false]] as const) {
  test(`a round ends although ${more} new tiny losses come with each transaction`, async (t) => {
    const { add, hub, result, round, isRight } = start(t);
    neverAboveZero(hub);
    const payers = crowd(5000);
    add(mint(HOUSE, UNIT), ...payers.map((p) => mint(p, UNIT)));
    let next = 0;
    const pay = (n: number) => add(...payers.slice(next, (next += n)).map((p) => send(p, HOUSE, 9_000n)));
    const { post } = hub;
    let comes: number = more;
    hub.post = async (results) => {
      const answer = await post(results);
      pay(comes);
      return answer;
    };
    pay(250);
    const due = result(HOUSE);
    // Three for those who were due, and at most four more for the win.
    const posts = await round();
    assert(isThere ? posts < 7 : posts === 7, `${posts}`);
    assert.equal((hub.said.get(id(HOUSE)) ?? 0n) >= due, isThere);
    comes = 0;
    await round();
    isRight();
  });
}

test("a round ends although the session goes on, and each post says what was won by the block that it names", async (t) => {
  const { books, add, hub, posting, signal, round, isRight } = start(t);
  const at = new Map<bigint, Map<string, bigint>>();
  const go = (...events: EngineEvent[]) => {
    add(...events);
    at.set(books.height, new Map(books.results().map((c) => [idOf(c), c.result])));
  };
  const players = crowd(700);
  go(mint(HOUSE, usd(100_000)), mint(ANN, usd(100)), ...players.slice(0, 350).map((p) => send(HOUSE, p, usd(5))));
  let next = 350;
  const { post, standing } = hub;
  // With every answer of Stellar there is one more player, and somebody trades.
  const more = () => void (next < 700 && go(send(HOUSE, players[next++]!, usd(5)), send(ANN, BEN, usd(1)), send(BEN, ANN, usd(1)), send(ANN, HOUSE, 10_000n)));
  hub.standing = async () => (more(), standing());
  hub.post = async (results) => {
    for (const { token, players } of results.tokens) for (const { player, result } of players) {
      assert.equal(result, at.get(results.block)!.get(idOf({ token, player: toBase58(player as never) })));
    }
    more();
    return post(results);
  };
  assert(await round() <= 4);
  while (next < 700) more();
  assert(await round() <= 5);
  await round();
  isRight();
});

test("a sign of life needs nothing but the hub", async (t) => {
  const { books, hub, signal } = start(t);
  const never = () => new Promise<never>(() => {});
  const stuck = Object.fromEntries(Object.keys(asOpen(books, () => 1n)).map((name) => [name, never]));
  const posting = new Posting(stuck as never, hub, () => 7n, never, 0);
  void posting.step(signal);
  await posting.answer(signal);
  assert.equal(hub.number, 0n);
  hub.close_from = 5;
  await posting.answer(signal);
  assert.deepEqual([hub.close_from, hub.number, hub.posts.at(-1)!.block, hub.posts.at(-1)!.tokens, hub.posts.at(-1)!.state], [null, 1n, 7n, [], undefined]);
  // Nor is it kept from its answer by results that the hub refuses.
  hub.isBroken = true;
  hub.close_from = 5;
  await posting.answer(signal);
  assert.equal(hub.close_from, null);
});

test("a clock that ran a day ahead and is set right holds up neither results nor a sign of life", async (t) => {
  const { books, add, hub, signal } = start(t);
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const set = bothClocks(t);
  const posting = poster(books, hub, undefined, 300_000);
  set(26 * 3_600_000);
  add(mint(ANN, usd(50)), send(ANN, BEN, usd(20)));
  await posting.answer(signal);
  while (await posting.step(signal));
  const { number } = hub;
  set(-26 * 3_600_000);
  hub.close_from = 5;
  add(send(ANN, BEN, usd(5)));
  t.mock.timers.tick(301_000);
  assert.equal(posting.health().seconds, 301);
  await posting.answer(signal);
  assert.equal(hub.close_from, null);
  while (await posting.step(signal));
  assert(hub.number > number + 1n);
});

test("a cash-out waits for what was won before it, and not for what is won meanwhile", async (t) => {
  const { add, hub, include } = start(t);
  add(mint(ANN, usd(10_000)), send(ANN, BEN, usd(5)));
  const { post } = hub;
  hub.post = async (results) => {
    add(send(ANN, BEN, usd(1)));
    return post(results);
  };
  await include(BEN);
  assert.deepEqual([hub.number, hub.said.get(id(BEN))], [1n, usd(5)]);
});

test("one that needs more losses than fit in a transaction gets them all", async (t) => {
  const { add, hub, include } = start(t);
  const losers = crowd(250);
  add(...losers.flatMap((p) => [mint(p, usd(2)), send(p, BEN, usd(2))]));
  await include(BEN);
  assert.deepEqual([hub.number, hub.said.get(id(BEN))], [3n, usd(500)]);
});

test("someone who was paid too much holds up only as much as that", async (t) => {
  const { add, hub, posting, signal, round, deposited } = start(t);
  const thief = address(4);
  add(mint(ANN, usd(50)), mint(thief, usd(1)), send(ANN, BEN, usd(20)), send(ANN, HOUSE, usd(9)));
  // With a stolen key: Ann lost 10 to somebody, who was paid 11 and had one.
  hub.number = 1n;
  hub.said.set(id(thief), usd(10)).set(id(ANN), usd(-10));
  hub.paid.set(id(thief), usd(11));
  while (await posting.step(signal).catch(() => true));
  const said = () => [ANN, BEN, HOUSE, thief].map((p) => hub.said.get(id(p)) ?? 0n);
  assert.deepEqual(said(), [usd(-29), 0n, usd(9), usd(10)]);
  // They bring as much again, and the others have theirs.
  add(mint(thief, usd(10)));
  assert.equal(deposited.get(id(thief)), usd(11));
  await round();
  assert.deepEqual(said(), [usd(-29), usd(20), usd(9), 0n]);
});

test("results that somebody else signed with the same key are put right, also when they came just once", async (t) => {
  const { books, add, hub, posting, signal, round, isRight, include } = start(t);
  const thief = address(4);
  add(mint(ANN, usd(50)), mint(thief, usd(1)), send(ANN, BEN, usd(20)));
  await round();
  const forge = () => {
    hub.said.set(id(thief), usd(30)).set(id(ANN), usd(-50));
    hub.number++;
  };
  forge();
  await round();
  isRight();
  // Between two restarts too, and together with an answer of our own.
  forge();
  await round(poster(books, hub));
  isRight();
  forge();
  hub.close_from = 5;
  await posting.answer(signal);
  await round();
  isRight();
  // In place of ours, which the hub then refuses.
  add(send(ANN, BEN, usd(1)));
  const { post } = hub;
  hub.post = async () => {
    hub.post = post;
    forge();
    throw new Refused("Error(Contract, #32)");
  };
  await assert.rejects(include(BEN));
  await include(BEN);
  await round();
  isRight();
  // Its own signs of life make it ask about nobody.
  const { asked } = hub;
  for (let i = 0; i < 2; i++) {
    hub.close_from = 5;
    await posting.answer(signal);
  }
  await round();
  assert.equal(hub.asked, asked);
});

test("what someone brings and loses after an answer got lost is posted in full", async (t) => {
  const { add, hub, posting, signal, round, isRight, include } = start(t);
  add(mint(ANN, usd(10)), mint(BEN, usd(10)), send(ANN, BEN, usd(1)));
  hub.fails = "unseen";
  await assert.rejects(posting.step(signal));
  await include(BEN);
  assert.equal(hub.number, 1n);
  add(mint(ANN, usd(100)), send(ANN, BEN, usd(80)));
  await include(BEN);
  assert.deepEqual([ANN, BEN].map((p) => hub.said.get(id(p))), [usd(-81), usd(81)]);
  await round();
  isRight();
});

test("a lost answer has only those looked up whom it was about, and a lost file all", async (t) => {
  const { books, add, hub, signal, round, isRight } = start(t);
  const events = [mint(HOUSE, usd(5000)), ...crowd(450).map((p) => send(HOUSE, p, usd(2)))];
  add(...events);
  // At most 300 of them are new in one.
  assert.deepEqual([await round(), await round()], [4, 1]);
  assert.equal(hub.asked, 0);
  add(send(HOUSE, ANN, usd(3)));
  hub.fails = "unseen";
  const again = poster(books, hub);
  await assert.rejects(again.step(signal));
  await round(poster(books, hub));
  assert.equal(hub.asked, 2);
  isRight();

  // Some have nothing any more by then, and the hub still counts something for them.
  const file = open(t);
  file.add(...events, send(HOUSE, ANN, usd(3)), ...crowd(300).map((p) => send(p, HOUSE, usd(2))));
  await round(poster(file.books, hub));
  assert.equal(hub.asked, 2 + 452);
  for (const c of file.books.results()) assert.equal(hub.said.get(idOf(c)) ?? 0n, c.result);
  assert.equal([...hub.said.values()].filter((result) => result).length, 152);
});

test("more accounts than one question may ask about are all looked up after the file is lost", async (t) => {
  const { hub, books, signal } = start(t);
  const all = crowd(451);
  const events = [mint(HOUSE, usd(1000)), ...all.map((one, i) => send(HOUSE, one, usd(1) + BigInt(i)))];
  const posted = open(t);
  posted.add(...events);
  hub.number = 7n;
  for (const c of posted.books.results()) hub.said.set(idOf(c), c.result);
  hub.said.delete(id(all[450]!));
  books.add(events, 1n);
  hub.asked = 0;
  const posting = poster(books, hub);
  while (await posting.step(signal));
  assert(hub.asked >= 452, `${hub.asked}`);
  assert.deepEqual(hub.posts.flatMap((p) => p.tokens.flatMap((x) => x.players.map((y) => toBase58(y.player as never)))), [toBase58(all[450]! as never)]);
});

test("results that are refused for their size go in smaller parts", async (t) => {
  const { add, hub, posting, signal, isRight } = start(t);
  add(mint(HOUSE, usd(5000)), ...crowd(120).map((p) => send(HOUSE, p, usd(2))));
  const { post } = hub;
  hub.post = async (results) => {
    if (results.tokens.reduce((sum, { players }) => sum + players.length, 0) > 30) throw new Refused("It would cost 50000000 stroops, over the limit");
    return post(results);
  };
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  for (let i = 0; i < 40; i++) {
    await posting.step(signal).catch(() => {});
    t.mock.timers.tick(30_000);
  }
  isRight();
});

test("results that cost much come less often, and new accounts are let in by time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  const { add, hub, posting, round } = start(t, 300_000);
  add(mint(HOUSE, usd(5000)), ...crowd(700).map((p) => send(HOUSE, p, usd(2))));
  // 5 XLM of 500 a day are a hundredth of it, 864 seconds.
  hub.fee = 12_500_000n;
  assert.equal(await round(), 4);
  assert.equal(hub.said.size, 301);
  assert.equal(posting.health().putOff, 864);
  t.mock.timers.tick(863_000);
  assert.equal(await round(), 0);
  t.mock.timers.tick(1000);
  hub.fee = 0n;
  await round();
  assert.equal(hub.said.size, 601);
  assert.equal(posting.health().putOff, undefined);
  t.mock.timers.tick(299_000);
  assert.equal(await round(), 0);
  t.mock.timers.tick(1000);
  await round();
  assert.equal(hub.said.size, 701);
});

test("results that were put off stay so, and are told as that, when a cash-out brings its own along", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  const { add, hub, posting, round, include } = start(t, 300_000);
  add(mint(ANN, usd(50)), send(ANN, BEN, usd(20)));
  // A tenth of a day's 500 XLM.
  hub.fee = 500_000_000n;
  await round();
  assert.equal(posting.health().putOff, 8640);
  t.mock.timers.tick(100_000);
  add(send(ANN, BEN, usd(5)));
  const { number } = hub;
  await include(BEN);
  assert.equal(hub.number, number + 1n);
  assert.deepEqual([posting.health().seconds, posting.health().putOff], [0, 8540]);
});

test("a server that is behind changes nothing of what is known", async (t) => {
  const { books, add, hub, signal, round } = start(t);
  add(mint(ANN, usd(50)), send(ANN, BEN, usd(20)));
  await round();
  add(send(ANN, BEN, usd(5)));
  await round();
  hub.number = 1n;
  await assert.rejects(poster(books, hub).step(signal), /behind/);
  assert.equal(books.number, 2n);
});

test("results of before a restart don't replace newer ones", async (t) => {
  const { books, add, hub, signal, round, isRight } = start(t);
  add(mint(ANN, usd(50)), send(ANN, BEN, usd(20)));
  // The session is at block 3, and the count not yet.
  const posting = new Posting(asOpen(books, () => books.height), hub, () => 3n, async () => new Uint8Array(32), 0);
  await assert.rejects(posting.step(signal), /up to block 1 of 3/);
  assert.equal(hub.number, 0n);
  add();
  add(send(BEN, ANN, usd(5)));
  const again = new Posting(asOpen(books, () => books.height), hub, () => 3n, async () => new Uint8Array(32), 0);
  assert.equal(await round(again), 1);
  isRight();
});

test("a cash-out whose results did not get through is asked for again", async (t) => {
  const { add, hub, include } = start(t);
  add(mint(ANN, usd(50)), send(ANN, BEN, usd(20)));
  hub.fails = "unsent";
  await assert.rejects(include(BEN));
  assert.equal(hub.number, 0n);
  hub.fails = "unseen";
  await assert.rejects(include(BEN));
  await include(BEN);
  assert.deepEqual([hub.number, hub.said.get(id(BEN))], [1n, usd(20)]);
});
