import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SILENT_MS } from "../../../gateway/src/prices.ts";
import { askedIn, chosen, COLUMN, COLUMNS, DOLLAR, exactly, fillIn, followBoth, Heights, inUnits, KEPT, LEAD, leastFor, lineOf, linkTo, marketIn, mostAsked, PAIRS, SLIPS, STAKES, WAIT } from "./market.ts";

test("sales end at the same time on every board, and before anybody can know a price of the column", () => {
  for (const pair of Object.values(PAIRS)) assert.ok(!("lead" in pair), `${pair.name} has no time of its own`);
  // A price lands this long after it was heard at most, and the contract sells on it for so long.
  const stale = /const STALE: u64 = SECOND \/ (\d);/.exec(readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8"))![1];
  assert.ok(SILENT_MS + 1000 / Number(stale) <= LEAD * 1000);
});

test("a tap counts after a drop of 30%, or of half on a long shot, which never counts at less than a likelier square may", () => {
  assert.deepEqual([105, 200, 500, 501, 510, 699, 700, 710, 3000, 10_000].map((pays) => leastFor(pays)), [73, 140, 350, 350, 350, 350, 350, 355, 1500, 5000]);
  assert.deepEqual(SLIPS.map((slip) => [slip, leastFor(3000, slip)]), [[30, 2100], [40, 1800], [50, 1500]]);
  const kept = /const KEPT_ODDS: u32 = (\d+);/.exec(readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8"))![1];
  assert.equal(Number(kept), KEPT);
  // The contract takes no tap whose limit is above that at its arrival, so each choice needs room for a fall on the way.
  for (const slip of [undefined, ...SLIPS]) for (let pays = 105; pays <= 10_000; pays++) {
    assert.ok(leastFor(pays, slip) <= mostAsked(Math.floor(pays * 0.9)), `${slip} at ${pays}`);
  }
});

test("a choice of an earlier visit goes on if it is still offered, and is said if not", () => {
  assert.deepEqual(["100", "30", "20", "10", "", null, "none"].map(chosen), [{ slip: undefined, gone: 100 }, { slip: 30, gone: 0 }, { slip: undefined, gone: 20 }, { slip: undefined, gone: 10 }, ...Array(3).fill({ slip: undefined, gone: 0 })]);
});

test("every stake is a whole number of units", () => {
  assert.deepEqual(STAKES.map(inUnits), [DOLLAR / 10n, DOLLAR, 5n * DOLLAR]);
});

test("the page goes by the contract's own limits", () => {
  const source = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
  const theirs = (name: string) => Number(source.match(new RegExp(`const ${name}: u64 = (\\d+)`))![1]);
  assert.deepEqual([WAIT, COLUMN, COLUMNS], ["WAIT", "COLUMN", "COLUMNS"].map(theirs));
});

test("columns keep their heights, and one not known yet has the latest", () => {
  const heights = new Heights(10n);
  assert.deepEqual([heights.at(5), heights.has(5)], [10, false]);
  heights.set(7, 20);
  heights.set(6, 30);
  assert.deepEqual([5, 6, 7, 8].map((column) => heights.at(column)), [20, 30, 20, 20]);
  heights.set(120, 50);
  assert.deepEqual([heights.has(7), heights.at(120)], [false, 50]);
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
  const bet = { market: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", column: 359685840, row: 4850, height: 2_000_000_000, end: "won" };
  for (const isXlm of [false, true]) {
    const { pathname, search, hash } = new URL(linkTo(bet, isXlm), "https://tapline.trade");
    assert.deepEqual([pathname, hash, new URLSearchParams(search).get("board")], ["/fair-play/", "#check", isXlm ? "xlm" : null]);
    assert.deepEqual(askedIn(search), bet);
  }
  assert.equal(askedIn(""), undefined);
  assert.equal(askedIn("?column=x&row=1&height=5"), undefined);
  assert.equal(askedIn("?column=5&row=1"), undefined, "nobody knows its prices");
  for (const cut of ["?column=5&height=5", "?column=5&row=&height=5"]) assert.equal(askedIn(cut), undefined, `${cut} is not row 0`);
  assert.equal(askedIn("?column=5&row=0&height=5")!.row, 0);
  assert.equal(askedIn("?column=5&row=1&height=5")!.market, "", "so it is no market's of today");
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

test("a page that is up when the other board opens follows both from then on", async (t) => {
  let named: object | undefined;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/market-xlm.json");
    return named ? Response.json(named) : new Response("<html>", { status: 404 });
  });
  const pass = async () => {
    t.mock.timers.tick(15_000);
    await new Promise(setImmediate);
  };
  const said: unknown[] = [];
  const follow = (other?: string) => {
    said.push(other ?? "alone");
    return () => said.push(`no more ${other ?? "alone"}`);
  };
  followBoth("market-xlm.json", undefined, follow);
  await pass();
  assert.deepEqual(said, ["alone"]);
  named = { app: "XLM" };
  await pass();
  await pass();
  assert.deepEqual(said, ["alone", "no more alone", "XLM"]);
  followBoth("market-xlm.json", "XLM", follow);
  named = { app: "NEW" };
  await pass();
  assert.deepEqual(said.slice(3), ["XLM"], "a new session is not for this to see");
});
