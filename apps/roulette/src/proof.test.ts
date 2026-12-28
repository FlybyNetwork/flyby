import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRandom, randomProver } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { besideKept, check, digestOf, landsOn, openProofs, roundsOf, sayHeld } from "./proof.ts";
import { closes } from "./table.ts";

const table = new Uint8Array(32).fill(3) as ContractAddress;
const ROUND = 99_911_250;

/** A round as the session's events tell it, and the operator's key. */
async function drawn({ round = ROUND, count = 1n, seed = 0 } = {}) {
  const { key, prove } = randomProver(new Uint8Array(32).fill(5));
  const request = { app: table, tag: BigInt(round), count, seed: new Uint8Array(32).fill(seed) };
  const proof = await prove(request);
  const name = new TextEncoder().encode("flyby_random/val");
  const value = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...name, ...proof.point])));
  const { app, ...rest } = request;
  const asked = { topics: { app }, fields: { ...rest, key: await key } } as Parameters<typeof check>[3];
  const answered = { topics: { app }, fields: { tag: rest.tag, count, proof, value } } as Parameters<typeof check>[4];
  return { asked, answered, key: await key, number: landsOn(value) };
}

test("a round holds only with its own number, table, round and key", async () => {
  const { asked, answered, key, number } = await drawn();
  assert.equal(await check(ROUND, number, table, asked, answered, key), "only");
  assert.equal(await check(ROUND, (number + 1) % 37, table, asked, answered, key), "wrong");
  assert.equal(await check(ROUND + 1, number, table, asked, answered, key), "wrong");
  assert.equal(await check(ROUND, number, new Uint8Array(32).fill(4) as ContractAddress, asked, answered, key), "wrong");
  assert.equal(await check(ROUND, number, table, asked, answered, new Uint8Array(32).fill(9)), "wrong");
  const other = { ...asked, fields: { ...asked.fields, seed: new Uint8Array(32).fill(8) as typeof asked.fields.seed } };
  assert.equal(await check(ROUND, number, table, other, answered, key), "wrong");
});

test("a number that somebody could have picked among several does not hold, however good its proof", async () => {
  for (const request of [{ seed: 7 }, ...[2n, 3n, 4n, 5n, 6n, 7n, 8n].map((count) => ({ count }))]) {
    const { asked, answered, key, number } = await drawn(request);
    assert.equal(await checkRandom(asked, answered, key), true);
    const is = await check(ROUND, number, table, asked, answered, key);
    assert.equal(is, "open");
    assert.match(sayHeld(is, number).verdict, /another number was possible/);
    assert.match(sayHeld(is, number).from, /count and the seed/);
  }
});

test("a round is right only if the page had the key while it saw it open, whatever the session says of the time", async (t) => {
  const { asked, answered, key, number } = await drawn();
  const { FlybyRandom, flyby_engine } = await import("@flyby/sdk/bindings/flyby_random.ts");
  let [now, reads] = [closes(ROUND) - 2000, 0];
  t.mock.method(Date, "now", () => now);
  let answer = async (): Promise<object> => ({ value: key, stateBlockHeight: 1n });
  t.mock.method(FlybyRandom.v0_1.key, "view", (() => (reads++, answer())) as never);
  const client = {
    getContractEvents: async ({ event }: { event: unknown }) => ({ events: [
      event === flyby_engine.v0_1.RandomRequestEvent ? { ...asked, blockHeight: 20n } : event === flyby_engine.v0_1.RandomEvent ? { ...answered, blockHeight: 21n } : { blockHeight: 21n }] }),
    getBlockByHeight: async () => ({ blockTimepoint: 0n }),
  };
  const open = async () => {
    const proofs = openProofs({ client, status: { random: toBase58(table) } } as never, toBase58(table));
    await new Promise(setImmediate);
    return { ...proofs, is: async (it = number) => (await proofs.prove(ROUND, it))!.is };
  };
  const page = await open();
  assert.equal(await page.is(), "unseen", "nobody has seen it open");
  page.saw(ROUND - 1);
  assert.equal(await page.is(), "unseen", "that was another one");
  page.saw(ROUND);
  assert.deepEqual([await page.is(), await page.is((number + 1) % 37)], ["only", "wrong"]);
  // The session tells a page that a round is open which has closed.
  now = closes(ROUND);
  const late = await open();
  late.saw(ROUND);
  assert.equal(await late.is(), "unseen");
  // No answer at first. The next round asks again, and once.
  now = closes(ROUND - 1) - 2000;
  [answer, reads] = [async () => { throw new Error("no answer"); }, 0];
  const slow = await open();
  slow.saw(ROUND - 1);
  slow.saw(ROUND - 1);
  await new Promise(setImmediate);
  slow.saw(ROUND - 1);
  assert.equal(reads, 2);
  answer = async () => ({ value: key });
  now = closes(ROUND) - 2000;
  slow.saw(ROUND);
  slow.saw(ROUND);
  assert.equal(reads, 3);
  await new Promise(setImmediate);
  now = closes(ROUND);
  slow.saw(ROUND);
  assert.equal(await slow.is(), "unseen", "the key came while it was open, but nobody saw that");
  now--;
  slow.saw(ROUND);
  assert.equal(await slow.is(), "only");
  const said = sayHeld("unseen", 7);
  assert.match(said.verdict, /can't rule out another number/);
  assert.doesNotMatch(said.verdict + said.limits, /could only land|not change it|wrong/);
  assert.deepEqual((["only", "unseen", "open", "wrong"] as const).map((is) => /ruled out/.test(sayHeld(is, 7).beside)), [false, true, true, false]);
});

test("a request or a proof that was changed is not the one that Stellar holds", async () => {
  const { asked, answered, key, number } = await drawn();
  const compare = async (a = asked, b = answered, round = ROUND) =>
    besideKept({ round, digest: await digestOf(a, b), is: await check(ROUND, number, table, a, b, key) }, kept);
  const kept = { round: ROUND, digest: await digestOf(asked, answered) };
  assert.equal(await compare(), "same");
  const { proof } = answered.fields;
  for (const part of ["point", "challenge", "response"] as const) {
    const bytes = new Uint8Array(proof[part]);
    bytes[3]! ^= 1;
    const fields = { ...answered.fields, proof: { ...proof, [part]: bytes } } as typeof answered.fields;
    assert.equal(await compare(asked, { ...answered, fields }), part === "point" ? "other" : "unproven", part);
  }
  for (const other of [{ tag: 1n }, { count: 2n }, { seed: new Uint8Array(32).fill(1) }, { key: new Uint8Array(32).fill(1) }]) {
    const changed = { ...asked, fields: { ...asked.fields, ...other } } as typeof asked;
    assert.notEqual(await digestOf(changed, answered), kept.digest);
    assert.equal(await compare(changed), "other");
  }
  // A proof that is good, but not the one that was sent.
  assert.equal(besideKept({ round: ROUND, digest: kept.digest, is: "only" }, { round: ROUND, digest: "00" }), "other");
  // Stellar keeps the newest round only.
  assert.equal(await compare(asked, answered, ROUND - 1), undefined);
});

test("a value lands where the contract says", () => {
  const value = new Uint8Array(32);
  assert.equal(landsOn(value), 0);
  value.set([0, 0, 0, 0, 0, 0, 0, 40]);
  assert.equal(landsOn(value), 3);
  // 2^64 - 1 is 15 more than a multiple of 37.
  assert.equal(landsOn(new Uint8Array(32).fill(255)), Number((2n ** 64n - 1n) % 37n));
});

test("each of the latest numbers has its round, as far back as the balls go", () => {
  const balls = [{ round: 9, number: 4 }, { round: 7, number: 30 }, { round: 8, number: 4 }, { round: 5, number: 0 }];
  // The ball of round 7 landed after that of round 8, so the table does not show it.
  assert.deepEqual(roundsOf([4, 4, 0, 12], 9, balls), [9, 8, 5, undefined]);
  // One landed after the table was read.
  assert.deepEqual(roundsOf([4, 0], 8, balls), [8, 5]);
  // What does not fit is not guessed.
  assert.deepEqual(roundsOf([4, 6, 0], 9, balls), [9, undefined, undefined]);
  assert.deepEqual(roundsOf([], -1, []), []);
});
