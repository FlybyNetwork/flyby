import assert from "node:assert/strict";
import { test } from "node:test";
import { past } from "../../past.ts";
import { readFileSync } from "node:fs";
import { foresee, forget, inTheWay, isMakers, limit, meet, type Offer, reach, rejoin, rows, stillCosts } from "./book.ts";

const own = (price: number, lots: number, buy = true): Offer => ({ id: 1n, buy, price, lots });

test("a quote leaves out the player's own offers", () => {
  const bids = [{ price: 100, lots: 10 }, { price: 99, lots: 10 }, { price: 98, lots: 10 }];
  assert.deepEqual(meet(bids, 12), { lots: 12, cost: 1198, worst: 99 });
  assert.deepEqual(meet(bids, 12, [own(100, 10), own(99, 4)]), { lots: 12, cost: 1182, worst: 98 });
  assert.deepEqual(meet([bids[0]!], 5, [own(100, 10)]), { lots: 0, cost: 0, worst: 0 });
});

test("an order that waited for a sign-in goes in only if the price it was pressed at still stands", () => {
  const [asks, bids] = [[{ price: 101, lots: 10 }, { price: 103, lots: 10 }], [{ price: 99, lots: 10 }, { price: 97, lots: 10 }]];
  const now = (buy: boolean, price: number, lots: number) => stillCosts({ buy, price, lots, rest: false }, 100, buy ? asks : bids, []);
  assert.deepEqual([now(true, 101, 10), now(true, 103, 20), now(true, 102, 20), now(true, 103, 21)], [1010, 2040, undefined, undefined]);
  assert.deepEqual([now(false, 99, 10), now(false, 97, 20), now(false, 98, 20)], [990, 1960, undefined]);
  assert.equal(stillCosts({ buy: true, price: 103, lots: 20, rest: false }, 100, asks, [own(103, 5, false)]), undefined);
  const offer = (buy: boolean, price: number) => stillCosts({ buy, price, lots: 10, rest: true }, 100, [], []);
  assert.deepEqual([offer(true, 99), offer(true, 100), offer(false, 101), offer(false, 99)], [990, undefined, 1010, undefined]);
});

test("an order goes no further past the offers shown than the page says", () => {
  assert.equal(limit(true, 5000), 5010);
  assert.equal(limit(false, 5000), 4990);
  assert.match(readFileSync(new URL("../index.html", import.meta.url), "utf8"), /worst price already allows 0\.2%/);
});

test("an order meets the player's offers on the other side, at its price or better", () => {
  const mine = [own(99, 1), own(100, 1), own(101, 1), own(99, 1, false), own(101, 1, false)];
  assert.deepEqual(inTheWay(mine, { buy: false, price: 100 }), [mine[1], mine[2]]);
  assert.deepEqual(inTheWay(mine, { buy: true, price: 100 }), [mine[3]]);
});

test("the past is read over many pages, empty ones too, and joined to what came meanwhile", async () => {
  const log = Array.from({ length: 180 }, (_, i) => 180 - i);
  const pages = [log.slice(0, 50), [], log.slice(50, 100), log.slice(100, 150), log.slice(150)];
  let asked = 0;
  const client = {
    getEvents: async ({ cursor }: { cursor?: string }) => {
      const at = Number(cursor ?? 0);
      asked++;
      return {
        events: pages[at]!.map((n) => ({ event: n, blockHeight: BigInt(n) })),
        nextCursor: at + 1 < pages.length ? String(at + 1) : null,
      };
    },
  } as unknown as Parameters<typeof past>[0];
  const read = (_: unknown, block: bigint) => (block % 2n ? { id: `${block}`, block: Number(block) } : undefined);
  const all = await past(client, [], read, () => false);
  assert.equal(all.length, 90);
  assert.equal(new Set(all.map((t) => t.id)).size, 90);
  asked = 0;
  const some = await past(client, [], read, (seen) => seen.length >= 40);
  assert.equal(asked, 3);
  assert.equal(some[0]!.id, "179");
  asked = 0;
  assert.deepEqual(await past(client, [], () => undefined, () => true, 2), []);
  assert.equal(asked, 2);
  // Where nothing is found it does not read a session's whole past.
  let empty = 0;
  const nothing = { getEvents: async () => ({ events: [], nextCursor: String(++empty) }) } as unknown as Parameters<typeof past>[0];
  assert.deepEqual(await past(nothing, [], read, () => true), []);
  assert.equal(empty, 20);

  const trade = (block: number, id = `${block}`) => ({ id, block });
  const shown = [trade(7), trade(177), trade(178, "undone"), trade(179)];
  const now = [...shown, trade(179), trade(181)];
  const joined = rejoin([...some].reverse(), new Set(shown), now).map((t) => t.id);
  assert.deepEqual(joined.slice(-3), ["177", "179", "181"]);
  assert.deepEqual(joined.slice(0, 2), ["7", some.at(-1)!.id], "one from before what was read stays");
  assert.equal(joined.length, some.length + 2);
  assert.deepEqual(rejoin([], new Set(shown), now.slice(0, 4)), shown);
  // Two reads at once, the later of which reaches less far back.
  assert.deepEqual(rejoin([trade(7), trade(9), trade(11)], new Set(), [trade(5), trade(7), trade(9)]).map((t) => t.block), [5, 7, 9, 11]);
});

test("a price holds until the next, so the last old one stays", () => {
  const prices = [1, 2, 3, 4].map((at) => ({ at }));
  forget(prices, 3);
  assert.deepEqual(prices.map((p) => p.at), [2, 3, 4]);
  forget(prices, 9);
  assert.deepEqual(prices.map((p) => p.at), [4]);
});

test("an offer that meets nobody waits, and one that does trades that much at once", () => {
  const asks = [{ price: 2010, lots: 30 }, { price: 2020, lots: 50 }], bids = [{ price: 1990, lots: 40 }];
  const order = (buy: boolean, price: number, lots: number, rest = true) => foresee({ buy, price, lots, rest }, buy ? asks : bids);
  assert.deepEqual(order(true, 1900, 10), { xlm: 0, dollars: -19_000, open: 10 });
  assert.deepEqual(order(false, 2100, 10), { xlm: -10, dollars: 0, open: 10 });
  assert.deepEqual(order(true, 2010, 50), { xlm: 30, dollars: -30 * 2010 - 20 * 2010, open: 20 });
  assert.deepEqual(order(false, 1980, 50), { xlm: -50, dollars: 40 * 1990, open: 10 });
  assert.deepEqual(order(true, 2015, 50, false), { xlm: 30, dollars: -30 * 2010, open: 0 });
});

test("each row of the book has what is on offer up to there, and what of it is the player's", () => {
  const asks = [{ price: 101, lots: 10 }, { price: 103, lots: 30 }, { price: 104, lots: 5 }];
  assert.deepEqual(rows(asks, [own(103, 20, false), own(103, 5, false)], 2), [
    { price: 101, lots: 10, total: 10, mine: 0 },
    { price: 103, lots: 30, total: 40, mine: 25 },
  ]);
  assert.equal(rows([asks[0]!], [own(101, 50, false)])[0]!.mine, 10, "never more than there is");
});

test("the depth chart reaches over the book, but not to one small offer far away", () => {
  const bids = [{ price: 99, lots: 100 }, { price: 95, lots: 100 }];
  assert.equal(reach(bids, [{ price: 101, lots: 100 }], 100), 5);
  assert.equal(reach(bids, [{ price: 101, lots: 100 }, { price: 200, lots: 1 }], 100), 5);
  assert.equal(reach(bids, [{ price: 101, lots: 100 }, { price: 110, lots: 100 }], 100), 10);
  assert.equal(reach([], [], 100), 0);
});

test("a price is the market maker's only while nobody else offers there", () => {
  const makers = [{ price: 11, lots: 5 }, { price: 11, lots: 3 }, { price: 12, lots: 9 }];
  assert.deepEqual([{ price: 11, lots: 8 }, { price: 11, lots: 9 }, { price: 13, lots: 1 }].map((level) => isMakers(level, makers)), [true, false, false]);
});
