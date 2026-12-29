// After `backtest.py --write`: prices the squares of contract/tests/unknown.txt anew by the page's odds, in rows of the height that the odds are fitted on. The contract's tests then hold it to the same.
import { readFileSync, writeFileSync } from "node:fs";
import { BARE, multiplier } from "../src/odds.ts";

const file = new URL("../contract/tests/unknown.txt", import.meta.url);
const priced = readFileSync(file, "utf8").trim().split("\n").flatMap((line) => {
  const n = line.split(" ");
  const [price, fast, slow, low, high] = n.map(Number) as [number, number, number, number, number];
  const [starts, wait, row] = n.slice(11, 14).map(Number) as [number, number, number];
  const then = n.slice(5, 11).map((p) => (p === "-" ? undefined : Number(p)));
  const pays = multiplier({ price, fast, slow, low, high, then }, starts / 5, wait, row, { row: 500_000_000n, ...BARE, thin: 15n });
  return pays ? [[...n.slice(0, 14), pays].join(" ")] : [];
});
writeFileSync(file, `${priced.join("\n")}\n`);
