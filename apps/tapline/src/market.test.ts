import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SILENT_MS } from "../../../gateway/src/prices.ts";
import { askedIn, DOLLAR, exactly, inUnits, LEAD, leastOf, linkTo, marketIn, PAIRS, STAKES } from "./market.ts";

test("sales end at the same time on every board, and before anybody can know a price of the column", () => {
  for (const pair of Object.values(PAIRS)) assert.ok(!("lead" in pair), `${pair.name} has no time of its own`);
  // A price lands this long after it was heard at most, and the contract sells on it for so long.
  const stale = /const STALE: u64 = SECOND \/ (\d);/.exec(readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8"))![1];
  assert.ok(SILENT_MS + 1000 / Number(stale) <= LEAD * 1000);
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
