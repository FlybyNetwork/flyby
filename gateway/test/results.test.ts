import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { toBase58 } from "@thruputchain/client";
import { engineAddress } from "@flyby/sdk";
import { flyby_engine, thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import { Posting } from "../src/posting.ts";
import { Books, type Change, countTo, idOf, pick } from "../src/results.ts";
import type { EngineEvent } from "../src/tail.ts";
import { asOpen, PretendResults } from "./pretend-results.ts";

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
  const add = (...events: EngineEvent[]) => books.add(events, ++height);
  const result = (player: Uint8Array) => books.results().find((c) => c.player === toBase58(player as never))?.result ?? 0n;
  return { books, add, result };
}

test("what came from Stellar and went back there is no result", (t) => {
  const { add, result } = open(t);
  add(mint(ANN, 100n), mint(BEN, 50n), send(ANN, BEN, 30n), exit(BEN, 80n));
  add(event(OTHER, "TransferEvent", { from: BEN, to: ANN }, { amount: 5n }));
  assert.deepEqual([result(ANN), result(BEN)], [-30n, 30n]);
});

test("what a contract holds counts for whom it names", (t) => {
  const { add, result } = open(t);
  add(mint(ANN, 100n), mint(BEN, 100n), send(ANN, HOUSE, 40n), send(BEN, HOUSE, 10n));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [-40n, -10n, 50n]);
  add(hold(HOUSE, ANN, 1n, 40n), hold(HOUSE, BEN, 1n, 10n));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [0n, 0n, 0n]);
  // A newer word replaces the one before, and zero ends it.
  add(hold(HOUSE, ANN, 1n, 25n), hold(HOUSE, BEN, 1n, 0n));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [-15n, -10n, 25n]);
});

test("a contract is believed only up to what it has", (t) => {
  const { add, result } = open(t);
  add(mint(ANN, 100n), send(ANN, HOUSE, 30n), hold(HOUSE, ANN, 1n, 40n), hold(HOUSE, BEN, 1n, 20n));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [-10n, 10n, 0n]);
  add(exit(HOUSE, 30n));
  assert.deepEqual([result(ANN), result(BEN), result(HOUSE)], [-30n, 0n, 30n]);
});

test("a word for all under an id counts for what was said before it", (t) => {
  const { add, result } = open(t);
  const all = () => [result(ANN), result(BEN), result(HOUSE)];
  add(mint(HOUSE, 1000n), hold(HOUSE, ANN, 1n, 10n), hold(HOUSE, BEN, 2n, 5n), times(HOUSE, 1n, 3), times(HOUSE, 2n, 0));
  assert.deepEqual(all(), [30n, 0n, -30n]);
  // Another holder's word is about its own.
  add(times(ANN, 1n, 9), hold(HOUSE, BEN, 1n, 7n));
  assert.deepEqual(all(), [30n, 7n, -37n]);
  add(times(HOUSE, 1n, 2));
  assert.deepEqual(all(), [20n, 14n, -34n]);
  add(times(HOUSE, 1n, 0), times(HOUSE, 1n, 36));
  assert.deepEqual(all(), [0n, 0n, 0n]);
  add(hold(HOUSE, ANN, 1n, 4n));
  assert.deepEqual(all(), [4n, 0n, -4n]);
});

test("a contract with too many rows is not listened to until it has fewer", (t) => {
  const { add, result } = open(t);
  add(mint(HOUSE, 100_000n), ...Array.from({ length: 10_001 }, (_, i) => hold(HOUSE, ANN, BigInt(i), 1n)));
  assert.deepEqual([result(ANN), result(HOUSE)], [0n, 0n]);
  add(hold(HOUSE, ANN, 0n, 0n));
  assert.deepEqual([result(ANN), result(HOUSE)], [10_000n, -10_000n]);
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

const change = (player: string, result: bigint, said?: bigint, isNew?: boolean): Change => ({ token: "USD", player, result, said, isNew });
const names = (picked: Change[]) => picked.map((c) => c.player);

test("losses make room for wins, and those who wait go first", () => {
  const all = [change("big", usd(6)), change("small", usd(3)), change("lost", usd(-5)), change("lost more", usd(-7))];
  assert.deepEqual(names(pick(all)).sort(), ["big", "lost", "lost more", "small"]);
  // Only one loss fits, so only one win does.
  assert.deepEqual(names(pick(all, undefined, 9, 2)), ["lost more", "big"]);
  assert.deepEqual(names(pick(all, new Set(["USD small"]), 9, 2)), ["lost more", "small"]);
  // A large one that waits for room is not passed by smaller ones.
  const next = [change("large", usd(9)), change("small", usd(3)), change("a", usd(-6)), change("b", usd(-6))];
  assert.deepEqual(names(pick(next, undefined, 9, 2)), ["a", "b"]);
});

test("tiny amounts wait, unless somebody waits for them", () => {
  assert.deepEqual(pick([change("a", 9n, 0n), change("b", -9n, 0n)]), []);
  assert.deepEqual(names(pick([change("a", 9n, 0n), change("b", -9n, 0n)], new Set(["USD a"]))), ["b", "a"]);
  assert.deepEqual(names(pick([change("new", UNIT / 20n, undefined, true), change("old", UNIT / 20n), change("b", -UNIT)])), ["b", "old"]);
  // One win made of many tiny losses.
  const losses = Array.from({ length: 80 }, (_, i) => change(`l${i}`, -9_000n, 0n));
  assert.equal(pick([change("house", 720_000n, 0n), ...losses]).length, 81);
});

test("new accounts that nobody waits for have a limit of their own", () => {
  const all = [change("lost", usd(-90)), ...Array.from({ length: 9 }, (_, i) => change(`n${i}`, usd(1), undefined, true)), change("old", usd(1))];
  assert.equal(pick(all, undefined, 3).length, 5);
  assert.equal(pick(all, new Set(["USD n8"]), 0).filter((c) => c.isNew).length, 1);
});

test("a round posts all that changed, and nothing if nothing did", async (t) => {
  const { books, add } = open(t);
  const hub = new PretendResults();
  const posting = new Posting(asOpen(books, () => 7n), hub, () => 7n, async () => new Uint8Array(32), 0);
  const { signal } = new AbortController();
  const round = async () => {
    let posts = 0;
    while (await posting.step(signal)) posts++;
    return posts;
  };
  const players = Array.from({ length: 250 }, (_, i) => engineAddress(toBase58(Buffer.concat([Buffer.alloc(30, 5), Buffer.from([i >> 8, i & 255])]) as never)));
  assert.equal(await round(), 0);
  add(mint(HOUSE, usd(1000)), ...players.flatMap((p, i) => [mint(p, usd(9)), i % 2 ? send(p, HOUSE, usd(2)) : send(HOUSE, p, usd(1))]));
  assert.equal(await round(), 3);
  for (const { token, player, result } of books.results()) assert.equal(hub.said.get(idOf({ token, player })), result);
  assert(hub.posts.every((p) => p.block === 7n && p.tokens.reduce((sum, { players }) => sum + players.length, 0) <= 100));
  assert.equal(await round(), 0);
  // Someone asked to close it.
  hub.close_from = 5;
  assert.equal(await round(), 1);
  assert.deepEqual(hub.posts.at(-1)!.tokens, []);
  assert.equal(await round(), 0);
  hub.closed = true;
  assert.equal(await round(), 0);
  assert.deepEqual(posting.health().closed, true);
});

test("someone who was paid too much holds up only as much as that", async (t) => {
  const { books, add } = open(t);
  const hub = new PretendResults();
  const [thief, { signal }] = [address(4), new AbortController()];
  add(mint(ANN, usd(50)), mint(thief, usd(1)), send(ANN, BEN, usd(20)), send(ANN, HOUSE, usd(9)));
  // With a stolen key: Ann lost 10 to somebody, who was paid 11 and had one.
  const id = (player: Uint8Array) => idOf({ token: "USD", player: toBase58(player as never) });
  hub.number = 1n;
  hub.said.set(id(thief), usd(10)).set(id(ANN), usd(-10));
  hub.taken.set(id(thief), { deposited: usd(1), paid: usd(11) });
  const posting = new Posting(asOpen(books, () => 1n), hub, () => 1n, async () => new Uint8Array(32), 0);
  while (await posting.step(signal).catch(() => true));
  assert.deepEqual([ANN, BEN, HOUSE, thief].map((p) => hub.said.get(id(p)) ?? 0n), [usd(-29), 0n, usd(9), usd(10)]);
});

test("an answer that got lost or a lost file neither repeats nor skips results", async (t) => {
  const { books, add } = open(t);
  const hub = new PretendResults();
  const { signal } = new AbortController();
  const events = [mint(ANN, usd(50)), send(ANN, BEN, usd(20))];
  add(...events);
  const start = (of: Books) => new Posting(asOpen(of, () => 1n), hub, () => 1n, async () => new Uint8Array(32), 0);
  const wants = { token: "USD", player: BEN };
  let posting = start(books);
  hub.fails = "unsent";
  await assert.rejects(posting.include(wants, [], signal));
  assert.equal(hub.number, 0n);
  hub.fails = "unseen";
  await assert.rejects(posting.include(wants, [], signal));
  await posting.include(wants, [], signal);
  assert.equal(hub.number, 1n);
  assert.equal(hub.said.get(idOf({ token: "USD", player: toBase58(BEN) })), usd(20));

  const again = open(t);
  again.add(...events, send(BEN, ANN, usd(5)));
  posting = start(again.books);
  // The hub counts enough for this one already.
  await posting.include(wants, [], signal);
  assert.equal(hub.number, 1n);
  await posting.include({ token: "USD", player: ANN }, [], signal);
  assert.equal(hub.number, 2n);
  assert.equal(hub.said.get(idOf({ token: "USD", player: toBase58(BEN) })), usd(15));
  assert.equal(hub.said.get(idOf({ token: "USD", player: toBase58(ANN) })), usd(-15));

  // A server that is behind changes nothing of what is known.
  hub.number = 1n;
  await assert.rejects(start(again.books).step(signal), /behind/);
  assert.equal(again.books.number, 2n);
});
