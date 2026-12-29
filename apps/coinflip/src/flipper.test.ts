import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type Flyby, NoAnswer, NoTokens, secretHash, TOKEN, TooFewTokens } from "@flyby/sdk";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { Secrets } from "../../secrets.ts";
import { landing } from "./coin.ts";
import { Coinflip, coinflip } from "./coinflip.ts";
import { type Flip, Flipper, hex, isHeads, LandEvent, link } from "./flipper.ts";
import { notes } from "./sounds.ts";
import { fromLink, linkTo, LOST_MS } from "./stakes.ts";

import { localStorage } from "../../pretend.ts";
const bytes = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const [APP, RANDOM] = [bytes(7), bytes(8)];

type Kind = "land" | "count" | "other";
interface Told { kind: Kind; event: object }
/** As the engine reads its past, newest first: it looks through a thousand events for one answer, and gives 200 at most. So an
 * answer can be empty and not the last. */
function engine(log: Told[]) {
  const asked = { times: 0 };
  const getEvents = async ({ filters, cursor }: { filters: { kind: Kind }[]; cursor?: string }) => {
    asked.times++;
    const events: object[] = [];
    let at = Number(cursor ?? 0);
    for (const end = at + 1000; at < Math.min(end, log.length) && events.length < 200; at++) {
      if (filters.some(({ kind }) => kind === log[at]!.kind)) events.push({ event: log[at], blockHeight: BigInt(log.length - at) });
    }
    return { events, nextCursor: at < log.length ? String(at) : null };
  };
  return { asked, getEvents };
}
/** The events of this kind are told apart by that alone. */
function telling(t: TestContext, of: object, kind: Kind) {
  t.mock.method(of as typeof LandEvent, "filter", () => ({ kind }) as never);
  t.mock.method(of as typeof LandEvent, "decode", ((e: unknown) => ((e as Told).kind === kind ? (e as Told).event : null)) as never);
}
const foreign = (many: number): Told[] => Array.from({ length: many }, () => ({ kind: "other", event: {} }));

/** This player's flip, and a session with these events. */
async function flipped(t: TestContext, { since = [] as Told[], value = bytes(5) as Uint8Array } = {}) {
  const log: Told[] = [...since], home: { state?: Uint8Array } = {};
  const { asked, getEvents } = engine(log);
  const flyby = {
    status: { tokens: [{ engine: toBase58(bytes(6)) }], random: toBase58(RANDOM), port: "P" },
    wallet: () => ({ account: { address: bytes(9) } }),
    client: { getEvents },
    record: async () => home.state && { state: home.state },
  } as unknown as Flyby;
  telling(t, LandEvent, "land");
  telling(t, coinflip.v0_1.CountEvent, "count");
  const me = new Flipper(flyby, { app: toBase58(APP), home: "C1" });
  const flip: Flip = { player: { address: me.address, hash: bytes(1) }, rival: null, heads: true, stake: TOKEN, at: 0n, tag: 77n };
  t.mock.method(Secrets.prototype, "check", (async (tag: bigint, hash: string) => (tag === 77n && hash === hex(bytes(1)) ? { is: "same", number: value } : undefined)) as never);
  return { me, flip, value, asked, log, home, heads: isHeads(value), sent: { heads: true, stake: TOKEN, hash: hex(bytes(1)) } };
}

test("a flip holds only with its own side, its stake and the hash that was sent, whoever tossed it", async (t) => {
  for (const value of [bytes(5), bytes(200)]) {
    const { me, flip, heads, sent } = await flipped(t, { value });
    const is = async (its: Partial<Flip> = {}, more: object = {}, up = heads) => (await me.proof({ flip: { ...flip, ...its }, heads: up }, { ...sent, ...more })).is;
    assert.equal(await is(), "same");
    const rival = { address: bytes(10), hash: bytes(2) };
    assert.deepEqual([await is({ player: rival, rival: flip.player }, { heads: false }), await is({ player: rival, rival: flip.player })], ["same", "wrong"]);
    assert.deepEqual([await is({}, {}, !heads), await is({ heads: false }), await is({ stake: 25n * TOKEN }), await is({ player: { ...flip.player, hash: bytes(3) } })], Array(4).fill("wrong"));
    await assert.rejects(is({ tag: 78n }), /has no number for this flip/);
  }
});

test("a stake is noted with the hash of a secret that this browser keeps, before anything is sent", async (t) => {
  const { me } = await flipped(t);
  const calls: unknown[] = [];
  Object.assign(me, { wallet: { executeAndWait: async ({ invocation }: { invocation: object }) => { calls.push(invocation); return { receipt: { blockHeight: 1n } }; } }, changed() {} });
  t.mock.method(Coinflip.v0_1.flip, "invocation", ((_app: unknown, _gas: unknown, { hash, ...rest }: { hash: Uint8Array }) => ({ hash: hex(hash), ...rest })) as never);
  const sent = await me.note(false, 5n * TOKEN);
  const { secret } = JSON.parse(localStorage.getItem(`coinflip-secret-${sent.hash}`)!) as { secret: string };
  assert.equal(hex(await secretHash(Buffer.from(secret, "hex"))), sent.hash);
  assert.deepEqual(calls, []);
  await me.flip(sent, true);
  assert.deepEqual(calls, [{ hash: sent.hash, heads: false, stake: 5n * TOKEN, waits: true }]);
});

test("the end of a coin is asked for only once the contract would see to it", async (t) => {
  const { me, flip } = await flipped(t);
  const calls: number[] = [];
  Object.assign(me, { wallet: { executeAndWait: async () => { calls.push(now); return { receipt: { blockHeight: 1n } }; } }, changed() {} });
  t.mock.method(Coinflip.v0_1.giveBack, "invocation", () => ({}) as never);
  let now = 1_000_000, answer: { value: Uint8Array; at: bigint } | null = null;
  t.mock.method(Date, "now", () => now);
  t.mock.method(FlybyRandom.v0_1.sealed, "view", (async () => ({ value: { answer } })) as never);
  const at = BigInt(now) * 1_000_000n, began = now;
  const tries = async (after: number) => { now = began + after; await me.giveBack({ ...flip, at }); return calls.length; };
  assert.deepEqual([await tries(LOST_MS), await tries(LOST_MS + 1500)], [0, 1]);
  // Once the operator has given its part the player gets an hour to open the secret, and the contract sees to the rest.
  let ends: bigint | null = null;
  t.mock.method(Coinflip.v0_1.ends, "view", (async () => ({ value: ends })) as never);
  answer = { value: bytes(1), at: BigInt(began + 5000) };
  assert.deepEqual([await tries(LOST_MS + 5000), await tries(LOST_MS + 6500)], [1, 2]);
  // Unless its timer doesn't come.
  const over = 65 * LOST_MS;
  ends = BigInt(began + over) * 1_000_000n;
  assert.deepEqual([await tries(10 * LOST_MS), await tries(over + LOST_MS), await tries(over + LOST_MS + 1500)], [2, 2, 3]);
});

test("the hash of a flip is the one that the contract makes", () => {
  const flip: Flip = { player: { address: bytes(1), hash: bytes(2) }, rival: { address: bytes(3), hash: bytes(4) }, stake: 250_000_000n, heads: true, at: 5n, tag: 6n };
  assert.equal(hex(link(bytes(7), flip, bytes(8))), "3e630eda686b808432a17c4cee950cde84e0e1b2cfacaa5b6a3265b19b15c16a");
  assert.equal(hex(link(bytes(7), { ...flip, rival: null, heads: false }, bytes(8))), "26a4c09b8d22f1e0d631926bfdb4e1cb21770b48f4a10de03091b7442c0535be");
});

test("a flip is found in the hash that Stellar has, and one that was told otherwise is not", async (t) => {
  const { me, flip, log, home, value } = await flipped(t);
  const all = Array.from({ length: 5 }, (_, i) => ({ flip: i === 1 ? flip : { ...flip, player: { address: bytes(20 + i), hash: bytes(i) }, at: BigInt(i + 1) }, number: BigInt(i + 1), value: i === 1 ? value : bytes(i) }));
  const hashes = [bytes(0) as Uint8Array];
  for (const one of all) hashes.push(link(hashes.at(-1)!, one.flip, one.value));
  const told = (change = {}) => [...all].reverse().map((one): Told => ({ kind: "count", event: { fields: { ...one, before: hashes[Number(one.number) - 1], ...(one.number === 3n && change) } } }));
  const kept = (flips: number, hash = hashes[flips]!) => new Uint8Array([...new Uint8Array(new BigUint64Array([0n]).buffer).with(7, flips), ...new Uint8Array(24), ...hash]);
  const check = () => me.onStellar({ flip }, hex(value));
  log.unshift(...told());
  await assert.rejects(check(), /has gone back to Stellar/);
  home.state = new Uint8Array();
  assert.equal(await check(), undefined, "no flip is there yet");
  home.state = kept(1);
  assert.equal(await check(), undefined, "it was told of the one before");
  // Those that landed since Stellar was told are left out.
  for (const flips of [2, 4, 5]) {
    home.state = kept(flips);
    assert.deepEqual(await check(), { number: 2n, flips: BigInt(flips), hash: hex(hashes[flips]!), isRight: true });
  }
  assert.equal((await me.onStellar({ flip }, hex(bytes(1))))?.isRight, false, "another number than the proof's");
  // The same flips, but told with other numbers.
  log.splice(0, 5, ...told().map((one, i) => ({ ...one, event: { fields: { ...(one as { event: { fields: object } }).event.fields, number: [5n, 5n, 4n, 3n, 1n][i] } } }) as Told));
  assert.deepEqual(await check(), { number: 3n, flips: 5n, hash: hex(hashes[5]!), isRight: false });
  log.splice(0, 5, ...told());
  home.state = kept(5, bytes(9));
  assert.equal((await check())?.isRight, false);
  home.state = kept(5);
  log.splice(0, 5);
  await assert.rejects(check(), /isn't among the last flips that were counted/);
});

test("a flip that Stellar was told of in another way does not check out, whatever was changed", async (t) => {
  const { me, flip, log, home, value } = await flipped(t);
  const stranger = { address: bytes(10), hash: bytes(2) };
  const tell = (told: Flip, it: Uint8Array = value) => {
    log.splice(0, log.length, { kind: "count", event: { fields: { flip: told, number: 1n, value: it, before: bytes(0) } } });
    home.state = new Uint8Array([...new Uint8Array(7), 1, ...new Uint8Array(24), ...link(bytes(0), told, it)]);
    return me.onStellar({ flip }, hex(value));
  };
  assert.equal((await tell(flip))?.isRight, true);
  const changes: Partial<Flip>[] = [{ tag: 78n }, { player: { ...flip.player, hash: bytes(3) } }, { rival: stranger }, { stake: 9n * TOKEN }, { heads: false }];
  for (const change of changes) assert.equal((await tell({ ...flip, ...change }))?.isRight, false, Object.keys(change)[0]);
  assert.equal((await tell(flip, bytes(9)))?.isRight, false, "value");
});

test("a flip is found in Stellar's hash also over several pages of events", async (t) => {
  const { me, flip, log, home, value, asked } = await flipped(t);
  for (const many of [201, 450]) {
    let hash = bytes(0) as Uint8Array;
    const all: Told[] = [];
    for (let i = 1; i <= many; i++) {
      const one = i === 1 ? flip : { ...flip, player: { address: bytes(20), hash: bytes(i % 250) }, at: BigInt(i) }, its = i === 1 ? value : bytes(i % 250);
      all.unshift({ kind: "count", event: { fields: { flip: one, number: BigInt(i), value: its, before: hash } } });
      hash = link(hash, one, its);
    }
    log.splice(0, log.length, ...all);
    const count = new Uint8Array(32);
    new DataView(count.buffer).setBigUint64(0, BigInt(many));
    home.state = new Uint8Array([...count, ...hash]);
    asked.times = 0;
    assert.deepEqual(await me.onStellar({ flip }, hex(value)), { number: 1n, flips: BigInt(many), hash: hex(hash), isRight: true });
    assert.equal(asked.times, Math.ceil(many / 200));
    const [newest] = log.splice(0, 1);
    assert.deepEqual(await me.onStellar({ flip }, hex(value)), { number: 1n, flips: BigInt(many) }, "the newest is not here yet");
    log.unshift(newest!);
    log.splice(199, 1);
    assert.equal((await me.onStellar({ flip }, hex(value)))?.isRight, false, "one that is left out shows");
  }
});

/** The landing of a coin that went up at this second, by default a stranger's. */
const landingOf = (hash: number, at: number, player = 11, rival?: number): Told => ({ kind: "land", event: { fields: { heads: true, won: true, flip: {
  player: { address: bytes(player), hash: bytes(hash) }, rival: rival ? { address: bytes(rival), hash: bytes(1) } : null, heads: true, stake: TOKEN, at: BigInt(at) * 1_000_000_000n, tag: 0n,
} } } });
const sentAt = (block: number, hash = 1) => ({ heads: true, stake: TOKEN, hash: hex(bytes(hash)), block, since: 0 });

test("whoever returns is told how their flip ended, however many landed since", async (t) => {
  const many = Array.from({ length: 450 }, () => landingOf(3, 5000));
  // The player is 9. A stranger has used the same hash since, which anyone can read.
  const log = [landingOf(1, 6000), ...many, ...foreign(1000), landingOf(1, 1000, 9), ...many, ...foreign(5000)];
  const { me, asked } = await flipped(t, { since: log });
  assert.deepEqual((await me.landed(sentAt(5400)))?.flip.player.address, bytes(9));
  assert.ok(asked.times >= 4);
  assert.equal(await me.landed(sentAt(0, 2)), undefined);
  // No further than to the block that it was sent in.
  asked.times = 0;
  assert.equal(await me.landed(sentAt(log.length - 100)), undefined);
  assert.equal(asked.times, 1);
});

test("a flip that isn't found is called too old only if it can be from before the oldest block there is", async (t) => {
  const { me } = await flipped(t);
  let oldest = 1n;
  Object.assign((me as unknown as { flyby: Flyby }).flyby.client, {
    getEvents: async () => ({ events: [], nextCursor: null, oldestIndexedBlockHeight: oldest }),
    getBlockByHeight: async () => ({ blockTimepoint: 2_000_000_000_000n }),
  });
  const flipAt = (at: bigint) => ({ player: { address: bytes(11), hash: bytes(1) }, rival: null, heads: true, stake: TOKEN, at, tag: 0n });
  const isOld = async (one: Parameters<typeof me.landed>[0]) => {
    let is = false;
    await me.landed(one, undefined, () => { is = true; });
    return is;
  };
  assert.equal(await isOld(sentAt(0)), false);
  oldest = 50n;
  assert.deepEqual([await isOld(sentAt(49)), await isOld(sentAt(50)), await isOld(flipAt(1_999_000_000_000n)), await isOld(flipAt(2_000_000_000_000n))], [true, false, true, false]);
});

test("a flip that is known is found by itself, not by its hash", async (t) => {
  const { me } = await flipped(t, { since: [landingOf(1, 3000, 11, 9), landingOf(1, 2000, 11, 9), landingOf(1, 1000, 11, 9)] });
  const flip = { player: { address: bytes(11), hash: bytes(1) }, rival: null, heads: true, stake: TOKEN, at: 2_000_000_000_000n, tag: 0n };
  assert.equal((await me.landed(flip))?.flip.at, flip.at);
  assert.equal(await me.landed({ ...flip, at: 2_500_000_000_000n }), undefined);
});

test("whoever has run out of session tokens gets more, and the call goes again only if it was not taken", async (t) => {
  const { me } = await flipped(t);
  for (const [why, sent] of [[new TooFewTokens("too few"), 2], [new NoTokens("none"), 1]] as const) {
    const done: string[] = [];
    Object.assign(me, {
      wallet: { executeAndWait: async () => { done.push("call"); if (done.length === 1) throw why; return { receipt: { blockHeight: 1n } }; } },
      flyby: { client: { getBalance: async () => ({ rawBalance: 0n }) }, faucet: async () => done.push("faucet") },
      changed() {},
    });
    const flip = me.flip(sentAt(0));
    await (sent === 2 ? flip : assert.rejects(flip, NoAnswer));
    assert.deepEqual(done, ["call", "faucet", "call"].slice(0, sent + 1));
  }
});

test("a stake at a coin that was replaced is found there, and forgotten once it is gone", async (t) => {
  const { me } = await flipped(t);
  const place = (app: number, player = 9) => `coinflip-sent-${toBase58(bytes(app))}-${toBase58(bytes(player))}`;
  const text = JSON.stringify({ ...sentAt(1), stake: String(5n * TOKEN) });
  // This coin's own, somebody else's, one of a session that is gone, and the older one's.
  for (const one of [place(7), place(20, 10), place(21), place(22)]) localStorage.setItem(one, text);
  let seats = [{ player: bytes(9), heads: false, stake: 5n * TOKEN }], isLost = false;
  const looks: number[] = [];
  const gone = new ThruputError("contractViewFailed", "no such contract", {} as never);
  let isFaulty = false;
  const getContractDeployment = async ({ address }: { address: Uint8Array }) => ({ deployment: address[0] === 22 ? {} : null });
  Object.assign((me as unknown as { flyby: Flyby }).flyby.client, { getContractDeployment });
  t.mock.method(Coinflip.v0_1.look, "view", (async ({ address }: { address: Uint8Array }) => {
    looks.push(address[0]!);
    if (address[0] !== 22 || isFaulty) throw gone;
    if (isLost) throw new Error("no answer");
    return { value: { seats }, stateBlockHeight: 1n };
  }) as never);
  // One read without an answer hides nothing for good.
  isLost = true;
  assert.equal(await me.older(), undefined);
  isLost = false;
  // Nor does a view of one that is there, which can fail with the same error as one of a contract that is gone.
  isFaulty = true;
  assert.equal(await me.older(), undefined);
  isFaulty = false;
  const found = (await me.older())?.seat;
  assert.deepEqual(found, { heads: false, stake: 5n * TOKEN, app: bytes(22) });
  // What is gone for sure is asked for once.
  assert.deepEqual(looks, [21, 22, 22, 22]);
  const left: unknown[] = [];
  t.mock.method(Coinflip.v0_1.leave, "invocation", ((app: Uint8Array) => left.push(app[0])) as never);
  Object.assign(me, { wallet: { executeAndWait: async () => ({ receipt: { blockHeight: 1n } }) }, changed() {} });
  await me.leave(found!);
  seats = [];
  assert.deepEqual([await me.older(), left], [undefined, [22]]);
  assert.deepEqual([place(7), place(20, 10), place(21), place(22)].map((one) => !!localStorage.getItem(one)), [true, true, true, false]);
});

test("a coin in the air at one that was replaced is kept until it lands there, and its end is told once", async (t) => {
  const { me } = await flipped(t);
  const log: Told[] = [];
  const asked: unknown[] = [];
  Object.assign((me as unknown as { flyby: Flyby }).flyby.client, engine(log));
  t.mock.method(LandEvent, "filter", ((of: { addresses: Uint8Array[] }) => (asked.push(of.addresses[0]![0]), { kind: "land" })) as never);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const place = `coinflip-sent-${toBase58(bytes(23))}-${toBase58(bytes(9))}`;
  localStorage.setItem(place, JSON.stringify({ ...sentAt(0), stake: String(TOKEN) }));
  const { event } = landingOf(1, 1000, 9) as { event: { fields: { flip: Flip } } };
  let { flip }: { flip?: Flip } = event.fields;
  t.mock.method(Coinflip.v0_1.look, "view", (async ({ address }: { address: Uint8Array }) => {
    if (address[0] !== 23) throw new Error("no answer");
    return { value: { seats: [], flip }, stateBlockHeight: 1n };
  }) as never);
  assert.equal((await me.older())?.flip, flip);
  // It is down, and the past events do not tell of it yet.
  flip = undefined;
  assert.ok((await me.older())?.flip);
  assert.ok(localStorage.getItem(place));
  log.push({ kind: "land", event });
  assert.equal((await me.older())?.landed?.heads, true);
  assert.deepEqual([asked, localStorage.getItem(place), await me.older()], [[23, 23], null, undefined]);
  // They asked for their stake back without hearing that somebody had come.
  localStorage.setItem(place, JSON.stringify({ ...sentAt(0), stake: String(TOKEN), left: true }));
  assert.equal((await me.older())?.landed?.heads, true);
  asked.length = 0;
  // One whose end is not found holds nothing up for long.
  localStorage.setItem(place, JSON.stringify({ ...sentAt(0), stake: String(TOKEN) }));
  log.length = 0;
  now += 5000;
  assert.deepEqual([await me.older(), localStorage.getItem(place)], [undefined, null]);
  // Nor one whose blocks are gone, and that is told.
  localStorage.setItem(place, JSON.stringify({ ...sentAt(0), stake: String(TOKEN) }));
  const { flyby } = me as unknown as { flyby: Flyby }, { getEvents } = flyby.client;
  Object.assign(flyby.client, { getEvents: async (asked: never) => ({ ...await getEvents(asked), oldestIndexedBlockHeight: 50n }) });
  assert.deepEqual([await me.older(), localStorage.getItem(place), await me.older()], [{ app: bytes(23), isOld: true }, null, undefined]);
  const back: unknown[] = [];
  t.mock.method(Coinflip.v0_1.giveBack, "invocation", ((app: Uint8Array) => back.push(app[0])) as never);
  Object.assign(me, { wallet: { executeAndWait: async () => ({ receipt: { blockHeight: 1n } }) }, changed() {} });
  t.mock.method(FlybyRandom.v0_1.sealed, "view", (async () => ({ value: { answer: null } })) as never);
  await me.giveBack(event.fields.flip, bytes(23));
  assert.deepEqual(back, [23]);
});

test("the first digit says the side", () => {
  assert.deepEqual([0, 127, 128, 255].map((first) => isHeads(bytes(first))), [true, true, false, false]);
});

test("a stake that waits is known to the next visit", async (t) => {
  const { me } = await flipped(t);
  const one = { heads: false, stake: 25n * TOKEN, hash: "ab", block: 7, since: 5 };
  me.sent = one;
  assert.deepEqual(me.sent, one);
  me.sent = undefined;
  assert.equal(me.sent, undefined);
});

test("the last flip can still be checked after a reload, but not at another version of the game", async (t) => {
  const { me, flip, heads, sent } = await flipped(t);
  const one = { flip, heads, won: heads, stake: flip.stake, ms: 210, sent: { ...sent, block: 1, since: 5 } };
  assert.equal(me.done, undefined);
  me.done = one;
  const kept = me.done!;
  assert.deepEqual(kept, one);
  assert.equal((await me.proof(kept, kept.sent!)).is, "same");
  // Another tab that did not send it knows less, and the next flip counts again.
  me.done = { ...one, sent: undefined };
  assert.deepEqual(me.done, one);
  const next = { ...one, flip: { ...flip, at: 9n }, sent: undefined };
  me.done = next;
  assert.equal(me.done!.flip.at, 9n);
  // One whose base58 begins with an x.
  const app = Array.from({ length: 65_536 }, (_, n) => new Uint8Array(32).with(0, n >> 8).with(1, n & 255)).find((app) => toBase58(app as ContractAddress).startsWith("x"));
  assert.ok(app);
  Object.assign(me, { app });
  me.done = one;
  assert.deepEqual(me.done, one);
  Object.assign(me, { app: bytes(12) });
  assert.equal(me.done, undefined);
  me.done = undefined;
});

test("a link picks a side and a stake, and nothing that isn't there to pick", () => {
  assert.deepEqual(fromLink(linkTo(false, 25n * TOKEN)), { heads: false, stake: 25n * TOKEN });
  for (const search of ["", "?side=edge&stake=7", "?stake=-5"]) assert.deepEqual(fromLink(search), { heads: true, stake: 5n * TOKEN });
});

test("a coin comes down on its side from any angle, and never turns back", () => {
  for (const heads of [true, false]) for (let from = 0; from < 40; from += 0.37) {
    const { to, angle } = landing(from, heads);
    assert.ok(Math.abs(Math.cos(to) - (heads ? 1 : -1)) < 1e-9);
    assert.ok(Math.abs(angle(0) - from) < 1e-9 && Math.abs(angle(1) - to) < 1e-9);
    for (let share = 0; share < 1; share += 0.05) assert.ok(angle(share + 0.05) > angle(share), `${from} at ${share}`);
  }
});

test("its sounds are short and quiet", () => {
  for (const sound of ["toss", "won", "lost", "back"] as const) for (const row of [1, 20]) {
    for (const { at, length, level } of notes(sound, { row })) assert.ok(at + length <= 1.2 && level <= 0.07, sound);
  }
});
