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

test("an own offer gives way only if the order gets that far, as it takes the best price first and at one price the real ones", () => {
  for (const price of [35_000, 35_010]) {
    sessionStorage.removeItem("exchange-practice");
    const practice = new Practice();
    practice.place({ buy: false, price, lots: 500, rest: true }, []);
    const { dollars } = practice;
    const order = { buy: true, price: 35_080, rest: false };
    // As many as the real ones before it have, and then one more.
    const [ahead, cost] = price === 35_000 ? [1000, 35_000_000] : [3000, 105_020_000];
    assert.deepEqual(practice.place({ ...order, lots: ahead }, asks), { lots: ahead, cost, open: 0, gaveWay: false });
    assert.deepEqual(has(practice), { lots: START.lots - 500 + ahead, dollars: dollars - cost, open: [500] });
    assert.deepEqual(practice.place({ ...order, lots: ahead + 1 }, [...asks, { price: 35_020, lots: 9 }]), price === 35_000
      ? { lots: 1001, cost: 35_035_010, open: 0, gaveWay: true }
      : { lots: 3001, cost: 105_055_020, open: 0, gaveWay: true });
    assert.deepEqual(practice.offers, []);
    assert.equal(practice.lots, START.lots + 2 * ahead + 1);
  }
});

test("two open offers don't both trade with the same lots: the better price comes first, then the older", () => {
  const buys = new Practice(), sells = new Practice();
  for (const price of [34_990, 34_995, 34_995]) buys.place({ buy: true, price, lots: 500, rest: true }, []);
  const come = [{ price: 34_985, lots: 700 }];
  assert.deepEqual(buys.look([], come), [{ buy: true, price: 34_995, lots: 500 }, { buy: true, price: 34_995, lots: 200 }]);
  assert.deepEqual(has(buys).open, [500, 300]);
  assert.deepEqual(buys.look([], come), []);
  sessionStorage.removeItem("exchange-practice");
  for (const price of [35_010, 35_005]) sells.place({ buy: false, price, lots: 500, rest: true }, []);
  assert.deepEqual(sells.look([{ price: 35_020, lots: 600 }], []), [{ buy: false, price: 35_005, lots: 500 }, { buy: false, price: 35_010, lots: 100 }]);
});

test("an open offer at a better price than a real trade had takes what it can of that, before the real ones", () => {
  const practice = new Practice();
  for (const [buy, price] of [[true, 34_995], [true, 34_996], [false, 35_005]] as const) practice.place({ buy, price, lots: 500, rest: true }, []);
  const { lots, dollars } = practice, at = 0;
  // At its own price the real ones were there first, and who buys doesn't come to those who buy.
  for (const trade of [{ buy: false, price: 34_996, lots: 900, at }, { buy: true, price: 35_005, lots: 900, at }, { buy: true, price: 35_000, lots: 900, at }]) assert.deepEqual(practice.passed(trade), []);
  assert.deepEqual(practice.passed({ buy: false, price: 34_990, lots: 700, at }), [{ buy: true, price: 34_996, lots: 500 }, { buy: true, price: 34_995, lots: 200 }]);
  assert.deepEqual(practice.passed({ buy: true, price: 35_010, lots: 100, at }), [{ buy: false, price: 35_005, lots: 100 }]);
  assert.deepEqual(has(practice), { lots: lots + 700, dollars: dollars + 100 * 35_005, open: [300, 400] });
  assert.deepEqual(has(new Practice()), has(practice));
  // One that has traded can't be cancelled any more, nor one twice.
  const [traded, other] = practice.offers.map((o) => o.id);
  practice.passed({ buy: false, price: 34_000, lots: 300, at });
  assert.deepEqual([practice.cancel(traded!), has(practice)], [false, { lots: lots + 1000, dollars: dollars + 100 * 35_005, open: [400] }]);
  assert.deepEqual([practice.cancel(other!), practice.cancel(other!), has(practice)], [true, false, { lots: lots + 1400, dollars: dollars + 100 * 35_005, open: [] }]);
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
  // Those it met leave, and others come after a reload.
  assert.deepEqual(again.look(bids, []), []);
  assert.deepEqual(new Practice().look(bids, [{ price: 35_000, lots: 30 }]), [{ buy: true, price: 35_000, lots: 30 }]);
  sessionStorage.setItem("exchange-practice", JSON.stringify({ lots: -5, dollars: 1, offers: [] }));
  assert.deepEqual(has(new Practice()), { ...START, open: [] });
});
