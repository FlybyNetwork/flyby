import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { forget, keep, kept, seek } from "./kept.ts";

const store = new Map<string, string>();
Object.assign(globalThis, {
  sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});

/** A counter that answers with each of these in turn, the last one for good. */
function counter(...answers: (boolean | "error" | "silence")[]) {
  let asked = 0;
  const resume = async () => {
    const answer = answers[Math.min(asked++, answers.length - 1)]!;
    if (answer === "error") throw new Error("Stellar is out of reach");
    return answer === "silence" ? new Promise<boolean>(() => {}) : answer;
  };
  return { resume, there: async () => 5n, here: async () => 7n, asked: () => asked };
}
const up = { isUp: true, count: 5n, now: 7n };
const home = { isUp: false, count: 5n, now: 0n };

test("the keys come back as they were, for the same contract only, until they are forgotten", () => {
  const owner = Keypair.random();
  const key = crypto.getRandomValues(new Uint8Array(32));
  keep({ owner, key, contracts: { home: "C1", app: "A" } }, 12);
  const back = kept("C1")!;
  assert.deepEqual([back.owner.secret(), [...back.key], back.sent], [owner.secret(), [...key], 12]);
  assert.equal(kept("C2"), undefined);
  forget();
  assert.equal(kept("C1"), undefined);
});

test("finds a counter that is up, also after Stellar was out of reach", async () => {
  assert.deepEqual(await seek(counter(true), 0, 1, 500), up);
  assert.deepEqual(await seek(counter("error", "error", true), 0, 1, 500), up);
});

test("takes a counter for home only when three answers in a row say so", async () => {
  const back = counter(false);
  assert.deepEqual(await seek(back, 0, 1, 500), home);
  assert.equal(back.asked(), 3);
  assert.deepEqual(await seek(counter(false, false, true), 0, 1, 500), up);
});

test("waits for a hand-over while Stellar may still take it, and not after", async () => {
  assert.deepEqual(await seek(counter(...Array(9).fill(false), true), Date.now() - 300_000, 1, 500), up);
  assert.equal(await seek(counter(false), Date.now() - 300_000, 1, 60), undefined);
  assert.deepEqual(await seek(counter(false), Date.now() - 331_000, 1, 500), home);
});

test("stops looking in time, whatever does not answer and wherever the clock was set", async () => {
  for (const [silent, sent] of [[counter("silence"), 0], [counter("error"), 0], [counter(false), Date.now() + 3_600_000]] as const) {
    const from = performance.now();
    assert.equal(await seek(silent, sent, 1, 60), undefined);
    assert(performance.now() - from < 400);
    const asked = silent.asked();
    await new Promise((done) => setTimeout(done, 30));
    assert(silent.asked() - asked <= 1, "it goes on asking");
  }
});
