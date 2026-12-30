import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const range = (all: number[]) => [...new Set([Math.min(...all), Math.max(...all)].map((n) => n.toFixed(0)))].join(" to ");

interface Case { where: string; name: string; all: number; maker: number; share: number }
/** The cases of a recorded output, each with the place of the engine's folder. */
const cases = (path: string): Case[] => text(path).split("\n== ").slice(1).filter((run) => run.includes(" calls a second")).flatMap((run) => {
  const where = /, (disk|memory), starts/.exec(run)![1]!;
  return run.split(/\n(?=(?:A maker|The maker|\d+ people) )/).slice(1).map((one) => ({
    where, name: /^(.*): \d+ calls a second/.exec(one)![1]!, all: Number(/: (\d+) calls a second/.exec(one)![1]),
    maker: Number(/the maker: ([\d.]+) calls/.exec(one)?.[1]), share: Number(/the maker had ([\d.]+)%/.exec(one)?.[1]),
  }));
});
const [rates, long, shares] = ["rate", "long", "share"].map((name) => cases(`evidence/book-${name}.txt`)) as [Case[], Case[], Case[]];
const some = (of: Case[], name: RegExp, where = "") => {
  const found = of.filter((one) => one.where.includes(where) && name.test(one.name));
  assert.ok(found.length > 1, `${name} ${where}`);
  return found;
};
const rate = (name: RegExp, where: string) => range(some(rates, name, where).map((one) => one.all));
const makers = (of: Case[], where: string) => range(some(of, /^The maker/, where).map((one) => one.maker));
const share = (name: RegExp) => range(some(shares, name).map((one) => one.share));
/** All calls a second in the long runs, and the time of a flush, over each 10 s at one of the disk's two speeds. */
const spells = [...text("evidence/book-long.txt").matchAll(/^  \d+ \| ([\d.]+) \|(?:[^|]+\|){7} [\d.]+, ([\d.]+) \|/gm)].map(([, all, ms]) => ({ all: Number(all), ms: Number(ms) }));
const speed = (at: (ms: number) => boolean) => {
  const found = spells.filter(({ ms }) => at(ms)), mean = (of: "all" | "ms") => found.reduce((sum, one) => sum + one[of], 0) / found.length;
  return { all: mean("all").toFixed(0), ms: mean("ms").toFixed(1), count: found.length };
};
const quick = speed((ms) => ms < 2), slow = speed((ms) => ms >= 3);

const [alone, ten, fifty, beside] = [/^A maker/, /^10 people/, /^50 people/, /^The maker/] as const;
const [both, one, none, two] = [/with 16 offers and both/, /with 16 offers and one/, /the same 16 offers/, /with 2 offers/].map(share);
const line = (path: string, holds: string) => text(path).split("\n").find((it) => it.includes(holds))!;
const flat = (path: string) => text(path).replace(/\s+/g, " ").replace(/\]\([^)]*\)|\[|<[^>]+>/g, "");
const onDisk = range([...some(rates, beside, "disk"), ...some(long, beside)].map((it) => it.maker));

test("the long runs have both speeds of the disk, and the short ones only the quick one", () => {
  assert.equal(spells.length, 108);
  assert.ok(quick.count > 40 && slow.count > 40);
  assert.equal(rate(beside, "disk"), quick.all);
});

test("each figure about calls that change the book is the recorded one", () => {
  const mixed = `it got ${onDisk}, of ${quick.all} in all, and of ${slow.all} while the disk was slower`;
  const odds = `${none} of 100 calls when it placed the same offers again, which moves no tokens. It got ${both} when its calls moved both tokens, and ${two} with only 2 offers.`;
  const said: [where: string, words: string, sentences: string[]][] = [
    ["README.md", flat("README.md"), [`a maker alone got ${rate(alone, "disk")} such calls a second while the disk was quick`, mixed]],
    ["Exchange's README", flat("apps/exchange/README.md"), [`a maker alone got ${rate(alone, "disk")} calls a second through while the disk was quick`, mixed]],
    ["Limits", flat("site/docs/reference/limits/index.html"), [
      `a maker alone changed Exchange's book ${rate(alone, "disk")} times a second while the PC's disk was quick`,
      `it got ${onDisk} calls through, of ${quick.all} in all, and of ${slow.all} while the disk was slower`,
    ]],
    ["Exchange's page", flat("site/use/exchange/index.html"), [
      `a maker alone got ${rate(alone, "disk")} such calls a second while the disk was quick, or ${rate(alone, "memory")} with the engine's folder in memory`,
      `${mixed}, or ${makers(rates, "memory")} of ${rate(beside, "memory")} in memory`,
      `a maker with 16 offers got ${odds}`,
    ]],
    ["evidence, book-rate", line("evidence/README.md", "(book-rate.txt)"), [
      `book ${rate(alone, "disk")} times a second on a PC`, `get ${rate(ten, "disk")} calls a second through`, `it is ${rate(beside, "disk")} in all, and ${makers(rates, "disk")} of them are the maker's`,
      `it is ${rate(alone, "memory")} for the maker, ${rate(ten, "memory")} for the ten, and ${rate(beside, "memory")} with ${makers(rates, "memory")} of the maker's`,
      `50 people get ${rate(fifty, "disk")}, and ${rate(fifty, "memory")} in memory`,
    ]],
    ["evidence, book-long", line("evidence/README.md", "(book-long.txt)"), [
      `get ${quick.all} calls a second in all while that PC's disk takes ${quick.ms} ms for a flush, and ${slow.all} while it takes ${slow.ms}. ${makers(long, "")} of them are the maker's`,
    ]],
    ["evidence, book-share", line("evidence/README.md", "(book-share.txt)"), [
      `${none} of 100 calls are a maker's if it places the same 16 offers again`, `it's ${one} if they move one, and ${both} if they move both`, `instead of 16 it gets ${two}`,
    ]],
  ];
  for (const [where, words, sentences] of said) for (const sentence of sentences) assert.ok(words.includes(sentence), `${where}: ${sentence}`);
});
