import assert from "node:assert/strict";
import { test } from "node:test";
import { EACH_SECOND_MS, SILENT_MS } from "../../../gateway/src/prices.ts";
import { askedIn, DOLLAR, exactly, fillIn, inUnits, LEAD, leastOf, lineOf, linkTo, marketIn, PAIRS, STAKES } from "./market.ts";

test("sales end at the same time on every board, and before anybody can know a price of the column", () => {
  for (const pair of Object.values(PAIRS)) assert.ok(!("lead" in pair), `${pair.name} has no time of its own`);
  // A price is posted this long after it was heard at most, and is worth nothing if it lands later than this after that.
  assert.ok(SILENT_MS + EACH_SECOND_MS < LEAD * 1000);
});

test("every stake is a whole number of units", () => {
  assert.deepEqual(STAKES.map(inUnits), [DOLLAR / 10n, DOLLAR, 5n * DOLLAR]);
});

test("a tap takes a tenth less than was seen, and never more off", () => {
  for (let seen = 101; seen <= 5000; seen++) {
    const least = Number(leastOf(seen));
    assert.ok(least * 10 >= seen * 9 && (least - 1) * 10 < seen * 9, `${seen}: ${least}`);
  }
  assert.deepEqual([200, 111, 110, 105].map(leastOf), [180n, 100n, 99n, 95n]);
});

test("a square says exactly what it pays, at every stake and multiplier", () => {
  for (const stake of STAKES)
    for (let pays = 105n; pays <= 2500n; pays++) {
      const won = (inUnits(stake) * pays) / 100n;
      assert.equal(inUnits(Number(exactly(Number(won) / Number(DOLLAR)))), won);
    }
  assert.equal(exactly(0.109), "0.109");
  assert.equal(exactly(1.1), "1.10");
});

test("a board that this session does not have is told apart from trouble with the server", async (t) => {
  const answers = (body: string, status: number) => t.mock.method(globalThis, "fetch", async () => new Response(body, { status }));
  answers('{"hub":"C","operator":1,"app":"A"}', 200);
  assert.deepEqual(await marketIn("market-xlm.json"), { hub: "C", operator: 1, app: "A" });
  answers("", 404);
  assert.equal(await marketIn("market-xlm.json"), undefined);
  answers("<!doctype html>", 200);
  assert.equal(await marketIn("market-xlm.json"), undefined);
  answers("Bad gateway", 502);
  await assert.rejects(marketIn("market-xlm.json"), /502/);
});

test("a result's link says which market and square it was", () => {
  const bet = { market: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", column: 359685840, row: 4850, end: "won" };
  for (const isXlm of [false, true]) {
    const { pathname, search, hash } = new URL(linkTo(bet, isXlm), "https://tapline.trade");
    assert.deepEqual([pathname, hash, new URLSearchParams(search).get("board")], ["/fair-play/", "#check", isXlm ? "xlm" : null]);
    assert.deepEqual(askedIn(search), bet);
  }
  assert.equal(askedIn(""), undefined);
  assert.equal(askedIn("?column=x&row=1"), undefined);
  for (const cut of ["?column=5", "?column=5&row="]) assert.equal(askedIn(cut), undefined, `${cut} is not row 0`);
  assert.equal(askedIn("?column=5&row=0")!.row, 0);
  assert.equal(askedIn("?column=5&row=1")!.market, "", "so it is no market's of today");
});

test("the line from before a visit goes through each second's lowest and highest price, by the shorter way", () => {
  const bars = [{ second: 7, low: 1e8, high: 3e8 }, { second: 8, low: 1e8, high: 2e8 }, { second: 11, low: 5e8, high: 5e8 }];
  assert.deepEqual(lineOf(bars), [[7250, 1], [7750, 3], [8250, 2], [8750, 1], [11_250, 5], [11_750, 5]].map(([at, price]) => ({ at, price })));
  assert.deepEqual(lineOf([]), []);
});

test("what the page missed is filled in from the contract, before what it heard and in the middle", () => {
  const prices = [20_100, 20_900, 27_300].map((at) => ({ at, price: 9 }));
  fillIn(prices, [18, 19, 20, 21, 22, 23, 24, 25, 26, 27].map((second) => ({ second, low: 1e8, high: 1e8 })));
  const at = prices.map((p) => p.at);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.deepEqual(prices.filter(({ price }) => price === 9).map((p) => p.at), [20_100, 20_900, 27_300], "what it heard stays");
  assert(at.every((one, i) => !i || one - at[i - 1]! < 2000), "no hole is left");
  assert.equal(new Set(at).size, at.length);
});
