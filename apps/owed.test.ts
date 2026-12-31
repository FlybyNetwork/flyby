import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { owes as ofAuction } from "./auction/owes.ts";
import { leftIn, lumens, type Owes, type Owing } from "./owed.ts";
import { address, session } from "./pretend.ts";

/** A contract that holds so much XLM, of which the bank has 100, and an open bet of 5 that brings 10. */
function contract(_t: TestContext, holds: bigint, bet: bigint, says?: bigint, { isPart = false, behind = [] as bigint[], oldest = 1n, dollars = 0n, isXlmOnly = false } = {}) {
  const { flyby } = session();
  const values = { bank: 100n * TOKEN, bet, says };
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getChainTip: async () => ({ blockHeight: 50n }),
    getEvents: async () => ({ events: [], nextCursor: null, oldestIndexedBlockHeight: oldest, latestIndexedBlockHeight: 50n - (behind.length > 1 ? behind.shift()! : behind[0] ?? 0n) }),
    readViews: async ({ calls }: { calls: { value?: keyof typeof values; request: { address: ContractAddress } }[] }) =>
      ({ results: calls.map(({ value, request }) => ({ kind: "return", value: value ? values[value] : toBase58(request.address) === flyby.status.tokens[0]!.engine ? holds : dollars })) }),
  });
  const ask = (value: keyof typeof values) => ({ value }) as never;
  const owes: Owing = async (at, { all }): Promise<Owes> => (await all(at, "BetEvent", { filter: () => ({}), decode: () => null }), {
    parts: [{ ask: ask("bank"), owes: lumens, stays: true }, { ask: ask("bet"), owes: lumens, isDue: true }],
    says: says === undefined ? undefined : ask("says"), isPart, isXlmOnly,
  });
  return leftIn(flyby, owes, toBase58(address(1)));
}

test("what players still have is told, with what they may win, and the bank is none of it", async (t) => {
  assert.equal(await contract(t, 110n * TOKEN, 10n * TOKEN, 10n * TOKEN), "Players still have up to 10.0000000 XLM there, in 1 place");
  assert.equal(await contract(t, 100n * TOKEN, 0n, 0n), undefined);
});

test("nobody can tell while the contract says that it owes more than is found", async (t) => {
  assert.match((await contract(t, 110n * TOKEN, 0n, 10n * TOKEN))!, /^Nobody can tell.*owes 10\.0000000, and what is open comes to 0\.0000000$/);
});

test("more than is known to be in it is somebody's gift only if the contract counts what it owes", async (t) => {
  assert.equal(await contract(t, 103n * TOKEN, 0n, 0n), undefined);
  assert.match((await contract(t, 103n * TOKEN, 0n))!, /^Nobody can tell.*3\.0000000 XLM more than/);
  assert.match((await contract(t, 103n * TOKEN, 0n, 0n, { isPart: true }))!, /^Nobody can tell.*3\.0000000 XLM more than/, "an open bet isn't in what it says");
  assert.match((await contract(t, 90n * TOKEN, 0n, 0n))!, /^Nobody can tell.*10\.0000000 XLM less than/);
});

test("nothing is counted before the session has listed all its events, and nobody can tell if it doesn't", async (t) => {
  assert.equal(await contract(t, 100n * TOKEN, 0n, 0n, { behind: [9n, 3n, 0n] }), undefined);
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const said = contract(t, 100n * TOKEN, 0n, 0n, { behind: [1n] });
  await new Promise((done) => setTimeout(done, 50));
  t.mock.timers.tick(11_000);
  assert.match((await said)!, /^Nobody can tell.*list of events is behind/);
});

test("once the session has let blocks go, nobody can tell unless the contract holds and owes no more than is found", async (t) => {
  const none = (holds: bigint, says?: bigint) => contract(t, holds * TOKEN, 0n, says === undefined ? undefined : says * TOKEN, { oldest: 40n });
  const gone = "Nobody can tell what players still have there: the session has let go of the events from before block 40, and it may hold what began before";
  assert.equal(await none(100n), undefined);
  assert.equal(await none(110n), gone);
  assert.equal(await none(110n, 10n), gone);
  // Then the rest is somebody's gift.
  assert.equal(await none(110n, 0n), undefined);
  assert.match((await contract(t, 110n * TOKEN, 10n * TOKEN, 5n * TOKEN, { oldest: 40n }))!, /^Players still have up to 10/);
});

test("the faucet's dollars aren't taken for a player's once their events are gone, and nothing else passes for them", async (t) => {
  const dollars = 3000n * TOKEN, oldest = 40n, isXlmOnly = true;
  assert.equal(await contract(t, 100n * TOKEN, 0n, undefined, { dollars, oldest, isXlmOnly }), undefined);
  assert.match((await contract(t, 100n * TOKEN, 0n, undefined, { dollars, oldest }))!, /^Nobody can tell/, "where players use dollars it may be a bid of theirs");
  // While the events are there, they say what the faucet gave.
  assert.match((await contract(t, 100n * TOKEN, 0n, undefined, { dollars, isXlmOnly }))!, /^Nobody can tell.*3,000\.0000000 TESTUSD more than/);
  for (const [holds, more] of [[105n * TOKEN, dollars], [100n * TOKEN + 1000n * TOKEN, dollars], [100n * TOKEN, dollars + 5n * TOKEN], [99n * TOKEN, dollars]] as const) {
    assert.match((await contract(t, holds, 0n, undefined, { dollars: more, oldest, isXlmOnly }))!, /^Nobody can tell.*it may hold what began before$/);
  }
  assert.match((await contract(t, 105n * TOKEN, 5n * TOKEN, undefined, { dollars, oldest, isXlmOnly }))!, /^Players still have up to 5\.0000000 XLM/);
  assert.match(readFileSync(new URL("../gateway/src/session.ts", import.meta.url), "utf8"), /^const GIFT = 1000n \* TOKEN;$/m);
});

test("nobody can tell of a contract that can't be read", async () => {
  const { flyby } = session();
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, { getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }) });
  const said = await leftIn(flyby, async () => { throw new Error("expected 3 topics, got 2"); }, toBase58(address(1)));
  assert.equal(said, "Nobody can tell what players still have there: expected 3 topics, got 2");
});

test("a lot that isn't over owes its best bid, and what it kept of false ones to its seller", async () => {
  const sale = { top: 50n, over: false, best: {}, kept: 5n };
  const { parts } = await ofAuction(address(1), { client: {} as never, all: async () => [{ auction: 1n, bidder: address(2) }], each: async () => [sale] });
  assert.deepEqual([sale, { ...sale, best: null }, { ...sale, over: true }].map((it) => parts[0]!.owes(it)), [55n, 5n, 0n].map(lumens));
});

test("a contract with more bets than fit in one page of events or one request has each of them counted once", async () => {
  const { flyby } = session();
  const BETS = 25, PAGE = 7, BATCH = 10, asked: number[] = [];
  /** The newest first, as the session lists them. */
  const listed = Array.from({ length: BETS }, (_, i) => BETS - i);
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: BATCH } }),
    getChainTip: async () => ({ blockHeight: 50n }),
    getEvents: async ({ filters, cursor }: { filters: unknown[]; cursor?: string }) => {
      const from = Number(cursor ?? 0), all = filters[0] === "bets" ? listed : [];
      return { events: all.slice(from, from + PAGE).map((id) => ({ event: id, blockHeight: BigInt(id) })), nextCursor: from + PAGE < all.length ? String(from + PAGE) : null, latestIndexedBlockHeight: 50n };
    },
    readViews: async ({ calls }: { calls: { id?: number; request: { address: ContractAddress } }[] }) => {
      asked.push(calls.length);
      return { results: calls.map(({ id, request }) => ({ kind: "return", value: id ? BigInt(id) * TOKEN : toBase58(request.address) === flyby.status.tokens[0]!.engine ? 325n * TOKEN : 0n })) };
    },
  });
  const kind = { filter: () => "bets", decode: (id: number) => ({ topics: { id }, fields: {} }) };
  const owes: Owing = async (at, { all, each }) => {
    const ids = (await all(at, "BetEvent", kind)).map(({ id }) => id as number);
    assert.deepEqual(await each(ids.map((id) => ({ id, request: { address: at } }) as never)), ids.map((id) => BigInt(id) * TOKEN), "each answer belongs to its question");
    return { parts: ids.map((id) => ({ ask: { id, request: { address: at } } as never, owes: lumens })) };
  };
  // 1 + 2 + … + 25.
  assert.equal(await leftIn(flyby, owes, toBase58(address(1))), "Players still have up to 325.0000000 XLM there, in 25 places");
  assert(Math.max(...asked) === BATCH && asked.length > BETS / BATCH);
});
