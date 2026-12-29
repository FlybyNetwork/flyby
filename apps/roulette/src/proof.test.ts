import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { checkSealed, ledgerNumber, randomProver, type SignedLedger } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { fixedBytes } from "@thruputchain/client/contract";
import { ledger as told, serverOf } from "../../../gateway/test/ledgers.ts";
import type { Draw } from "./proof.ts";
import { closes } from "./table.ts";

const sdk = await import("@flyby/sdk");
mock.module("@flyby/sdk", { namedExports: {
  ...sdk, openRpc: ({ server }: { server: object }) => server, validatorsOf: async () => [new Uint8Array(32).fill(9)],
  randomKeyOf: async ({ network }: { network: { keyOf(): object } }) => network.keyOf(),
} });
const { besideKept, check, digestOf, landsOn, openProofs, roundsOf, sayHeld } = await import("./proof.ts");

const table = new Uint8Array(32).fill(3) as ContractAddress;
const ROUND = 99_911_250;

const sha256 = async (...parts: (string | Uint8Array)[]) =>
  fixedBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(parts.flatMap((part) => [...(typeof part === "string" ? new TextEncoder().encode(part) : part)])))), 32);
const all32 = (n: number) => fixedBytes(new Uint8Array(32).fill(n), 32);
const PART = closes(ROUND) + 40;

/** A round as the session's events tell it, the operator's key as Stellar has it, and the first ledger after the operator's part. */
async function drawn({ round = ROUND, count = 1n, term = 0, closed = PART + 3000, by = 9 } = {}) {
  const { key: made, prove } = randomProver(new Uint8Array(32).fill(5));
  const [key, terms, tag] = [await made, new Uint8Array(32).fill(term), BigInt(round)];
  const seed = await sha256("flyby_random/sea", terms);
  const proof = await prove({ app: table, tag, count, seed });
  const part = await sha256("flyby_random/val", proof.point);
  const ledger = { transactions: all32(1), closed: BigInt(Math.floor(closed / 1000)), closed_ms: BigInt(closed), validator: all32(by), signature: fixedBytes(new Uint8Array(64), 64) };
  const value = await ledgerNumber(part, ledger);
  const topics = { app: table };
  const draw = {
    asked: { topics, fields: { tag, count, seed, key } }, seal: { topics, fields: { tag, count, terms, hashes: [] } },
    answered: { topics, fields: { tag, count, proof, value: part } }, closed: { topics, fields: { tag, count, ledger, value } },
  } as unknown as Draw;
  return { draw, key: { key, since: 50 }, first: { ...ledger, sequence: 1000 } as SignedLedger, number: landsOn(value) };
}
/** The same draw with something else in one of its events. */
const but = (draw: Draw, of: keyof Draw, fields: object) => ({ ...draw, [of]: { ...draw[of], fields: { ...draw[of].fields, ...fields } } }) as Draw;

test("a round holds only with its own number, table, round, key and ledger", async () => {
  const { draw, key, first, number } = await drawn();
  assert.equal(await check(ROUND, number, table, draw, key, first), "only");
  assert.equal(await check(ROUND, (number + 1) % 37, table, draw, key, first), "wrong");
  assert.equal(await check(ROUND + 1, number, table, draw, key, first), "wrong");
  assert.equal(await check(ROUND, number, new Uint8Array(32).fill(4) as ContractAddress, draw, key, first), "wrong");
  assert.equal(await check(ROUND, number, table, draw, { key: new Uint8Array(32).fill(9), since: 50 }, first), "wrong");
  for (const [of, fields] of [
    ["asked", { seed: new Uint8Array(32).fill(8) }], ["seal", { terms: new Uint8Array(32).fill(8) }], ["seal", { hashes: [new Uint8Array(32)] }],
    ["answered", { value: new Uint8Array(32) }], ["closed", { value: new Uint8Array(32) }], ["closed", { ledger: { ...first, transactions: new Uint8Array(32) } }],
  ] as const) assert.equal(await check(ROUND, number, table, but(draw, of, fields), key, first), "wrong", `${of} ${Object.keys(fields)}`);
});

test("a number that somebody could have picked among several does not hold, however good its proof", async () => {
  for (const request of [{ term: 7 }, ...[2n, 3n, 8n].map((count) => ({ count }))]) {
    const { draw, key, first, number } = await drawn(request);
    assert.equal(await checkSealed(draw.asked, draw.seal.fields, draw.answered, key.key), true);
    assert.equal(await check(ROUND, number, table, draw, key, first), "open");
  }
  const { draw, key, first, number } = await drawn();
  const is = async (since: number, one?: SignedLedger) => check(ROUND, number, table, draw, { ...key, since }, one);
  assert.deepEqual([await is(1000, first), await is(1001, first)], ["only", "open"], "a key that Stellar got after the ledger was known");
  // Stellar had one before it.
  const earlier = { ...first, transactions: all32(6), closed_ms: first.closed_ms - 1000n };
  assert.equal(await is(50, earlier), "late");
  // And one that it never had.
  assert.equal(await is(50, { ...first, transactions: all32(6) }), "wrong");
  assert.equal(await is(50, { ...first, closed_ms: first.closed_ms + 1n }), "wrong");
  assert.match(sayHeld("open", number).verdict, /another number was possible/);
  assert.match(sayHeld("late", number).verdict, /could have waited/);
});

test("a ledger from before bets closed proves nothing, also if it is the first after the operator's part", async () => {
  for (const [closed, held] of [[closes(ROUND), "early"], [closes(ROUND) + 1, "only"]] as const) {
    const { draw, key, first, number } = await drawn({ closed });
    assert.equal(await check(ROUND, number, table, draw, key, first), held);
  }
});

test("without Stellar's word a round is not said to be the only one", async () => {
  const { draw, key, first, number } = await drawn();
  assert.equal(await check(ROUND, number, table, draw, undefined, first), "unread");
  assert.equal(await check(ROUND, number, table, draw, key), "unread");
  assert.equal(await check(ROUND, (number + 1) % 37, table, draw), "wrong", "a wrong one is wrong all the same");
  const said = sayHeld("unread", 7);
  assert.match(said.verdict, /can't rule out another number/);
  assert.doesNotMatch(said.verdict + said.limits, /could only land|not change it|wrong/);
  assert.deepEqual((["only", "unread", "late", "early", "open", "wrong"] as const).map((is) => /ruled out/.test(sayHeld(is, 7).beside)), [false, true, true, true, true, false]);
});

test("the page reads the round from the session, and its key and ledger from Stellar", async (t) => {
  const { draw, key, first, number } = await drawn();
  const { flyby_engine } = await import("@flyby/sdk/bindings/flyby_random.ts");
  const { RandomRequestEvent, RandomSealEvent, RandomEvent, RandomLedgerEvent } = flyby_engine.v0_1;
  let isKeyThere = true;
  const { transactions, closed_ms } = first;
  const all = [...Array.from({ length: 40 }, (_, i) => told(958 + i, PART - 211_000 + i * 5000)), told(998, PART - 6000), told(999, PART + 1000), { ...told(1000, Number(closed_ms)), transactions }, told(1001, PART + 8000)];
  const client = {
    getContractEvents: async ({ event }: { event: unknown }) => {
      const at = [[RandomRequestEvent, "asked", 20n], [RandomSealEvent, "seal", 20n], [RandomEvent, "answered", 25n], [RandomLedgerEvent, "closed", 300n]] as const;
      const [, of, blockHeight] = at.find(([kind]) => kind === event) ?? [];
      // Another round's is beside it.
      return { events: of ? [{ ...but(draw, of, { tag: 1n })[of], blockHeight: 301n }, { ...draw[of], blockHeight }] : [{ blockHeight: 300n }] };
    },
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: BigInt(blockHeight === 25n ? PART : PART + (blockHeight === 20n ? -20 : 3200)) * 1_000_000n }),
  };
  const read = async () => (await openProofs({ client, status: { random: toBase58(table), network: { server: serverOf(all), keyOf: () => (isKeyThere ? key : undefined) } } } as never, toBase58(table)).prove(ROUND, number))!;
  const found = await read();
  assert.equal(found.is, "only");
  assert.deepEqual(found.ledger, { after: 3040, sequence: 1000 });
  assert.deepEqual([found.asked, found.answered, found.landed], [{ after: 20, block: 20n }, { after: 40, block: 25n }, { after: 3240, block: 300n }]);
  t.mock.method(console, "warn", () => {});
  isKeyThere = false;
  assert.equal((await read()).is, "unread");
  isKeyThere = true;
  // The one that opened it wasn't the first.
  all.splice(41, 1, told(999, PART + 1001));
  assert.equal((await read()).is, "late");
});

test("a round that was changed is not the one that Stellar holds", async () => {
  const { draw, key, first, number } = await drawn();
  const digest = async ({ asked, closed }: Draw) => digestOf(table, ROUND, asked.fields.key, closed.fields.value);
  const kept = { round: ROUND, digest: await digest(draw) };
  const compare = async (it = draw, round = ROUND) => besideKept({ round, digest: await digest(it), is: await check(ROUND, number, table, it, key, first) }, kept);
  assert.equal(await compare(), "same");
  const { proof } = draw.answered.fields;
  for (const part of ["point", "challenge", "response"] as const) {
    const bytes = new Uint8Array(proof[part]);
    bytes[3]! ^= 1;
    assert.equal(await compare(but(draw, "answered", { proof: { ...proof, [part]: bytes } })), "unproven", part);
  }
  assert.equal(await compare(but(draw, "asked", { key: new Uint8Array(32).fill(1) })), "other");
  assert.equal(await compare(but(draw, "closed", { value: new Uint8Array(32).fill(1) })), "other");
  assert.notEqual(await digestOf(table, ROUND + 1, draw.asked.fields.key, draw.closed.fields.value), kept.digest);
  assert.notEqual(await digestOf(new Uint8Array(32), ROUND, draw.asked.fields.key, draw.closed.fields.value), kept.digest);
  // A proof that is good, but not the one that was sent.
  assert.equal(besideKept({ round: ROUND, digest: kept.digest, is: "only" }, { round: ROUND, digest: "00" }), "other");
  // Stellar keeps the newest round only.
  assert.equal(await compare(draw, ROUND - 1), undefined);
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
