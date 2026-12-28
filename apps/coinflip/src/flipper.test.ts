import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type Flyby, NoAnswer, NotTaken, randomProver, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { landing } from "./coin.ts";
import { type Flip, Flipper, hex, isHeads, isSure, LandEvent, seedOf, tagOf } from "./flipper.ts";
import { notes } from "./sounds.ts";

const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => kept.set(key, value),
  removeItem: (key: string) => kept.delete(key),
} });
const bytes = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const [APP, RANDOM] = [bytes(7), bytes(8)];

type Kind = "ask" | "answer" | "land" | "other";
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

/** This player's flip as the session's events tell it, after which `since` came. */
async function flipped(t: TestContext, { isMet = false, others = {} as object, since = [] as Told[], between = [] as Told[] } = {}) {
  const { key, prove } = randomProver(bytes(5));
  const log: Told[] = [...since];
  const { asked, getEvents } = engine(log);
  const flyby = {
    status: { tokens: [{ engine: toBase58(bytes(6)) }], random: toBase58(RANDOM), port: "P" },
    wallet: () => ({ account: { address: bytes(9) } }),
    client: { getEvents },
  } as unknown as Flyby;
  const { flyby_engine } = await import("@flyby/sdk/bindings/flyby_random.ts");
  telling(t, flyby_engine.v0_1.RandomRequestEvent, "ask");
  telling(t, flyby_engine.v0_1.RandomEvent, "answer");
  telling(t, LandEvent, "land");
  t.mock.method(FlybyRandom.v0_1.key, "view", async () => ({ value: await key }));
  const me = new Flipper(flyby, { app: toBase58(APP) });
  const flip: Flip = {
    player: { address: me.address, seed: bytes(1) }, rival: isMet ? { address: bytes(10), seed: bytes(2) } : null, heads: true, stake: TOKEN, at: 0n,
  };
  const request = { app: APP, tag: tagOf(me.address), count: 3n, seed: seedOf(flip), ...others };
  const proof = await prove(request);
  const name = new TextEncoder().encode("flyby_random/val");
  const value = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...name, ...proof.point])));
  const { app, ...rest } = request;
  log.push(
    { kind: "answer", event: { topics: { app }, fields: { tag: rest.tag, count: 3n, proof, value } } }, ...between,
    { kind: "ask", event: { topics: { app }, fields: { ...rest, key: await key } } },
  );
  return { me, flip, value, asked, heads: isHeads(value), sent: hex(bytes(1)) };
}

test("a flip holds only with its own side and the seed that was sent", async (t) => {
  for (const isMet of [false, true]) {
    const { me, flip, heads, sent, value } = await flipped(t, { isMet });
    const proof = await me.proof({ flip, heads }, sent);
    assert.deepEqual([proof.isRight, proof.value, proof.asked], [true, hex(value), 1n]);
    assert.equal((await me.proof({ flip, heads: !heads }, sent)).isRight, false);
    assert.equal((await me.proof({ flip, heads }, hex(bytes(3)))).isRight, false);
  }
});

test("a number that was asked for with another seed is not taken for this flip", async (t) => {
  const { me, flip, heads, sent } = await flipped(t, { others: { seed: bytes(4) } });
  await assert.rejects(me.proof({ flip, heads }, sent), /Too many others/);
});

/** What other players' flips leave behind. */
const others = (many: number): Told[] => Array.from({ length: many }, (_, i) => ([
  { kind: "answer", event: { topics: { app: APP }, fields: { tag: 1n, count: BigInt(i) } } },
  { kind: "ask", event: { topics: { app: APP }, fields: { tag: 1n, count: BigInt(i), seed: bytes(6) } } },
] satisfies Told[])).flat();

test("a flip is checked behind hundreds of others and a thousand foreign numbers, and not for ever", async (t) => {
  const { me, flip, heads, sent, asked } = await flipped(t, { since: [...others(300), ...foreign(2500)], between: foreign(1000) });
  assert.equal((await me.proof({ flip, heads }, sent)).isRight, true);
  assert.ok(asked.times > 4);
  const far = await flipped(t, { since: foreign(30_000) });
  await assert.rejects(far.me.proof({ flip: far.flip, heads: far.heads }, sent), /Too many others/);
  assert.equal(far.asked.times, 20);
});

/** The landing of somebody's coin that went up at this second. */
const landingOf = (seed: number, at: number): Told => ({ kind: "land", event: { fields: {
  heads: true, flip: { player: { address: bytes(11), seed: bytes(seed) }, rival: null, heads: true, stake: TOKEN, at: BigInt(at) * 1_000_000_000n },
} } });

test("whoever returns is told how their flip ended, however many landed since", async (t) => {
  const many = Array.from({ length: 450 }, () => landingOf(3, 5000));
  const { me, asked } = await flipped(t, { since: [...many, ...foreign(1000), landingOf(1, 1000), ...many, ...foreign(5000)] });
  assert.deepEqual((await me.landed(hex(bytes(1)), 999_000))?.flip.player.seed, bytes(1));
  assert.ok(asked.times >= 4);
  assert.equal(await me.landed(hex(bytes(2)), 0), undefined);
  // No further than to what came down before it went up.
  asked.times = 0;
  assert.equal(await me.landed(hex(bytes(2)), 9_000_000), undefined);
  assert.equal(asked.times, 1);
});

test("only a refusal says for sure that nothing happened", () => {
  const refused = Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  assert.deepEqual([new NotTaken("full"), new Error("SeatTaken", { cause: refused }), new NoAnswer("?"), new Error("?")].map(isSure), [true, true, false, false]);
});

test("what the random contract refuses has its name", async (t) => {
  const { me } = await flipped(t);
  // The number of its kind of refusal, low byte first, and which one.
  const abortData = Uint8Array.from([0xff, 0x66, 0x0f, 0xc4, 0xaf, 0xdc, 0x00, 0x9d, 0x1a, 2]);
  const refused = Object.assign(new Error("no"), {
    name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed", receipt: { execution: { result: "abort", abortData } } },
  });
  Object.assign(me, { wallet: { executeAndWait: async () => { throw refused; } } });
  await assert.rejects(me.flip(true, TOKEN, bytes(1) as never), /^Error: AlreadyAsked$/);
});

test("the first digit says the side", () => {
  assert.deepEqual([0, 127, 128, 255].map((first) => isHeads(bytes(first))), [true, true, false, false]);
});

test("a stake that waits is known to the next visit", async (t) => {
  const { me } = await flipped(t);
  const one = { heads: false, stake: 25n * TOKEN, seed: "ab", since: 5 };
  me.sent = one;
  assert.deepEqual(me.sent, one);
  me.sent = undefined;
  assert.equal(me.sent, undefined);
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
