import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type Flyby, NoAnswer, NoTokens, TOKEN, TooFewTokens } from "@flyby/sdk";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import { DefaultWallet } from "@thruputchain/client/contracts";
import { address, localStorage, session } from "../../pretend.ts";
import { Player, SettleEvent } from "./player.ts";
import { Predict } from "./predict.ts";
import { Predict as Rounds } from "./rounds.ts";

const [app, before, me] = [toBase58(address(1)), toBase58(address(3)), toBase58(address(2))];
const FIVE = 5n * TOKEN;
const told = (id: bigint) => ({ id, player: address(2), up: true, stake: FIVE, start: 1n, since: id, ends: id + 10_000n });

/** A player whose calls get these answers in turn, and what was sent for them. */
function betting(...answers: (Error | bigint)[]) {
  const { flyby, asked } = session(), sent: unknown[] = [];
  const executeAndWait = async ({ invocation }: { invocation: unknown }) => {
    sent.push(invocation);
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return { receipt: { blockHeight: 1n, answer } };
  };
  Object.assign(flyby, { wallet: () => ({ account: { address: address(2) }, executeAndWait }) });
  mock.method(Predict.v0_1.bet, "invocation", (at: ContractAddress, _gas: unknown, { up, amount }: { up: boolean; amount: bigint }) => `${toBase58(at) === app} ${up} ${amount}`);
  mock.method(DefaultWallet.v0_1.execute, "decodeReceipt", ({ answer }: { answer: bigint }) => ({ value: [answer] }));
  mock.method(Predict.v0_1.bet, "decodeReturn", (id: unknown) => told(id as bigint));
  return { player: new Player(flyby, { app }), sent, asked };
}
const ONE = `true true ${FIVE}`;

test("a bet is one call, and gives what the session made of it", async () => {
  const { player, sent } = betting(7n);
  assert.deepEqual(await player.bet(true, FIVE), told(7n));
  assert.deepEqual(sent, [ONE]);
});

test("a bet is sent again only if it surely was not taken for want of session tokens, and once", async () => {
  const short = betting(new TooFewTokens("poor"), 8n);
  assert.equal((await short.player.bet(true, FIVE)).id, 8n);
  assert.deepEqual([short.sent, short.asked.funded.length], [[ONE, ONE], 1]);

  const twice = betting(new TooFewTokens("poor"), new TooFewTokens("poor"), 8n);
  await assert.rejects(twice.player.bet(true, FIVE), TooFewTokens);
  assert.equal(twice.sent.length, 2);

  for (const why of [new NoAnswer("lost"), new NoTokens("This account has no session tokens"), new Error("socket hang up")]) {
    const { player, sent } = betting(why, 8n);
    await assert.rejects(player.bet(true, FIVE), NoAnswer);
    assert.deepEqual(sent, [ONE], why.message);
  }
});

test("a press that another call held up is not sent at a later price", async (t) => {
  const { player, sent } = betting(7n);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const late = player.bet(true, FIVE);
  now = 1600;
  await assert.rejects(late, /took too long, so nothing was bet/);
  assert.deepEqual(sent, []);
  assert.equal((await player.bet(true, FIVE)).id, 7n);
});

test("the open bets that this browser knows of are kept for this player and contract", () => {
  const { player } = betting();
  player.open = [1n, 2n];
  assert.deepEqual([player.open, localStorage.getItem(`predict-open-${app}-${me}`)], [[1n, 2n], '["1","2"]']);
  assert.deepEqual(new Player(session().flyby, { app: before }).open, []);
  player.open = [];
  assert.equal(localStorage.getItem(`predict-open-${app}-${me}`), null);
});

test("all open bets are read, also with more of them than one answer has", async () => {
  const { player } = betting();
  for (const count of [0, 9, 10, 23]) {
    const all = Array.from({ length: count }, (_, i) => told(BigInt(i + 1)));
    const view = mock.method(Predict.v0_1.look, "view", async ({ args: { after } }: { args: { after: bigint } }) => ({ value: { is_open: true, most_up: 1n, most_down: 2n, bets: all.filter(({ id }) => id > after).slice(0, 10) } }));
    assert.deepEqual(await player.look(), { is_open: true, most_up: 1n, most_down: 2n, bets: all });
    assert.equal(view.mock.callCount(), Math.floor(count / 10) + 1);
  }
});

test("how bets ended is found on whatever page of the past it is, and no further back than needed", async () => {
  const { flyby } = session(), player = new Player(flyby, { app });
  const pages = [[900_000n, 800_000n], [], [700_000n, 600_000n], [500_000n], [1n]].map((ids, i, all) => ({ events: ids.map((id) => ({ event: { bet: told(id), end: 2n, paid: 0n }, blockHeight: 1n })), nextCursor: i + 1 < all.length ? String(i + 1) : null }));
  let asked = 0;
  Object.assign(flyby.client, { getEvents: async () => pages[asked++] } as unknown as Flyby["client"]);
  mock.method(SettleEvent, "filter", () => ({}));
  mock.method(SettleEvent, "decode", (fields: unknown) => ({ fields }));
  const found = async (...ids: bigint[]) => (asked = 0, (({ settled, isWhole }) => [settled.map(({ bet }) => bet.id), isWhole, asked])(await player.ended(ids)));
  assert.deepEqual(await found(600_000n, 900_000n), [[900_000n, 600_000n], true, 3]);
  // It is gone. One that was settled late can be behind older ones, so all is looked through.
  assert.deepEqual(await found(650_000n), [[], true, 5]);
  assert.deepEqual(await found(1n), [[1n], true, 5]);
});

test("a bet that was sent without an answer is found by its time, and nothing older or newer is", async () => {
  const { flyby } = session(), player = new Player(flyby, { app }), SENT = 1_000_000;
  const ids = [15_001n, 15_000n, 14_999n, 40n, -500n, -501n, -70_000n].map((after) => BigInt(SENT) + after);
  let asked = 0;
  Object.assign(flyby.client, { getEvents: async () => ({ events: [{ event: { bet: told(ids[asked]!), end: 2n, paid: 0n }, blockHeight: 1n }], nextCursor: ids[++asked] ? String(asked) : null }) } as unknown as Flyby["client"]);
  mock.method(SettleEvent, "filter", () => ({}));
  mock.method(SettleEvent, "decode", (fields: unknown) => ({ fields }));
  const { settled, isWhole } = await player.ended([], [SENT]);
  assert.deepEqual([settled.map(({ bet }) => bet.id), isWhole], [ids.slice(2, 5), true]);
});

test("a bet that isn't found is undone only if the session still has all blocks since it began", async () => {
  const { flyby } = session(), player = new Player(flyby, { app });
  let oldest = 1n;
  Object.assign(flyby.client, {
    getEvents: async () => ({ events: [], nextCursor: null, oldestIndexedBlockHeight: oldest }),
    // One each 100 ms.
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: blockHeight * 100_000_000n }),
  } as unknown as Flyby["client"]);
  mock.method(SettleEvent, "filter", () => ({}));
  const isWhole = async (...ids: bigint[]) => (await player.ended(ids)).isWhole;
  assert.equal(await isWhole(700_000n), true);
  oldest = 7000n;
  assert.deepEqual([await isWhole(700_000n), await isWhole(699_999n), await isWhole(800_000n, 600_000n)], [true, false, false]);
});

test("of a bet that was sent without an answer, it is told if the session may have let go of what came of it", async () => {
  const { flyby } = session(), player = new Player(flyby, { app }), SENT = 1_000_000;
  let [oldest, found, next]: [bigint, bigint[], string | null] = [1n, [], null];
  Object.assign(flyby.client, {
    getEvents: async () => ({ events: found.map((id) => ({ event: { bet: told(id), end: 2n, paid: 0n }, blockHeight: 1n })), nextCursor: next, oldestIndexedBlockHeight: oldest }),
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: blockHeight * 100_000_000n }),
  } as unknown as Flyby["client"]);
  mock.method(SettleEvent, "filter", () => ({}));
  mock.method(SettleEvent, "decode", (fields: unknown) => ({ fields }));
  const unknown = async () => (await player.ended([], [SENT])).unknown;
  // All is there, so it never landed.
  assert.equal(await unknown(), 0);
  oldest = 9000n;
  assert.equal(await unknown(), 0);
  oldest = 10_001n;
  assert.equal(await unknown(), 1);
  found = [BigInt(SENT) + 40n];
  assert.equal(await unknown(), 0);
  [oldest, found, next] = [1n, [], "more"];
  assert.equal(await unknown(), 1);
});

/** A player with stakes on old rounds: 1 won 13, 2 lost, 3 never landed, 4 is not over, and bets are taken on 5. */
function owed(of: string, rounds: string[]) {
  const { flyby } = session(), player = new Player(flyby, { app }), claimed: string[] = [], { client } = flyby;
  Object.assign(client, { getContractDeployment: async () => ({ deployment: null }) });
  localStorage.setItem(`predict-rounds-${of}-${me}`, JSON.stringify(rounds));
  const stakes: Record<string, [bigint, bigint]> = { 1: [10n, 0n], 2: [0n, 10n], 4: [10n, 0n] };
  type Asked = { address: ContractAddress; args: { round: bigint } };
  mock.method(Rounds.v0_1.market, "view", async () => ({ value: { open: 5n } }));
  mock.method(Rounds.v0_1.result, "view", async ({ args: { round } }: Asked) => ({ value: round <= 2n ? { outcome: 0n, up: 30n, down: 10n } : null }));
  mock.method(Rounds.v0_1.stakeOf, "view", async ({ args: { round } }: Asked) => ({ value: stakes[String(round)] ?? [0n, 0n] }));
  mock.method(Rounds.v0_1.claim, "invocation", (at: ContractAddress, _gas: unknown, { round }: { round: bigint }) => `${toBase58(at)} ${round}`);
  const call = mock.method(player, "call" as never, async (one: string) => {
    claimed.push(one);
    delete stakes[one.split(" ")[1]!];
  });
  return { player, client, claimed, call, stakes, kept: () => JSON.parse(localStorage.getItem(`predict-rounds-${of}-${me}`) ?? "[]") };
}

test("what rounds of the contracts before this one owe is collected once, from the contract that owes it", async () => {
  const { player, claimed, kept } = owed(before, ["1", "2", "3", "4"]);
  assert.deepEqual(await player.collect(), { came: 13n, left: 10n, isWaiting: true, isFailed: false });
  assert.deepEqual([claimed, kept()], [[`${before} 1`, `${before} 2`], ["4"]], "a lost stake is deleted too");
  assert.deepEqual(await player.collect(), { came: 0n, left: 10n, isWaiting: true, isFailed: false });
  assert.equal(claimed.length, 2);
});

test("a round that still takes bets stays on the list, as an old page writes it there before it bets", async () => {
  const { player, stakes, kept } = owed(before, ["3", "5"]);
  assert.deepEqual([await player.collect(), kept()], [{ came: 0n, left: 0n, isWaiting: true, isFailed: false }, ["5"]]);
  stakes[5] = [10n, 0n];
  mock.method(Rounds.v0_1.result, "view", async () => ({ value: { outcome: 0n, up: 30n, down: 10n } }));
  assert.deepEqual([await player.collect(), kept()], [{ came: 13n, left: 0n, isWaiting: false, isFailed: false }, []]);
});

test("what could not be read is told apart from a contract that is gone with its session", async () => {
  const { player, client, kept } = owed(before, ["1"]);
  let why: Error = new Error("no answer");
  mock.method(Rounds.v0_1.market, "view", async () => { throw why; });
  assert.deepEqual([await player.collect(), kept()], [{ came: 0n, left: 0n, isWaiting: false, isFailed: true }, ["1"]]);
  why = new ThruputError("contractViewFailed", "Contract view faulted", {} as never);
  // A view of one that is there can fail with the same error.
  const failed = [{ came: 0n, left: 0n, isWaiting: false, isFailed: true }, ["1"]];
  for (const deployed of [async () => ({ deployment: {} }), async () => { throw new Error("no answer"); }]) {
    Object.assign(client, { getContractDeployment: deployed });
    assert.deepEqual([await player.collect(), kept()], failed);
  }
  const asked: string[] = [];
  Object.assign(client, { getContractDeployment: async ({ address }: { address: ContractAddress }) => (asked.push(toBase58(address)), { deployment: null }) });
  assert.deepEqual([await player.collect(), kept(), asked], [{ came: 0n, left: 0n, isWaiting: false, isFailed: false }, ["1"], [before]]);
});

test("what could not be collected stays on the list and is told, and what another tab collected is off it", async () => {
  const { player, call, kept } = owed(before, ["1"]);
  call.mock.mockImplementation((async () => { throw new NoAnswer("lost"); }) as never);
  assert.deepEqual([await player.collect(), kept()], [{ came: 0n, left: 13n, isWaiting: false, isFailed: true }, ["1"]]);
  call.mock.mockImplementation((async () => { throw new Error("NothingToClaim"); }) as never);
  assert.deepEqual([await player.collect(), kept()], [{ came: 0n, left: 0n, isWaiting: false, isFailed: false }, []]);
});

test("an old stake is collected with new session tokens if there are too few, and only then sent again", async () => {
  const { player, call, kept } = owed(before, ["1"]);
  let tries = 0;
  call.mock.mockImplementation((async () => { if (!tries++) throw new TooFewTokens("poor"); }) as never);
  assert.deepEqual([await player.collect(), kept(), tries], [{ came: 13n, left: 0n, isWaiting: false, isFailed: false }, [], 2]);
  localStorage.setItem(`predict-rounds-${before}-${me}`, '["1"]');
  tries = 0;
  call.mock.mockImplementation((async () => { tries++; throw new NoAnswer("lost"); }) as never);
  assert.deepEqual([(await player.collect()).isFailed, tries], [true, 1]);
});

test("a contract that is gone hides nothing that another one owes", async () => {
  const { player, kept } = owed(before, ["1"]), read = Rounds.v0_1.result.view;
  localStorage.setItem(`predict-rounds-${app}-${me}`, JSON.stringify(["1"]));
  mock.method(Rounds.v0_1.result, "view", async (asked: { address: ContractAddress }) => {
    if (toBase58(asked.address) === before) throw new ThruputError("contractViewFailed", "Contract view faulted", {} as never);
    return read(asked as never);
  });
  assert.deepEqual([await player.collect(), kept()], [{ came: 13n, left: 0n, isWaiting: false, isFailed: false }, ["1"]]);
});

test("the first player gets the rounds from before there was a sign-in, and nobody gets another's", async () => {
  const another = `predict-rounds-${before}-${toBase58(address(5))}`;
  localStorage.setItem(another, '["1"]');
  localStorage.setItem(`predict-rounds-${before}`, '["1"]');
  const { player, kept } = owed(before, ["4"]);
  assert.equal(localStorage.getItem(`predict-rounds-${before}`), null);
  localStorage.setItem(`predict-rounds-${before}`, '["1","4"]');
  new Player(session().flyby, { app });
  assert.deepEqual(kept().toSorted(), ["1", "4"]);
  assert.equal((await player.collect()).came, 13n);
  assert.equal(localStorage.getItem(another), '["1"]');
});
