import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { changeOf, farOf, MOST, MOST_PRICE, partOf, readAmount, readPrice, shortOf, startPutIn, worth } from "./amount.ts";
import { meet, type Offer } from "./book.ts";
import { LEAST } from "./market.ts";
import { START } from "./trader.ts";

const lots = (text: string) => readAmount(text).value;
const wrong = (text: string) => readAmount(text).wrong ?? "";

test("an amount is read as it was typed", () => {
  assert.deepEqual(["250", "12.5", "12.50", "1", "1.", " 1 000 ", "007"].map(lots), [25_000, 1250, 1250, 100, 100, 100_000, 700]);
});

test("a comma stands between thousands or before decimals", () => {
  assert.deepEqual(["1,000", "1,234,567.89", "12,5", "12,50", "1000,5"].map(lots), [100_000, 123_456_789, 1250, 1250, 100_050]);
  for (const text of ["1,2,3", "1,00,000", ",", "1.5,2"]) assert.match(wrong(text), /isn't a number/, text);
});

test("nothing typed, and what is no number, say so", () => {
  for (const text of ["", "  "]) assert.match(wrong(text), /Type an amount/);
  for (const text of [".", "-5", "+5", "1e5", "abc", "5 XLM", "0x10", "1.2.3", "Infinity"]) assert.match(wrong(text), /isn't a number/, text);
});

test("less than the contract takes, more, and finer steps are refused", () => {
  for (const text of ["0", "0.00", "0.99", "0,5"]) assert.match(wrong(text), /smallest order is 1 XLM/, text);
  for (const text of ["1.001", "1.000", "0.005", "1.500", "1234,567"]) assert.match(wrong(text), /Two decimals/, text);
  assert.equal(lots("11258999068426.24"), MOST);
  for (const text of ["11258999068426.25", "9".repeat(400)]) assert.match(wrong(text), /largest order is 11,258,999,068,426\.24 XLM/);
});

test("the limits are the contract's own", () => {
  const contract = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
  assert.match(contract, /MOST_LOTS: u64 = 1 << 50;/);
  assert.match(contract, /MOST_PRICE: u64 = 1 << 40;/);
  assert.deepEqual([MOST, MOST_PRICE], [2 ** 50, 2 ** 40]);
  assert.match(contract, /order\.lots >= config\.least/);
  assert.match(readFileSync(new URL("../maker/maker.ts", import.meta.url), "utf8"), /least: BigInt\(LEAST\)/);
  assert.equal(lots("1"), LEAST);
  // `start` lets the app take that many times the deposit.
  assert.equal(START * 1000, 1_000_000);
  assert.match(readFileSync(new URL("../index.html", import.meta.url), "utf8"), /up to 1,000,000 of each token/);
});

test("a price is read in steps of a hundred-thousandth of a dollar", () => {
  assert.deepEqual(["0.11384", "0,11384", ".1", "$0.2", "1", "1,000.5"].map((t) => readPrice(t).value), [11_384, 11_384, 10_000, 20_000, 100_000, 100_050_000]);
  const why = (text: string) => readPrice(text).wrong ?? "";
  assert.match(why(""), /Type a price/);
  assert.match(why("0.113845"), /Five decimals/);
  assert.match(why("0"), /lowest price is \$0\.00001/);
  assert.equal(readPrice("10995116.27776").value, MOST_PRICE);
  assert.match(why("10995116.27777"), /highest price/);
  for (const text of ["-1", "abc", "1e3", "."]) assert.match(why(text), /isn't a number/, text);
});

test("it says when the player has too little, and else when the book has", () => {
  const has = { lots: 50_000, dollars: 570_000_000 };
  assert.equal(shortOf(true, 50_000, 570_000_000, has), "", "exactly enough is enough");
  assert.equal(shortOf(false, 50_000, 570_000_000, has), "");
  assert.equal(shortOf(true, 9e12, 9e15), "", "nothing is known of who has not logged in");
  assert.equal(shortOf(false, 50_000, 0, { lots: 49_999, dollars: 0 }), "This takes 500 XLM, and you have 499.99.");
  assert.equal(shortOf(true, 50_000, 570_000_000, { lots: 0, dollars: 460_000_000 }), "This takes 57.00 TESTUSD, and you have 46.00.");
  assert.match(shortOf(true, 50_000, 570_000_000, { lots: 5, dollars: 0 }), /no TESTUSD to buy with yet/);
  assert.equal(shortOf(true, 60_000, 570_000_000, has, 50_000), "The book has 500 XLM for sale now, so the order takes that.");
  assert.equal(shortOf(false, 60_000, 570_000_000, has, 50_000), "The book has 500 XLM wanted now, so the order takes that.");
  assert.equal(shortOf(true, 100, 0, has, 0), "", "the button says that nobody sells");
});

test("a part of the balance is an order that the balance can pay for", () => {
  const asks = [{ price: 100, lots: 50 }, { price: 110, lots: 1000 }];
  const has = { lots: 1001, dollars: 20_000 };
  assert.deepEqual([0.25, 0.5, 1].map((part) => partOf(has, part, false, undefined, asks)), [250, 500, 1001]);
  assert.equal(partOf(has, 1, true, 100, asks), 200, "at a price of their own");
  const own: Offer[] = [{ id: 1n, buy: false, price: 100, lots: 20 }];
  for (const offers of [[], own]) for (const part of [0.25, 0.5, 1]) {
    const lots = partOf(has, part, true, undefined, asks, offers);
    const { cost, lots: found } = meet(asks, lots, offers);
    assert(found === lots && cost * 1.002 <= has.dollars * part && cost * 1.002 > has.dollars * part - 120, `${part}: ${lots} for ${cost}`);
  }
  assert.equal(partOf({ lots: 0, dollars: 1e12 }, 1, true, undefined, asks), 1050, "no more than is for sale");
  assert.equal(partOf({ lots: 0, dollars: 1e30 }, 1, true, 1, asks), MOST);
});

test("what offers hold still counts as the player's", () => {
  const has = { lots: 1000, dollars: 5_000_000 };
  const all = worth(has, [], 11_000);
  assert.equal(all, 16_000_000);
  assert.equal(worth({ lots: 900, dollars: 5_000_000 }, [{ id: 1n, buy: false, price: 12_000, lots: 100 }], 11_000), all);
  assert.equal(worth({ lots: 1000, dollars: 5_000_000 - 100 * 10_000 }, [{ id: 1n, buy: true, price: 10_000, lots: 100 }], 11_000), all);
});

test("a change counts from what was put in, and is not known after a page closed while money moved", () => {
  const kept = new Map<string, string>();
  const storage = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  const put = startPutIn(() => "place", storage);
  assert.equal(put.change(100), undefined);
  put.begin(100)(90);
  assert.equal(put.change(90), undefined, "nothing is known of what was there before");
  put.begin(0, 0)(1000);
  assert.deepEqual([put.change(1000), put.change(1010)], [0, 10]);
  put.begin(1010)(410);
  assert.equal(put.change(410), 10, "cashing out neither wins nor loses");
  put.begin(410, 0)(2410);
  assert.equal(put.change(2415), 15, "nor does another deposit");
  put.begin(2415, 0);
  assert.equal(put.change(3000), undefined);
  put.begin(3000, 0)(Number.NaN);
  assert.equal(put.change(3000), undefined, "no price, so no change");
  assert.deepEqual([12_300_000, -4_000, 0, -12_300_000].map(changeOf), ["+$1.23", "+$0.00", "+$0.00", "−$1.23"]);
});

test("a limit price far through the market says so, and one beside it does not", () => {
  assert.match(farOf(true, 10_300, 10_000), /2% above the best offer/);
  assert.match(farOf(false, 9_700, 10_000), /2% below the best offer/);
  for (const quiet of [farOf(true, 10_200, 10_000), farOf(true, 5_000, 10_000), farOf(false, 20_000, 10_000), farOf(true, 10_300)]) assert.equal(quiet, "");
});

test("what is put in later is no gain, and a cash-out that is under way keeps its word", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (at: string) => kept.get(at) ?? null, setItem: (at: string, to: string) => void kept.set(at, to), removeItem: (at: string) => void kept.delete(at) };
  const putIn = startPutIn(() => "me", () => storage);
  putIn.add(50);
  assert.equal(putIn.change(100), undefined, "of one of whom nothing is known, nothing is told");
  putIn.begin(0, 0)(100);
  putIn.add(50);
  assert.equal(putIn.change(160), 10);
  const settle = putIn.begin(160);
  putIn.add(50);
  // 100 left, and the 50 that are still to come are told with what there is.
  settle(60 + 50);
  assert.equal(putIn.change(60 + 50), 10);
  putIn.add(NaN);
  assert.equal(putIn.change(110), undefined);
});
