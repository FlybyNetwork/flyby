import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lost, report } from "../../evidence/quote-case.ts";

const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const output = text("evidence/quote-case.txt"), page = text("site/use/exchange/index.html");
const COLUMNS = ["half", "always", "end", "soon", "best", "quicker"] as const;
type Row = Record<(typeof COLUMNS)[number], { day: number; trades: number }>;

/** By a taker's costs and the offers' distance, both in percent. */
const rows = new Map(output.split("\nTakers with ").slice(1).flatMap((block) => {
  const cost = Number(/^costs of ([\d.]+)%/.exec(block)?.[1] ?? 0);
  return [...block.matchAll(/^ +([\d.]+)%\|(.*)$/gm)].map(([, edge, cells]) => {
    const found = [...cells!.matchAll(/([\d.]+) ±[\d.]+ +(\d+)/g)].map(([, day, trades]) => ({ day: Number(day), trades: Number(trades) }));
    return [`${cost} ${Number(edge)}`, Object.fromEntries(COLUMNS.map((name, i) => [name, found[i]!])) as Row] as const;
  });
}));
const row = (edge: number, cost = 0) => rows.get(`${cost} ${edge}`)!;
// Cents would be more than two days of prices can tell.
const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const between = (a: number, b: number) => (a > 0 && Math.max(a, b) < 1 ? "under $1" : dollars(a) === dollars(b) ? dollars(a) : `${dollars(a)} to ${dollars(b)}`);
const ledger = (r: Row) => between(r.half.day, r.always.day), session = (r: Row) => between(r.soon.day, r.end.day);
/** Whether moving every 250 ms costs less than once a ledger, whichever takers come: if not, it can cost more or less. */
const helps = (r: Row) => Math.max(r.soon.day, r.end.day) < r.half.day;
const canBeEither = (r: Row) => !helps(r) && Math.min(r.soon.day, r.end.day) < r.always.day;

test("what takers cost a maker is right on prices made up by hand", () => {
  // In dollars at 0.2% from the price, $1,000 on each side, and a move each 100 ms.
  const sum = (prices: [at: number, price: number][], way: Parameters<typeof lost>[1], cost = 0) => {
    const record = { times: prices.map(([at]) => at), prices: prices.map(([, price]) => price) };
    const { day, trades } = lost(record, way, 0.002, cost), days = (record.times.at(-1)! - record.times[0]!) / 86_400_000;
    return [Number((day * days).toFixed(4)), trades];
  };
  const up: [number, number][] = [[0, 1], [20, 1.004], [40, 1.01], [100, 1.005]];
  assert.deepEqual(sum(up, { every: 100, when: "end" }), [3, 1]);
  assert.deepEqual(sum(up, { every: 100, when: "soon" }), [2, 1]);
  assert.deepEqual(sum(up, { every: 100, when: "best" }), [8, 1]);
  // With costs of 0.4% the first price that pays is the best one, and the last pays nobody.
  assert.deepEqual(sum(up, { every: 100, when: "soon" }, 0.004), [8, 1]);
  assert.deepEqual(sum(up, { every: 100, when: "end" }, 0.004), [0, 0]);
  // Both offers, one after the other, and new ones at the next move.
  assert.deepEqual(sum([[0, 1], [30, 1.01], [60, 0.99], [100, 1]], { every: 100, when: "soon" }), [16, 2]);
  assert.deepEqual(sum([[0, 1], [100, 1.01], [200, 1.01]], { every: 100, when: "end" }), [8, 1]);
  // A maker that comes 50 ms later than the takers still has its old offers then.
  assert.deepEqual(sum([[0, 1], [100, 1], [140, 1.01], [150, 1.01]], { every: 100, when: "end" }), [0, 0]);
  assert.deepEqual(sum([[0, 1], [100, 1], [140, 1.01], [150, 1.01]], { every: 100, when: "end", late: 50 }), [8, 1]);
  // Without a price in between, that time is left out.
  assert.deepEqual(sum([[0, 1], [20, 1.01], [40, 0], [60, 1.01], [100, 1.01]], { every: 100, when: "best" }), [0, 0]);
});

test("the output on file is the script's own", () => {
  assert.equal(output.split("\n$ node evidence/quote-case.ts\n")[1], report());
});

test("each figure about moving offers stands where it belongs, and nothing else does", () => {
  assert.equal(rows.size, 21);
  const fees = `$${/or \$([\d.]+) a day/.exec(output)![1]}`;
  const said = {
    "the page": [page.split('id="how-often"')[1]!.split("</section>")[0]!, [
      ...[0.005, 0.01, 0.02, 0.05, 0.1, 0.2].map((edge) => `<tr><td>${edge}%</td><td data-in="Once a ledger">${ledger(row(edge))}</td><td data-in="Every 250 ms">${session(row(edge))}</td></tr>`),
      `If that's 0.1%, the amounts at 0.05% are ${ledger(row(0.05, 0.1))} once a ledger, and ${session(row(0.05, 0.1))} every 250 ms.`,
      `If it's 0.02%, they are ${ledger(row(0.05, 0.02))}, and ${session(row(0.05, 0.02))}, and moving more often helps at 0.005% too: ${session(row(0.005, 0.02))}, and ${ledger(row(0.005, 0.02))} once a ledger.`,
      `takers who trade at the price of its next move take ${dollars(row(0.05).quicker.day)} a day at 0.05% every 250 ms, still less than once a ledger. At 0.02% they take ${dollars(row(0.02).quicker.day)}, which can be more.`,
      `Stellar's fees for a move of both offers in every ledger are only ${fees} a day.`,
      `${ledger(row(0.2))} at 0.2% rests on ${row(0.2).always.trades} trades at most, ${session(row(0.1))} at 0.1% on ${Math.max(row(0.1).soon.trades, row(0.1).end.trades)}, and ${session(row(0.05, 0.1))} with costs of 0.1% on a single one.`,
    ]],
    "evidence/README.md": [text("evidence/README.md").split("\n").find((line) => line.includes("(quote-case.txt)"))!, [
      `at 0.05% from XLM's, takers on a newer price who have no costs take ${session(row(0.05))} a day from it if it moves every 250 ms, and ${ledger(row(0.05))} if it moves once a ledger.`,
      `If they have costs of 0.1%, that's ${session(row(0.05, 0.1))}, from a single trade, and ${ledger(row(0.05, 0.1))}.`,
      `At 0.005% moving more often doesn't have to help: ${session(row(0.005))}, and ${ledger(row(0.005))}.`,
      `At 0.2% it's ${session(row(0.2))}, and ${ledger(row(0.2))}, from ${row(0.2).always.trades} trades at most`,
    ]],
  } satisfies Record<string, [string, string[]]>;
  for (const [where, [words, sentences]] of Object.entries(said)) {
    let rest = words;
    for (const one of sentences) {
      assert.ok(rest.includes(one), `${where}: ${one}`);
      rest = rest.replace(one, () => "");
    }
    assert.deepEqual(rest.match(/\$[\d,.]*\d/g)!.filter((one) => one !== "$1,000"), [], where);
  }
});

test("what the page concludes about moving offers is what the figures show", () => {
  const claims: [sentence: string, isSo: boolean][] = [
    ["At 0.005% and at 0.01% it can cost the maker more or less", canBeEither(row(0.005)) && canBeEither(row(0.01))],
    ["from 0.02% to 0.1%, it helps with both kinds of takers", [0.02, 0.03, 0.05, 0.1].every((edge) => helps(row(edge)))],
    ["The lower figure is for takers who trade as soon as it pays", [0.005, 0.01, 0.02, 0.05, 0.1].every((edge) => row(edge).soon.day < row(edge).end.day)],
    ["takers traded on an offer 6 to 12 times in all 47 hours", row(0.2).half.trades === 6 && row(0.2).always.trades === 12],
    ["with costs of 0.1% on a single one", row(0.05, 0.1).soon.trades === 1 && row(0.05, 0.1).end.trades === 1],
    ["at 0.05% every 250 ms, still less than once a ledger. At 0.02% they", row(0.05).quicker.day < row(0.05).half.day && row(0.02).quicker.day > row(0.02).half.day],
    ["takers take less", [0.02, 0.1].every((cost) => COLUMNS.every((name) => row(0.05, cost)[name].day < row(0.05)[name].day))],
    ["moving more often helps at 0.005% too", helps(row(0.005, 0.02))],
  ];
  for (const [sentence, isSo] of claims) assert.ok(page.includes(sentence) && isSo, sentence);
});
