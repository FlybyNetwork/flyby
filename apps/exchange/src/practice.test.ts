import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Store } from "../../pretend.ts";
import { worth } from "./amount.ts";
import { Practice } from "./practice.ts";

beforeEach(() => void Object.assign(globalThis, { sessionStorage: new Store() }));

const asks = [{ price: 35_000, lots: 1000 }, { price: 35_010, lots: 2000 }];
const bids = [{ price: 34_990, lots: 1000 }, { price: 34_980, lots: 2000 }];
const START = { lots: 100_000, dollars: 10_000_000_000 };
const has = ({ lots, dollars, offers }: Practice) => ({ lots, dollars, open: offers.map((o) => o.lots) });

test("a market order trades at the real offers' prices, and only as much as they have", () => {
  const practice = new Practice();
  assert.deepEqual(practice.place({ buy: true, price: 35_080, lots: 1500, rest: false }, asks), { lots: 1500, cost: 1000 * 35_000 + 500 * 35_010, open: 0, gaveWay: false });
  assert.deepEqual(has(practice), { lots: START.lots + 1500, dollars: START.dollars - 52_505_000, open: [] });
  assert.deepEqual(practice.place({ buy: false, price: 34_900, lots: 5000, rest: false }, bids), { lots: 3000, cost: 1000 * 34_990 + 2000 * 34_980, open: 0, gaveWay: false });
});

test("a limit order trades what it can and holds the rest, which a cancel gives back", () => {
  for (const buy of [true, false]) {
    const practice = new Practice();
    const before = has(practice);
    const price = buy ? 35_000 : 34_990;
    const done = practice.place({ buy, price, lots: 1500, rest: true }, buy ? asks : bids);
    assert.deepEqual(done, { lots: 1000, cost: 1000 * price, open: 500, gaveWay: false });
    practice.cancel(practice.offers[0]!.id);
    assert.deepEqual(has(practice), { lots: before.lots + (buy ? 1000 : -1000), dollars: before.dollars + (buy ? -1000 : 1000) * price, open: [] });
  }
});

test("an open offer trades at its own price once the book comes to it, and what it met already doesn't count again", () => {
  const practice = new Practice();
  practice.place({ buy: true, price: 35_000, lots: 1500, rest: true }, asks);
  const { dollars, offers } = practice;
  for (let i = 0; i < 3; i++) assert.deepEqual(practice.look(bids, asks), []);
  assert.equal(practice.offers, offers);
  assert.deepEqual(practice.look(bids, [{ price: 34_995, lots: 1300 }]), [{ buy: true, price: 35_000, lots: 300 }]);
  assert.deepEqual(practice.look(bids, []), []);
  assert.deepEqual(practice.look(bids, asks), [{ buy: true, price: 35_000, lots: 200 }]);
  assert.deepEqual(has(practice), { lots: START.lots + 1500, dollars, open: [] });
});

test("nothing is ever made or lost: at one price all is worth the same whatever is pressed, and no amount goes below nought", () => {
  const [price, book] = [35_000, [{ price: 35_000, lots: 700 }]];
  const practice = new Practice();
  const all = () => worth({ lots: practice.lots, dollars: practice.dollars }, practice.offers, price);
  let seed = 7;
  const some = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  for (let i = 0; i < 3000; i++) {
    const what = some(4);
    if (what === 3 && practice.offers.length) practice.cancel(practice.offers[some(practice.offers.length)]!.id);
    else practice.place({ buy: what > 1, price, lots: 100 + some(60_000), rest: some(2) === 0 }, some(3) ? book : []);
    practice.look(book, book);
    assert.equal(all(), START.lots * price + START.dollars);
    assert(practice.lots >= 0 && practice.dollars >= 0 && practice.offers.length <= 16);
  }
});

test("an offer of one's own in the way is taken back, and pays for the new one", () => {
  const practice = new Practice();
  practice.place({ buy: false, price: 36_000, lots: START.lots, rest: true }, []);
  assert.equal(practice.place({ buy: false, price: 36_000, lots: 100, rest: true }, []), "too little");
  assert.deepEqual(practice.place({ buy: true, price: 36_000, lots: 100, rest: true }, []), { lots: 0, cost: 0, open: 100, gaveWay: true });
  assert.deepEqual(has(practice), { lots: START.lots, dollars: START.dollars - 3_600_000, open: [100] });
});

test("the 17th open offer is refused, as by the contract", () => {
  const practice = new Practice();
  for (let i = 0; i < 16; i++) assert.equal(typeof practice.place({ buy: true, price: 30_000 + i, lots: 100, rest: true }, asks), "object");
  const before = has(practice);
  assert.equal(practice.place({ buy: true, price: 30_000, lots: 100, rest: true }, asks), "too many");
  assert.deepEqual(has(practice), before);
});

test("a reload goes on with the same money and offers, and what can't be read starts anew", () => {
  const practice = new Practice();
  practice.place({ buy: true, price: 35_000, lots: 1500, rest: true }, asks);
  const again = new Practice();
  assert.deepEqual(has(again), has(practice));
  assert.deepEqual(again.look(bids, asks), []);
  sessionStorage.setItem("exchange-practice", JSON.stringify({ lots: -5, dollars: 1, offers: [] }));
  assert.deepEqual(has(new Practice()), { ...START, open: [] });
});
