import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import type { Client } from "@flyby/sdk";
import { byBlock, indexLag, readEvents, tail } from "../src/tail.ts";

test("nobody is told that it follows before the block to begin from is known", async () => {
  let tips = 0;
  const client = {
    async getChainTip() {
      if (tips++ === 0) throw new Error("Not up yet");
      return { blockHeight: 7n };
    },
  } as unknown as Client;
  const known: number[] = [];
  const stop = tail(client, () => (known.push(tips), []), 1, () => {}, () => {});
  while (known.length < 2) await sleep(5);
  await stop();
  assert(known[0]! >= 2, `asked after ${known[0]} looks at the tip, the first of which failed`);
});

test("the index is as late as the oldest block that it hasn't got to, also while it moves or gives no answer", async (t) => {
  let [now, tip, indexed, isUp] = [0, 100n, 100n, true];
  t.mock.method(performance, "now", () => now);
  const lag = indexLag({
    getChainTip: async () => ({ blockHeight: tip }),
    // A session that let old blocks go refuses to begin with block 0.
    getEvents: async ({ start }: { start: { anchor: { kind: string } } }) => (isUp && start.anchor.kind === "atBeginning" ? { latestIndexedBlockHeight: indexed } : Promise.reject(new Error("down"))),
  } as never);
  /** Ten seconds at a time, in which the chain makes 1000 blocks. Says how late the index was at each look. */
  const pass = async (looks: number, index: (tip: bigint) => bigint) => {
    const late: number[] = [];
    for (let i = 0; i < looks; i++) {
      [now, tip] = [now + 10_000, tip + 1000n];
      indexed = index(tip);
      await lag.look().catch(() => {});
      late.push(lag.seconds());
    }
    return late;
  };
  assert.deepEqual(new Set(await pass(60, (tip) => tip)), new Set([0]));
  // It stands still, and then catches up.
  const still = indexed;
  assert.equal((await pass(31, () => still)).at(-1), 300);
  assert.deepEqual(await pass(1, (tip) => tip), [0]);
  // It makes 800 blocks while the chain makes 1000, and is never told to have caught up.
  const falls = await pass(300, () => indexed + 800n);
  assert(falls.every((late, i) => i < 1 || late >= falls[i - 1]!), String(falls));
  assert(falls.at(-1)! >= 580 && falls.at(-1)! <= 600, String(falls.at(-1)));
  // It keeps up, but always 400 seconds late.
  assert.deepEqual(new Set((await pass(100, (tip) => tip - 40_000n)).slice(50)), new Set([390]));
  assert.deepEqual(await pass(1, (tip) => tip), [0]);
  isUp = false;
  assert.equal((await pass(31, () => 0n)).at(-1), 300);
  // One whose chain rests is not late.
  const rests = indexLag({ getChainTip: async () => ({ blockHeight: 5n }), getEvents: async () => ({ latestIndexedBlockHeight: 5n }) } as never);
  await rests.look();
  now += 3_600_000;
  await rests.look();
  assert.equal(rests.seconds(), 0);
});

const any = [{ addresses: [new Uint8Array(32) as ContractAddress] }];

test("a flood of events is taken in parts that end with whole blocks", async () => {
  const blocks = Array.from({ length: 30_000 }, (_, i) => BigInt(i < 9000 ? 1 : 1 + Math.floor(i / 300)));
  let pages = 0;
  const client = {
    async getEvents({ cursor, start, limit = 50 }: any) {
      pages++;
      const from = cursor ? Number(cursor) : blocks.findIndex((b) => b >= start.anchor.blockHeight);
      const events = blocks.slice(from, from + limit).map((blockHeight) => ({ blockHeight }));
      const next = from + events.length;
      return { events, latestIndexedBlockHeight: 101n, nextCursor: next < blocks.length ? String(next) : null };
    },
  } as unknown as Client;
  let [from, count] = [1n, 0];
  for (let turn = 0; from <= 100n; turn++) {
    const { events, upTo, tip } = await readEvents(client, any, from);
    assert(turn < 20 && upTo >= from, `stuck at block ${from}`);
    assert.equal(tip, 101n);
    // The first block alone has more than one part should.
    assert(events.length <= (from === 1n ? 9200 : 5200), `${events.length} at once`);
    assert.equal(events.length, blocks.filter((b) => b >= from && b <= upTo).length);
    count += events.length;
    from = upTo + 1n;
  }
  assert.equal(count, blocks.length);
  assert(pages < 200, `${pages} pages`);
});

test("reading ends at the block that was the last one when it began", async () => {
  let pages = 0;
  // An engine that makes events faster than they are read.
  const client = {
    getEvents: async () => ({ events: [{ blockHeight: BigInt(++pages) }], latestIndexedBlockHeight: BigInt(pages + 2), nextCursor: "more" }),
  } as unknown as Client;
  const { events, upTo } = await Promise.race([readEvents(client, any, 1n), sleep(1000).then(() => assert.fail(`still reading after ${pages} pages`))]);
  assert.equal(upTo, 3n);
  assert.equal(events.length, 3);
});

test("the next block is looked for often once it is due, and one that stays out less often", () => {
  const rest = byBlock(10, 5);
  assert.deepEqual([0, 4, 7, 12, 19, 20, 500, Number.POSITIVE_INFINITY].map(rest), [7, 3, 1, 1, 1, 5, 5, 5]);
});

test("how long to rest is told from the newest block, but not while others wait to be read", async () => {
  // The engine makes a block between the second read and the third, with more events than one read takes.
  const tips = [5n, 5n, 6n, 6n, 6n];
  let reads = 0;
  const client = {
    async getEvents({ cursor }: any) {
      const read = cursor ? reads : ++reads;
      const latestIndexedBlockHeight = tips[Math.min(read, tips.length) - 1]!;
      const many = read === 3;
      const events = Array.from({ length: many ? 5000 : 1 }, (_, i) => ({ blockHeight: many && i < 4000 ? 5n : 6n }));
      return { events: read < 3 ? [] : events, latestIndexedBlockHeight, nextCursor: many ? "more" : null };
    },
  } as unknown as Client;
  const ages: number[] = [];
  const stop = tail(client, () => any, (age) => (ages.push(age), sleep(20)), () => {}, (e) => assert.fail(String(e)), 5n);
  while (ages.length < 5) await sleep(5);
  await stop();
  assert(ages[0]! < ages[1]! && ages[1]! < ages[2]!, `a block that is not read to its end counts as found: ${ages}`);
  assert(ages[3]! < ages[2]! && ages[3]! < ages[4]!, `the newest block was not noticed: ${ages}`);
});

test("little is asked while nobody wants an event", async () => {
  let asked = 0;
  const client = { getChainTip: async () => ({ blockHeight: BigInt(++asked) }) } as unknown as Client;
  const stop = tail(client, () => [], 1, () => assert.fail("nobody wanted it"), () => {});
  await sleep(200);
  await stop();
  assert(asked >= 2 && asked <= 12, `asked ${asked} times`);
});
