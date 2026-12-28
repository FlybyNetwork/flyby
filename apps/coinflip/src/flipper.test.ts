import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type Flyby, randomProver, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { landing } from "./coin.ts";
import { type Flip, Flipper, hex, isHeads, seedOf, tagOf } from "./flipper.ts";
import { notes } from "./sounds.ts";

const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => kept.set(key, value),
  removeItem: (key: string) => kept.delete(key),
} });
const bytes = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const [APP, RANDOM] = [bytes(7), bytes(8)];

/** This player's flip as the session's events tell it. */
async function flipped(t: TestContext, { isMet = false, others = {} as object } = {}) {
  const { key, prove } = randomProver(bytes(5));
  const events: Record<string, object[]> = {};
  const flyby = {
    status: { tokens: [{ engine: toBase58(bytes(6)) }], random: toBase58(RANDOM), port: "P" },
    wallet: () => ({ account: { address: bytes(9) } }),
    client: { getContractEvents: async ({ event }: { event: object }) => ({ events: events[event === asks ? "asks" : "answers"] }) },
  } as unknown as Flyby;
  const { flyby_engine } = await import("@flyby/sdk/bindings/flyby_random.ts");
  const asks = flyby_engine.v0_1.RandomRequestEvent;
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
  events.asks = [{ blockHeight: 1n, topics: { app }, fields: { ...rest, key: await key } }];
  events.answers = [{ blockHeight: 2n, topics: { app }, fields: { tag: rest.tag, count: 3n, proof, value } }];
  return { me, flip, value, heads: isHeads(value), sent: hex(bytes(1)) };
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

test("the first digit says the side", () => {
  assert.deepEqual([0, 127, 128, 255].map((first) => isHeads(bytes(first))), [true, true, false, false]);
});

test("a stake that waits is known to the next visit", async (t) => {
  const { me } = await flipped(t);
  const seat = { heads: false, stake: 25n * TOKEN, seed: "ab", since: 5 };
  me.waits = seat;
  assert.deepEqual(me.waits, seat);
  me.waits = undefined;
  assert.equal(me.waits, undefined);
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
