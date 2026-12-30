import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, NotTaken, TOKEN } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { buildNamedCodecs, resolveCodec } from "@thruputchain/client/contract";
import { serializeCxs } from "@thruputchain/xdr";
import { bothClocks } from "../../../gateway/test/clocks.ts";
import { Coinflip, coinflip, spec } from "../src/coinflip.ts";
import { LOST_MS } from "../src/stakes.ts";
import { LOW, PURSE, startHouse } from "./house.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7)), OLD = toBase58(address(6));

const { SeatEvent, TossEvent } = coinflip.v0_1;
interface World {
  banked: bigint;
  held: bigint;
  seats?: { player: Uint8Array; heads: boolean; stake: bigint }[];
  /** All stakes that anyone ever waited with. */
  sat?: bigint[];
  /** Whether calls run. */
  runs?: boolean;
  /** The coins that went up, by when, newest first. Those in `up` are still there. */
  tossed?: { player: { address: Uint8Array }; at: bigint }[];
  /** When the operator gave its part, by player. */
  answers?: Record<number, number>;
  /** Until when somebody has time to open their secret, by player. */
  hours?: Record<number, number>;
  /** When the contract's timer should run next, which is now, and null without one. */
  due?: number | null;
  /** Whether the contract lets nobody take back stakes for others. */
  isOlder?: boolean;
  /** Why the contract refuses every call. */
  why?: string;
  /** Whose coin can't be read. */
  unread?: number;
  /** Whose coin can't be given back. */
  stuck?: number;
  /** Whether a deposit never comes to an end. */
  isSlow?: boolean;
  up?: number[];
  /** Whether the session has let go of what it had on them. */
  isForgotten?: boolean;
  isOpen?: boolean;
  /** What its gateway says of the session. */
  says?: { closing?: boolean; full?: boolean };
  /** By how much the session's list of events is behind, in milliseconds. */
  behind?: number;
  /** Whether that list doesn't answer. */
  isMute?: boolean;
  /** Whether only its first page of seats comes. */
  isTorn?: boolean;
  /** Coins on the first of those pages. */
  recent?: { player: { address: ContractAddress }; at: bigint }[];
  /** Empty pages before the coins. */
  pages?: number;
  /** When the session's oldest block began, if it let older ones go. */
  oldest?: number;
  /** Whether what is above is at a contract that this one replaced, and nothing is here. */
  isOld?: boolean;
  /** What it answers, or the bytes of that. */
  count?: { flips: bigint; sent: bigint; saved: bigint } | Uint8Array;
}

const { count: { view }, look: { view: lookAt } } = Coinflip.v0_1;
/** What a call can return, in bytes. */
const MOST_BYTES = 1024;
const looks = resolveCodec(spec.interfaces[0]!.methods.find(({ name }) => String(name).includes("look"))!.return_type, buildNamedCodecs(spec.type_defs));
/** A house on a pretended session, with what an earlier run left in its file. */
async function house(t: TestContext, left: object, world: World) {
  const dir = mkdtempSync(join(tmpdir(), "house-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app: APP, down: { app: APP, at: 0 }, ...left }));
  const calls: string[] = [];
  const isElsewhere = (at: Uint8Array) => (toBase58(at) === OLD) !== !!world.isOld;
  const of = (at: Uint8Array) => (toBase58(at) === OLD ? " of the old one" : "");
  let tip = 0n;
  t.mock.method(Coinflip.v0_1.bank, "view", async () => ({ value: world.banked }));
  t.mock.method(Coinflip.v0_1.fund, "invocation", (_at: unknown, _gas: unknown, { amount }: { amount: bigint }) => calls.push(`fund ${amount / TOKEN}`));
  const { look, meet, giveBack, leave, ends, count, save } = Coinflip.v0_1;
  // Its answers go through the bytes that the contract gives, and like the engine it gives none that are too many.
  t.mock.method(look, "view", async (asked: Parameters<typeof lookAt>[0]) => {
    if (isElsewhere(asked.address)) return { value: { is_open: true, most: 0n, seats: [], flip: null } } as never;
    const { player, stakes } = asked.args, tossed = world.tossed?.find((flip) => flip.player.address[0] === player[0] && world.up?.includes(player[0]!));
    if (player[0] === world.unread) throw new Error("no such method");
    const seen = {
      is_open: world.isOpen ?? true, most: 0n, seats: (world.seats ?? []).filter(({ stake }) => stakes.includes(stake)),
      flip: tossed ? { ...tossed, player: { ...tossed.player, hash: address(1) }, rival: null, stake: TOKEN, heads: true, tag: BigInt(player[0]!) } : null,
    };
    const returnData = serializeCxs(seen, looks);
    if (returnData.length > MOST_BYTES) throw new Error(`The answer has ${returnData.length} bytes`);
    return lookAt({ ...asked, client: { simulateInvocation: async () => ({ output: { result: "return", returnData }, stateBlockHeight: 1n, gasUsed: 0n, events: [] }) } } as never);
  });
  t.mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: { args: { tag: bigint } }) => {
    const at = world.answers?.[Number(tag)];
    return { value: { answer: at ? { at: BigInt(at) } : null } };
  });
  t.mock.method(ends, "view", async ({ args: { player } }: { args: { player: Uint8Array } }) => ({ value: world.hours?.[player[0]!] ? BigInt(world.hours[player[0]!]!) * 1_000_000n : null }));
  t.mock.method(FlybyTasks.v0_1.task, "view", async () => ({ value: world.due === null ? null : { every_ms: 1000n, left: 1n, due: BigInt(world.due ?? Date.now()) * 1_000_000n } }));
  t.mock.method(count, "view", async (asked: Parameters<typeof view>[0]) => {
    calls.push("count");
    if (!(world.count instanceof Uint8Array)) return { value: world.count ?? null };
    const answer = { output: { result: "return", returnData: world.count }, stateBlockHeight: 1n, gasUsed: 0n, events: [] };
    return view({ ...asked, client: { simulateInvocation: async () => answer } } as never);
  });
  t.mock.method(meet, "invocation", (at: Uint8Array, _gas: unknown, { stake }: { stake: bigint }) => calls.push(`meet ${stake / TOKEN}${of(at)}`));
  t.mock.method(giveBack, "invocation", (at: Uint8Array, _gas: unknown, { player }: { player: Uint8Array }) => (calls.push(`give back ${player[0]}${of(at)}`), player[0]));
  t.mock.method(leave, "invocation", (at: Uint8Array, _gas: unknown, { heads, stake }: { heads: boolean; stake: bigint }) => {
    calls.push(`leave ${heads ? "heads" : "tails"} ${stake / TOKEN}${of(at)}`);
    if (world.runs) world.seats = world.seats!.filter((seat) => seat.heads !== heads || seat.stake !== stake);
  });
  t.mock.method(save, "invocation", (at: Uint8Array) => calls.push(`save${of(at)}`));
  t.mock.method(SeatEvent, "filter", ({ addresses }: { addresses: Uint8Array[] }) => ({ seats: true, at: addresses[0] }) as never);
  t.mock.method(SeatEvent, "decode", ((stake: bigint) => ({ fields: { stake } })) as never);
  t.mock.method(TossEvent, "filter", ({ addresses }: { addresses: Uint8Array[] }) => ({ at: addresses[0] }) as never);
  t.mock.method(TossEvent, "decode", ((flip: object) => ({ fields: { flip } })) as never);
  t.mock.method(globalThis, "fetch", async () => Response.json(world.says ?? {}));
  const flyby = {
    url: "http://session",
    client: {
      getChainTip: async () => ({ blockHeight: ++tip }),
      getBalance: async () => ({ rawBalance: 100n * TOKEN }),
      // The newest page has nothing of this coin's, and is not the last.
      getEvents: async ({ cursor, filters: [{ seats, at }] }: { cursor?: string; filters: [{ seats?: true; at: Uint8Array }] }) => {
        if (world.isMute) throw new Error("no list");
        if (isElsewhere(at)) return { events: [], nextCursor: null, oldestIndexedBlockHeight: 1n, latestIndexedBlockHeight: 9n };
        if (seats && cursor) throw new Error("no more pages");
        if (seats) return { events: (world.sat ?? []).map((event) => ({ event, blockHeight: 1n })), nextCursor: world.isTorn ? "1" : null, oldestIndexedBlockHeight: world.oldest ? 5n : 1n };
        const page = Number(cursor ?? 0), last = world.pages ?? 1;
        const events = page < last ? (page ? [] : world.recent ?? []).map((event) => ({ event, blockHeight: 1n })) : (world.isForgotten ? [] : world.tossed ?? []).filter((flip) => Number(flip.at / 1_000_000n) <= Date.now() - (world.behind ?? 0)).map((event) => ({ event, blockHeight: 1n }));
        return { events, nextCursor: page < last ? String(page + 1) : null, oldestIndexedBlockHeight: world.oldest ? 5n : 1n, latestIndexedBlockHeight: 9n };
      },
      getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: BigInt(blockHeight === 5n ? world.oldest! : Date.now() - (world.behind ?? 0)) * 1_000_000n }),
    },
    status: { random: toBase58(address(5)), tasks: toBase58(address(4)), tokens: [{ stellar: "C", engine: toBase58(address(8)) }], network: {} },
    // What it sends is seen above.
    wallet: () => ({ account: { address: address(9) }, executeAndWait: async ({ invocation }: { invocation: unknown }) => {
      if (world.isOlder) throw Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
      if (!world.runs || world.stuck && invocation === world.stuck) throw world.why ? new NotTaken(world.why) : new Error("sent");
      return { receipt: { blockHeight: ++tip } };
    } }),
    balance: async () => world.held,
    deposit: async () => {
      calls.push("deposit");
      if (world.isSlow) await new Promise(() => {});
    },
    faucet: async () => calls.push("faucet"),
    approve: async () => calls.push("approve"),
  } as unknown as Flyby;
  const reports: { job?: string; why?: string; kind?: string }[] = [];
  /** Its jobs that go wrong. */
  const wrong = new Set<string>();
  let lives = 0;
  const signs = { went: (job: string, well: boolean) => void (well ? wrong.delete(job) : wrong.add(job)), over: (job: string) => void wrong.delete(job), alive: () => void lives++ };
  const stop = await startHouse(flyby, APP, file, (event) => reports.push(event), signs);
  t.after(stop);
  await (world.isSlow ? t.waitFor(() => assert.ok(calls.includes("save"))) : stop.opened);
  const asks = () => calls.filter((call) => call === "count").length;
  return { get calls() { return calls.filter((call) => call !== "count"); }, asks, reports, wrong, lives: () => lives, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("it fills a bank that is low, and leaves another alone", async (t) => {
  assert.deepEqual((await house(t, {}, { banked: LOW - 1n, held: PURSE })).calls, ["fund 2000"]);
  assert.deepEqual((await house(t, {}, { banked: LOW, held: PURSE })).calls, []);
});

test("a deposit that was under way when it stopped is ended, not made again", async (t) => {
  const { calls, saved } = await house(t, { deposit: "xdr" }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved().deposit], [["deposit", "fund 2000"], undefined]);
});

test("a coin that was put there anew is allowed its tokens first", async (t) => {
  const { calls, saved } = await house(t, { app: toBase58(address(6)) }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved().app], [["faucet", "approve", "fund 2000"], APP]);
});

const calm = { banked: LOW, held: PURSE };
const ago = (ms: number) => BigInt(Date.now() - ms) * 1_000_000n;

test("two who came in the same block are matched, and nobody with themselves", async (t) => {
  const seat = (player: number, heads: boolean, stake: bigint) => ({ player: address(player), heads, stake: stake * TOKEN });
  const seats = [seat(1, true, 5n), seat(2, false, 5n), seat(3, true, 10n), seat(3, false, 10n), seat(4, true, 25n), seat(5, false, 25n)];
  assert.deepEqual((await house(t, {}, { ...calm, seats })).calls, ["meet 5", "meet 25"]);
  assert.deepEqual((await house(t, {}, { ...calm, seats, isOpen: false })).calls.filter((call) => call.startsWith("meet")), []);
});

test("once the coin has gone home, whoever waits gets their stake back, whatever it was", async (t) => {
  const seat = (player: number, heads: boolean, stake: bigint) => ({ player: address(player), heads, stake: stake * TOKEN });
  const seats = [seat(1, true, 5n), seat(2, false, 7n), seat(3, true, 7n)];
  // More than fit in one look, and some twice.
  const sat = [...Array.from({ length: 60 }, (_, i) => BigInt(100 + i) * TOKEN), 5n * TOKEN, 7n * TOKEN, 7n * TOKEN];
  assert.deepEqual((await house(t, {}, { ...calm, seats, sat, runs: true })).calls, []);
  const gone = { ...calm, seats, sat, isOpen: false };
  assert.deepEqual((await house(t, {}, { ...gone, runs: true })).calls, ["leave heads 5", "leave tails 7", "leave heads 7"]);
  // Also if the session has let go of the event that tells of it, for a stake that is on the page.
  assert.deepEqual((await house(t, {}, { ...gone, seats: [seat(1, true, 5n)], sat: [], oldest: Date.now(), runs: true })).calls, ["leave heads 5"]);
  // Any number of them, on both sides.
  const many = Array.from({ length: 60 }, (_, i) => [seat(1, true, BigInt(100 + i)), seat(2, false, BigInt(100 + i))]).flat();
  const all = await house(t, {}, { ...gone, seats: many, runs: true });
  assert.deepEqual([all.calls.length, new Set(all.calls).size, all.reports], [120, 120, []]);
  // One that fails holds up no other, and is told.
  const failing = await house(t, {}, gone);
  assert.deepEqual([failing.calls.length, failing.reports.map(({ job }) => job)], [3, ["seats"]]);
  // The page's own stakes are asked for even if the session no longer has their events.
  assert.deepEqual((await house(t, {}, { ...gone, sat: [], runs: true })).calls, ["leave heads 5"]);
});

test("a coin that never landed gives its stakes back, also if the players are gone", async (t) => {
  const toss = (player: number, ms: number) => ({ player: { address: address(player) }, at: ago(ms) });
  // One is new, one has landed, and one is stuck.
  const tossed = [toss(1, 1000), toss(2, LOST_MS + 5000), toss(3, LOST_MS + 9000)];
  assert.deepEqual((await house(t, {}, { ...calm, tossed, up: [1, 3] })).calls, ["give back 3"]);
});

const names = (...players: number[]) => players.map((player) => toBase58(address(player)));

test("the hour for somebody's secret is begun once, and the coin looked for again", async (t) => {
  const toss = (player: number, ms: number) => ({ player: { address: address(player) }, at: ago(ms) });
  const tossed = [toss(1, LOST_MS + 5000), toss(2, 3_700_000)], answers = { 1: Date.now() - LOST_MS, 2: Date.now() - 3_610_000 };
  const { calls, saved, reports } = await house(t, {}, { ...calm, tossed, up: [1, 2], answers });
  assert.deepEqual(calls, ["give back 2"]);
  // The one that it couldn't give back here, as the pretended session takes no calls.
  assert.deepEqual(reports.map(({ job }) => job), ["lost"]);
  const waits = await house(t, {}, { ...calm, tossed, up: [1], answers });
  assert.deepEqual([waits.calls, waits.reports], [[], []]);
  assert.deepEqual(waits.saved().down.up, names(1));
  const begun = await house(t, {}, { ...calm, tossed, up: [2], answers, hours: { 2: Date.now() - LOST_MS } });
  assert.deepEqual([begun.calls, begun.reports], [[], []]);
  assert.deepEqual([begun.saved().down.up, saved().down.up], [names(2), names(1, 2)]);
  // The contract's timer ends it. If that doesn't come, the house does.
  const over = await house(t, {}, { ...calm, tossed, up: [2], answers, hours: { 2: Date.now() - LOST_MS - 5000 }, runs: true });
  assert.deepEqual([over.calls, over.reports], [["give back 2"], []]);
  // It was a call that went through, and the coin is still there.
  assert.deepEqual(over.saved().down.up, names(2));
});

test("while the contract's timer is silent its calls show that the session is there, whatever else it does", async (t) => {
  const tossed = [1, 2].map((player) => ({ player: { address: address(player) }, at: ago(LOST_MS + 9000) }));
  // The hour of both runs, and it knows them from before.
  const world = { ...calm, tossed, up: [1, 2], answers: { 1: 1, 2: 1 }, hours: { 1: Date.now() + 1_000_000, 2: Date.now() + 1_000_000 }, runs: true };
  const left = { down: { app: APP, at: Date.now() - LOST_MS, up: [1, 2].map((player) => toBase58(address(player))) } };
  assert.deepEqual((await house(t, left, world)).calls, []);
  assert.deepEqual((await house(t, left, { ...world, due: Date.now() - 9000 })).calls, []);
  const silent = { ...world, due: Date.now() - 13_000 };
  assert.deepEqual((await house(t, left, silent)).calls, ["save"]);
  // A coin from before this program has no such timer, and without a coin in the air no hour runs.
  assert.deepEqual((await house(t, left, { ...silent, due: null })).calls, []);
  assert.deepEqual((await house(t, {}, { ...silent, tossed: [] })).calls, []);
  // A deposit that takes long holds nothing up.
  const slow = await house(t, { ...left, deposit: "xdr" }, { ...silent, banked: 0n, isSlow: true });
  assert.deepEqual(slow.calls.sort(), ["deposit", "save"]);
  // But the alarm hears of one that never ends.
  assert.deepEqual([slow.lives(), (await house(t, left, silent)).lives()], [0, 1]);
  // Once the coin has gone home a call for any of those in the air does it, also if another one has just landed.
  const gone = { ...silent, isOpen: false };
  assert.deepEqual((await house(t, left, gone)).calls, ["give back 1"]);
  const stuck = await house(t, left, { ...gone, stuck: 1, why: "NotLost" });
  assert.deepEqual([stuck.calls, stuck.reports], [["give back 1", "give back 2"], []]);
  const failing = await house(t, left, { ...silent, runs: false });
  assert.deepEqual([failing.calls, failing.reports.map(({ job }) => job)], [["save", "give back 1", "give back 2"], ["signs"]]);
});

test("a call that came after somebody else's is no failure, and any other refusal is", async (t) => {
  const tossed = [{ player: { address: address(3) }, at: ago(LOST_MS + 9000) }];
  const told = async (why: string) => (await house(t, {}, { ...calm, tossed, up: [3], why })).reports.map((one) => one.why);
  assert.deepEqual([await told("NotLost"), await told("NotAllowed")], [[], ["NotAllowed"]]);
});

test("a house that was away for long looks back to where it was, and a new one only so far", async (t) => {
  const toss = (player: number, ms: number) => ({ player: { address: address(player) }, at: ago(ms) });
  const world = { ...calm, tossed: [toss(3, 9_000_000), toss(4, 90_000_000)], up: [3, 4], pages: 30 };
  assert.deepEqual((await house(t, {}, world)).calls, []);
  const { calls, saved } = await house(t, { down: { app: APP, at: Date.now() - 10_000_000 } }, world);
  assert.deepEqual(calls, ["give back 3"]);
  // It could not be given back, so it is looked for again.
  assert.deepEqual(saved().down.up, names(3));
  // Another coin's place says nothing of this one.
  assert.deepEqual((await house(t, { down: { app: OLD, at: Date.now() } }, { ...world, pages: 1 })).calls, ["give back 3", "give back 4"]);
});

test("a house that was away for longer than the session keeps says from when on it saw no coins", async (t) => {
  const down = Date.now() - 9_000_000, oldest = Date.now() - 5_000_000;
  const away = { down: { app: APP, at: down } };
  const { calls, reports, saved } = await house(t, away, { ...calm, oldest });
  assert.deepEqual([calls, reports], [[], [{ kind: "unseen", job: `lost of ${APP}`, from: down, until: oldest }]]);
  assert.ok(saved().down.at > oldest);
  // It was back in time, or was never there before.
  assert.deepEqual((await house(t, away, { ...calm, oldest: down })).reports, []);
  assert.deepEqual((await house(t, {}, { ...calm, oldest })).reports, []);
  // It was there, but its file doesn't say until when.
  assert.deepEqual((await house(t, { down: undefined }, { ...calm, oldest })).reports, [{ kind: "unseen", job: `lost of ${APP}`, from: 1, until: oldest }]);
});

test("a contract that was replaced is kept if the session no longer has all that happened there, and that is said once", async (t) => {
  const turn = clock(t);
  const oldest = Date.now() - 5_000_000, gone: World = { ...calm, isOld: true, isOpen: false, sat: [], runs: true };
  const at = Date.now() - LOST_MS;
  for (const [left, world, said] of [
    // A coin from while the house was away, and somebody who waited with a stake that the page doesn't have.
    [{ down: { app: OLD, at: oldest - 4_000_000 } }, { ...gone, oldest }, [{ job: `lost of ${OLD}`, from: oldest - 4_000_000, until: oldest }, { job: `seats of ${OLD}` }]],
    [{ down: { app: OLD, at } }, { ...gone, oldest }, [{ job: `seats of ${OLD}` }]],
    [{ app: OLD, down: undefined }, { ...gone, oldest }, [{ job: `lost of ${OLD}`, from: 1, until: oldest }, { job: `seats of ${OLD}` }]],
    [{ down: { app: OLD, at } }, gone, []],
    // It began after the oldest that the session still has.
    [{ down: { app: OLD, at, since: oldest + 3000 } }, { ...gone, oldest }, []],
    [{ down: { app: OLD, at, since: oldest - 3000 } }, { ...gone, oldest }, [{ job: `seats of ${OLD}` }]],
  ] as const) {
    const it = await house(t, left, world as World);
    await turn(LOST_MS);
    for (let i = 0; i < 30; i++) await turn();
    assert.deepEqual([it.reports, it.saved().old.length], [said.map((one) => ({ kind: "unseen", ...one })), said.length ? 1 : 0]);
  }
});

test("a contract that refuses to give a stake back hides no gap", async (t) => {
  const turn = clock(t);
  const seats = [{ player: address(2), heads: true, stake: 5n * TOKEN }];
  const it = await house(t, { down: { app: OLD, at: Date.now() - LOST_MS } }, { ...calm, isOld: true, isOpen: false, isOlder: true, seats, oldest: Date.now() - 5_000_000 });
  for (let i = 0; i < 20; i++) await turn(3_600_000);
  assert.deepEqual(it.reports.filter(({ kind }) => kind !== "retrying"), [{ kind: "unseen", job: `seats of ${OLD}` }, { kind: "left", job: `seats of ${OLD}`, left: [{ player: names(2)[0], stake: 5, side: "heads" }] }]);
});

test("a contract that the house watched from its beginning has no gap", async (t) => {
  const turn = clock(t);
  const fresh = { app: undefined, down: undefined }, recent = [{ player: { address: address(4) }, at: ago(5000) }];
  // The first look ends at other apps' events, or it finds that coins went up here before.
  for (const [world, said] of [[{}, []], [{ recent }, [{ kind: "cut", job: `lost of ${APP}` }]]] as const) {
    const it = await house(t, fresh, { ...calm, pages: 30, ...world } as World);
    assert.deepEqual([it.reports, it.saved().down.isUnseen], [said, said.length ? true : undefined]);
  }
  // No look went well before it was replaced, and the session let go of what was before it.
  const since = Date.now() - LOST_MS;
  const it = await house(t, { down: { app: OLD, at: 0, since } }, { ...calm, isOld: true, isOpen: false, sat: [], oldest: since - 60_000, runs: true });
  await turn(LOST_MS);
  for (let i = 0; i < 30; i++) await turn();
  assert.deepEqual([it.reports, it.saved().old], [[], []]);
});

test("a contract whose list of events the house didn't look through to the end is kept once it is replaced", async (t) => {
  const turn = clock(t);
  const world: World = { ...calm, tossed: [{ player: { address: address(3) }, at: ago(9_000_000) }], up: [3], pages: 30, isOld: true, runs: true };
  const own = await house(t, {}, { ...world, isOld: false });
  assert.deepEqual([own.calls, own.reports, own.saved().down.isUnseen], [[], [{ kind: "cut", job: `lost of ${APP}` }], true]);
  const { down } = own.saved();
  const it = await house(t, { down: { ...down, app: OLD } }, { ...world, isOpen: false });
  for (let i = 0; i < 30; i++) await turn();
  assert.equal(it.saved().old.length, 1);
  // One that an older house left without a mark is looked through as far back as the list goes.
  const old = await house(t, { old: [{ app: OLD, at: 0 }] }, world);
  assert.ok(old.calls.includes("give back 3 of the old one"), String(old.calls));
});

test("a coin that can't be read holds up no other, and is looked at again", async (t) => {
  const tossed = [3, 4].map((player) => ({ player: { address: address(player) }, at: ago(LOST_MS + 5000) }));
  const it = await house(t, {}, { ...calm, tossed, up: [3, 4], unread: 3, runs: true });
  assert.deepEqual([it.calls, it.reports.map(({ job, why }) => [job, why]), it.saved().down.up], [["give back 4"], [["lost", "no such method"]], names(3, 4)]);
});

test("a coin that stays in the air is given back also once the session has let go of its events", async (t) => {
  const tossed = [{ player: { address: address(3) }, at: ago(9_000_000) }, { player: { address: address(4) }, at: ago(9_000_000) }];
  // The hour of the first runs, and the second has landed.
  const world: World = { ...calm, tossed, up: [3], answers: { 3: 1 }, hours: { 3: Date.now() + 1_000_000 }, isForgotten: true, runs: true };
  const down = { app: APP, at: Date.now() - LOST_MS - 60_000, up: names(3, 4) };
  const waits = await house(t, { down }, world);
  assert.deepEqual([waits.calls, waits.reports, waits.saved().down.up], [[], [], names(3)]);
  assert.ok(waits.saved().down.at > down.at);
  const over = await house(t, waits.saved(), { ...world, hours: { 3: Date.now() - LOST_MS - 5000 } });
  assert.deepEqual([over.calls, over.reports], [["give back 3"], []]);
  assert.deepEqual((await house(t, over.saved(), { ...world, up: [] })).saved().down.up, []);
});

/** Lets the house's clocks run, by a clock of ours. */
function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const set = bothClocks(t);
  return Object.assign(async (ms = 5000) => {
    t.mock.timers.tick(ms);
    for (let turns = 0; turns < 60; turns++) await new Promise(setImmediate);
  }, { set });
}

test("a coin that the session's list of events shows late is given back all the same", async (t) => {
  const turn = clock(t);
  const world: World = { ...calm, tossed: [{ player: { address: address(3) }, at: ago(LOST_MS + 5000) }], up: [3], behind: 2 * LOST_MS, runs: true };
  const it = await house(t, {}, world);
  await turn();
  assert.deepEqual([it.calls, it.reports.map(({ job, why }) => [job, why])], [[], Array(2).fill(["lost", "The session's list of events is behind"])]);
  world.behind = 0;
  await turn();
  assert.deepEqual(it.calls, ["give back 3"]);
});

test("a contract that gives no stakes back is asked ever less often, and then left until the next start", async (t) => {
  const turn = clock(t);
  const world: World = { ...calm, isOpen: false, isOld: true, isOlder: true, seats: [{ player: address(2), heads: true, stake: 5n * TOKEN }] };
  const it = await house(t, { app: OLD, down: undefined }, world);
  const asked = () => it.calls.filter((call) => call.startsWith("leave")).length;
  assert.equal(asked(), 1, "a file that names only the contract that may take the tokens is enough");
  for (let i = 0; i < 12; i++) await turn();
  assert.equal(asked(), 4, "after 5, 15 and 35 seconds");
  assert.deepEqual([...it.wrong], [`seats of ${OLD}`], "also between two tries that failed");
  for (let i = 0; i < 24; i++) await turn(3_600_000);
  assert.deepEqual([asked(), it.reports.filter(({ kind }) => kind === "left")], [12, [{ kind: "left", job: `seats of ${OLD}`, left: [{ player: names(2)[0], stake: 5, side: "heads" }] }]]);
  assert.deepEqual(it.saved().old.map((one: { app: string }) => one.app), [OLD]);
  // A session that is away refuses nothing.
  const away = await house(t, { app: OLD, down: undefined }, { ...world, isOlder: false, why: "crowded" });
  for (let i = 0; i < 12; i++) await turn();
  assert.equal(away.calls.length, 13);
});

test("a contract that takes a stake back and refuses the next one is asked again soon", async (t) => {
  const turn = clock(t);
  const seats = [{ player: address(2), heads: true, stake: 5n * TOKEN }];
  // As long as the list is behind, somebody may still show up there.
  const world: World = { ...calm, isOpen: false, isOlder: true, seats, behind: 3_600_000 };
  const it = await house(t, {}, world);
  for (let i = 0; i < 7; i++) await turn();
  Object.assign(world, { isOlder: false, seats: [] });
  for (let i = 0; i < 9; i++) await turn();
  assert.equal(it.calls.length, 4);
  Object.assign(world, { isOlder: true, seats });
  await turn(LOST_MS);
  assert.equal(it.calls.length, 5);
  await turn();
  assert.equal(it.calls.length, 6);
});

test("a stake of any size comes back from a contract that went home while the session's list of events was behind", async (t) => {
  const turn = clock(t);
  for (const [first, behind] of [[2 * LOST_MS, 2 * LOST_MS], [2 * LOST_MS, LOST_MS - 1000]] as const) {
    const world: World = { ...calm, isOld: true, isOpen: false, seats: [{ player: address(2), heads: false, stake: 7n * TOKEN }], sat: [], behind: first, runs: true };
    const it = await house(t, { down: { app: OLD, at: Date.now() - LOST_MS } }, world);
    // The clocks may differ, so a list that goes until just after it went home may lack somebody.
    world.behind = behind;
    await turn(LOST_MS);
    assert.deepEqual([it.calls, it.saved().old.length], [[], 1]);
    Object.assign(world, { behind: 0, sat: [7n * TOKEN] });
    await turn(LOST_MS);
    assert.deepEqual(it.calls, ["leave tails 7 of the old one"]);
  }
});

test("a coin that went up just before its contract went home is not forgotten", async (t) => {
  const turn = clock(t);
  // By the session's clock, which may be ahead.
  const tossed = [{ player: { address: address(3) }, at: ago(-1500) }];
  const it = await house(t, { down: { app: OLD, at: Date.now() - LOST_MS } }, { ...calm, isOld: true, isOpen: false, tossed, up: [3], runs: true });
  await turn(LOST_MS - 2000);
  await turn();
  assert.deepEqual([it.calls, it.saved().old.length], [[], 1]);
  await turn();
  assert.deepEqual(it.calls, ["give back 3 of the old one"]);
});

test("coins and stakes that the house knows of don't wait for the session's list of events", async (t) => {
  const down = { app: APP, at: Date.now() - LOST_MS - 60_000, up: names(3) };
  const tossed = [{ player: { address: address(3) }, at: ago(LOST_MS + 9000) }], seats = [{ player: address(2), heads: true, stake: 5n * TOKEN }];
  const it = await house(t, { down }, { ...calm, tossed, up: [3], seats, isOpen: false, isMute: true, runs: true });
  assert.deepEqual([it.calls.sort(), it.saved().down], [["give back 3", "leave heads 5"], down]);
  assert.deepEqual(it.reports.map(({ job, why }) => [job, why]).sort(), [["lost", "no list"], ["seats", "no list"]]);
});

test("a coin at a contract that the file names only as the last one is given back, however long ago it went up", async (t) => {
  const tossed = [{ player: { address: address(3) }, at: ago(9_000_000) }];
  const it = await house(t, { app: OLD, down: undefined }, { ...calm, tossed, up: [3], pages: 30, isOld: true, runs: true });
  assert.ok(it.calls.includes("give back 3 of the old one"), String(it.calls));
  assert.deepEqual([it.reports, it.saved().old.map((one: { app: string }) => one.app)], [[], [OLD]]);
});

// Also if only the call for it would tell the contract that the session is there.
for (const [why, more] of [["is lost", {}], ["is still in the air", { isOpen: false, answers: { 3: 1 }, hours: { 3: Date.now() + 400_000_000 }, due: Date.now() - 13_000 }]] as const) {
  test(`a coin that ${why} and that its contract refuses to give back is asked for ever less often, and then left until the next start`, async (t) => {
    const turn = clock(t);
    const world: World = { ...calm, tossed: [{ player: { address: address(3) }, at: ago(LOST_MS + 5000) }], up: [3], isOlder: true, ...more };
    const it = await house(t, { down: { app: APP, at: Date.now() - LOST_MS - 60_000, up: names(3) } }, world);
    const asked = () => it.calls.filter((call) => call === "give back 3").length;
    assert.equal(asked(), 1);
    for (let i = 0; i < 12; i++) await turn();
    assert.equal(asked(), 4, "after 5, 15 and 35 seconds");
    assert.ok(it.wrong.has("lost"), "also between two tries that failed");
    for (let i = 0; i < 24; i++) await turn(3_600_000);
    assert.deepEqual([asked(), it.reports.filter(({ kind }) => kind === "left")], [12, [{ kind: "left", job: `lost of ${APP}`, player: names(3)[0] }]]);
    assert.deepEqual([it.saved().down.up, it.wrong.has("lost")], [names(3), false]);
    // It landed after all, and says nothing of the next one.
    world.up = [];
    await turn();
    assert.deepEqual(it.saved().down.up, []);
    Object.assign(world, { tossed: [{ player: { address: address(3) }, at: ago(0) }], up: [3], answers: {} });
    await turn(LOST_MS);
    await turn();
    assert.ok(asked() > 12, String(asked()));
  });
}

for (const [why, first, then] of [["answers no more", {}, { isMute: true }], ["breaks off", { isTorn: true }, { sat: [] }]] as const) {
  test(`what the house read once it knows until that is settled, also if the session's list of events ${why}`, async (t) => {
    const turn = clock(t);
    const seats = [{ player: address(2), heads: false, stake: 7n * TOKEN }], tossed = [{ player: { address: address(3) }, at: ago(0) }];
    // The first call for the stake is lost, and the coin may still land.
    const world: World = { ...calm, seats, sat: [7n * TOKEN], tossed, up: [3], isOpen: false, ...first };
    const it = await house(t, {}, world);
    assert.deepEqual(it.calls, ["leave tails 7"]);
    Object.assign(world, { runs: true, ...then });
    await turn();
    assert.deepEqual(it.calls, Array(2).fill("leave tails 7"));
    await turn(LOST_MS);
    await turn();
    assert.ok(it.calls.includes("give back 3"), String(it.calls));
  });
}

test("while a contract that was replaced is still open, it is played on as before", async (t) => {
  const seat = (player: number, heads: boolean) => ({ player: address(player), heads, stake: 5n * TOKEN });
  const world: World = { ...calm, isOld: true, seats: [seat(1, true), seat(2, false)], count: { flips: 5n, sent: 3n, saved: BigInt(Date.now() - 70_000) } };
  const it = await house(t, { down: { app: OLD, at: 5 } }, world);
  assert.ok(it.calls.includes("save of the old one") && it.calls.includes("meet 5 of the old one"), String(it.calls));
});

test("a contract that was replaced is looked after until nobody has a stake there", async (t) => {
  const turn = clock(t);
  // Two in the air: the operator never answered one, and the hour of the other runs while the contract's timer is silent. And somebody waits.
  const tossed = [{ player: { address: address(1) }, at: ago(LOST_MS + 9000) }, { player: { address: address(3) }, at: ago(9_000_000) }];
  const world: World = { ...calm, tossed, up: [1, 3], seats: [{ player: address(2), heads: true, stake: 5n * TOKEN }], sat: [5n * TOKEN], runs: true, isOld: true,
    answers: { 3: 1 }, hours: { 3: Date.now() + 3_000_000 }, due: Date.now() - 13_000 };
  const down = { app: OLD, at: Date.now() - LOST_MS - 60_000, up: names(3) };
  const it = await house(t, { down }, world);
  assert.deepEqual([it.calls.sort(), it.reports], [["give back 1 of the old one", "save of the old one"], []]);
  assert.deepEqual([it.saved().down.app, it.saved().old.map((one: typeof down) => [one.app, one.up])], [APP, [[OLD, names(3, 1)]]]);
  // It goes home with both still in the air, and whoever waits gets their stake back.
  world.isOpen = false;
  await turn();
  assert.ok(it.calls.includes("leave heads 5 of the old one"));
  world.up = [];
  // Somebody's seat that the session tells of late.
  world.sat!.push(7n * TOKEN);
  world.seats!.push({ player: address(4), heads: false, stake: 7n * TOKEN });
  await turn();
  assert.equal(it.saved().old.length, 1);
  await turn(LOST_MS);
  for (let i = 0; i < 3; i++) await turn();
  assert.ok(it.calls.includes("leave tails 7 of the old one"));
  assert.deepEqual([it.saved().old, it.reports], [[], []]);
  // What is over holds up no sign of life.
  const lives = it.lives();
  await turn();
  await turn();
  assert.deepEqual([it.lives() - lives, [...it.wrong]], [2, []]);
  // One that is back is the house's own again, with the coins that it knew.
  const back = await house(t, { down: { app: OLD, at: 5 }, old: [{ ...down, app: APP }] }, { ...calm, tossed, up: [3], isForgotten: true, runs: true });
  assert.ok(back.calls.includes("give back 3"));
  assert.deepEqual([back.saved().down.app, back.saved().old.map((one: typeof down) => one.app)], [APP, [OLD]]);
});

test("Stellar gets the last flips once nobody plays", async (t) => {
  const count = { flips: 5n, sent: 3n, saved: BigInt(Date.now() - 70_000) };
  assert.deepEqual((await house(t, {}, { ...calm, count })).calls, ["save"]);
  assert.deepEqual((await house(t, {}, { ...calm, count: { ...count, sent: 5n } })).calls, []);
  assert.deepEqual((await house(t, {}, { ...calm, count: { ...count, saved: BigInt(Date.now()) } })).calls, []);
  assert.deepEqual((await house(t, {}, { ...calm, count, isOpen: false })).calls, []);
});

test("a coin from before this program, whose count it can't read, is reported once, and still sends Stellar the last flips", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  bothClocks(t);
  // The flips, the heads, the XLM, and when and with how many Stellar was told, without the hash.
  const world: World = { ...calm, count: new Uint8Array([1, 5, 3, 9, 7, 3]) }, old = await house(t, {}, world);
  for (let i = 0; i < 16; i++) {
    t.mock.timers.tick(5000);
    for (let turns = 0; turns < 30; turns++) await new Promise(setImmediate);
  }
  assert.deepEqual([old.asks(), old.reports.filter(({ job, why }) => job === "count" && why?.includes("decode")).length, old.calls], [1, 1, ["save", "save"]], "once a minute, as it can't know whether there are any");
  assert.deepEqual([...old.wrong], ["count"], "also between two tries that failed");
  world.runs = true;
  for (let i = 0; i < 14; i++) {
    t.mock.timers.tick(5000);
    for (let turns = 0; turns < 30; turns++) await new Promise(setImmediate);
  }
  assert.deepEqual([...old.wrong], []);
});

test("a coin that went home, or a session that is about to end or has no room, gets nothing for its bank, and that's no trouble", async (t) => {
  for (const world of [{ isOpen: false }, { says: { closing: true } }, { says: { full: true } }]) {
    const { calls, wrong } = await house(t, {}, { banked: 0n, held: PURSE, ...world });
    assert.deepEqual([calls, [...wrong]], [[], []]);
  }
});

test("a clock that was a day ahead and is set right puts off no stake that comes back, nor the count that Stellar gets", async (t) => {
  const DAY = 86_400_000, turn = clock(t);
  turn.set(DAY);
  const world: World = { ...calm, isOpen: false, isOld: true, isOlder: true, seats: [{ player: address(2), heads: true, stake: 5n * TOKEN }] };
  const it = await house(t, { app: OLD, down: undefined }, world);
  const asked = () => it.calls.filter((call) => call.startsWith("leave")).length;
  assert.equal(asked(), 1);
  turn.set(-DAY);
  Object.assign(world, { isOlder: false, runs: true });
  await turn();
  assert.equal(asked(), 2);
  const counts: World = { ...calm, count: new Uint8Array([1, 5, 3, 9, 7, 3]), runs: true };
  turn.set(DAY);
  const old = await house(t, {}, counts);
  for (let i = 0; i < 3; i++) await turn();
  const sent = old.calls.length;
  turn.set(-DAY);
  for (let i = 0; i < 16; i++) await turn();
  assert.ok(sent && old.calls.length > sent, `${sent} and ${old.calls.length}`);
});

test("a coin that was in the air while the clock was ahead is still given back once the clock is set right, also after a restart", async (t) => {
  const HOUR = 3_600_000, turn = clock(t), name = toBase58(address(3));
  const inAir = (ms: number): World => ({ ...calm, tossed: [{ player: { address: address(3) }, at: ago(ms) }], up: [3], runs: true });
  /** The coin is not given back before it's lost, then is, and is left once it has landed. */
  const ends = async (it: Awaited<ReturnType<typeof house>>, world: World) => {
    await turn();
    assert.deepEqual(it.saved().down.up, [name]);
    const early = it.calls.length;
    for (let ms = 0; ms < LOST_MS + 10_000; ms += 5000) await turn();
    assert.ok(it.calls.length > early && it.calls.every((call) => call === "give back 3"), `${early} and ${it.calls.join()}`);
    world.up = [];
    for (let i = 0; i < 3; i++) await turn();
    assert.deepEqual(it.saved().down.up, []);
  };
  turn.set(HOUR);
  const world = { ...inAir(HOUR + 5000), behind: HOUR };
  const it = await house(t, {}, world);
  await turn();
  const { down } = it.saved();
  turn.set(-HOUR);
  world.behind = 0;
  await ends(it, world);
  const again = inAir(5000);
  await ends(await house(t, { down: { ...down, at: Date.now() } }, again), again);
});
