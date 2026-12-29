import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { forget, keep, keepLast, kept, keptOf, lastTrip, leftBehind, whereIs } from "./kept.ts";

const store = new Map<string, string>();
const works = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
let storage: () => typeof works;
Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => storage() });
beforeEach(() => {
  store.clear();
  storage = () => works;
});

const here = { hub: "H", operator: 1, home: "C", app: "A" };
const counter = () => ({ owner: Keypair.random(), key: crypto.getRandomValues(new Uint8Array(32)) });

/** A counter whose lock was sent so long ago, on which each of these is the next answer, the last one for good. */
function look(ago: number, wasUp: boolean, ...answers: (boolean | "error")[]) {
  let asked = 0;
  const resume = async () => {
    const answer = answers[Math.min(asked++, answers.length - 1)]!;
    if (answer === "error") throw new Error("Stellar is out of reach");
    return answer;
  };
  return { where: whereIs({ resume }, { sent: Date.now() - ago, wasUp }, 1), asked: () => asked };
}

test("a reload finds the same keys, from before the lock until the counter is home", () => {
  const mine = counter();
  assert.equal(keep(here, mine), true);
  const before = kept(here)!;
  assert.deepEqual([before.owner.secret(), [...before.key], before.wasUp], [mine.owner.secret(), [...mine.key], false]);
  keep(here, mine, true);
  assert.deepEqual([kept(here)!.wasUp, kept(here)!.sent, kept(here)!.delegation], [true, before.sent, undefined]);
  keep(here, { ...mine, delegation: 7n }, true);
  assert.equal(kept(here)!.delegation, 7n);
  forget(mine);
  assert.equal(kept(here), undefined);
});

test("another tab never loses the keys of a counter that is away", () => {
  const [first, second] = [counter(), counter()];
  keep(here, first);
  assert.equal(keep(here, second), false);
  assert.equal(keptOf(here, second), undefined);
  forget(second);
  assert.equal(keptOf(here, first)!.owner.secret(), first.owner.secret());
});

test("a wallet's counter is not kept, and leaves one that is alone", () => {
  const first = counter();
  const wallet = { owner: { address: first.owner.publicKey(), signTransaction: async () => ({ signedTxXdr: "" }) }, key: first.key };
  assert.equal(keep(here, wallet), true);
  assert.equal(kept(here), undefined);
  keep(here, first);
  assert.equal(keep(here, wallet), true);
  forget(wallet);
  assert(kept(here));
});

test("a counter on a session that was replaced is told of once, and is not in the way of the next", () => {
  for (const moved of [{ hub: "H2" }, { operator: 2 }, { home: "C2" }, { app: "A2" }]) {
    const now = { ...here, ...moved };
    keep(here, counter());
    assert.equal(leftBehind(here), false);
    assert.equal(kept(now), undefined);
    assert.equal(leftBehind(now), true);
    assert.equal(leftBehind(now), false);
    assert.equal(keep(now, counter()), true);
    store.clear();
  }
});

test("without storage, or with something else in it, a counter flies as before", () => {
  const off = () => { throw new DOMException("denied", "SecurityError"); };
  for (const broken of [off, () => ({ ...works, setItem: off })]) {
    storage = broken;
    const mine = counter();
    assert.equal(keep(here, mine), true);
    assert.equal(kept(here), undefined);
    assert.equal(leftBehind(here), false);
    forget(mine);
    keepLast({ session: "S", count: "5", at: 1000, lines: [] });
    assert.equal(lastTrip("S"), undefined);
  }
  storage = () => works;
  for (const odd of ["", "null", "{}", "[1]", '{"place":"x","owner":"S"}']) {
    store.set("counter-away", odd);
    assert.equal(kept(here), undefined);
    assert.equal(keep(here, counter()), true);
    store.clear();
  }
});

test("a counter that is up is found at once, whenever the page was reloaded", async () => {
  for (const [ago, wasUp] of [[0, false], [5000, true], [3_600_000, false], [3_600_000, true]] as const) {
    const { where, asked } = look(ago, wasUp, true);
    assert.deepEqual([await where, asked()], ["up", 1]);
  }
});

test("one whose lock was just sent is waited for, but not for long", async () => {
  assert.equal(await look(1000, false, false, false, true).where, "up");
  assert.equal(await look(19_990, false, false).where, "not yet");
  assert.equal(await look(60_000, false, false).where, "not yet");
  assert.equal(await look(331_000, false, false).where, "never");
  assert.equal(await look(-3_600_000, false, false).where, "not yet", "the clock was set back");
});

test("one that was up is home only when three answers in a row say so", async () => {
  const back = look(9000, true, false);
  assert.deepEqual([await back.where, back.asked()], ["home", 3]);
  assert.equal(await look(9000, true, false, false, true).where, "up");
});

test("no answer is no news: the page says so and keeps the keys", async () => {
  await assert.rejects(look(9000, true, false, "error").where, /out of reach/);
});

test("the last trip is given back as it was kept, and not to another session", () => {
  const last = { session: "S", count: "5", at: 1000, lines: [{ what: "Released, in ledger 14", value: "aaaaaaaa…", tx: "a".repeat(64) }, { what: "Added 1, 5 times", value: "60 ms each" }] };
  keepLast(last);
  assert.deepEqual(lastTrip("S"), last);
  assert.equal(lastTrip("S2"), undefined);
  const waits = { delegation: "7", lockedIn: 10 };
  keepLast({ ...last, waits });
  assert.deepEqual(lastTrip("S")?.waits, waits);
});

test("a last trip that isn't as this page writes it is not shown", () => {
  const good = { session: "S", count: "5", at: 1000, lines: [{ what: "Locked", value: "a", tx: "a".repeat(64) }] };
  const put = (last: unknown) => (store.set("counter-last", JSON.stringify(last)), lastTrip("S"));
  assert(put(good));
  const lines = [{ tx: "../x" }, { tx: "A".repeat(64) }, { tx: ["a".repeat(64)] }, { tx: null }, { value: undefined }, { what: 1 }, { what: "x".repeat(100) }].map((odd) => ({ lines: [{ ...good.lines[0], ...odd }] }));
  for (const odd of [...lines, { lines: [null] }, { lines: undefined }, { count: 5 }, { count: "five" }, { at: "now" }, { at: 9e15 }, { session: 1 }, { waits: 7 }, { waits: { delegation: 7 } }, { waits: { delegation: "-1" } }, { waits: { delegation: "7", lockedIn: "10" } }]) assert.equal(put({ ...good, ...odd }), undefined, JSON.stringify(odd));
  for (const odd of [null, 1, "x", []]) assert.equal(put(odd), undefined);
});
