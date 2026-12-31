import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GAP_MS } from "../../gateway/src/pace.ts";
import { blocksIn } from "../../sdk/src/engine.ts";

const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const range = (all: number[]) => [...new Set([Math.min(...all), Math.max(...all)].map((n) => n.toFixed(0)))].join(" to ");

interface Case { where: string; name: string; all: number; maker: number; share: number; ms: number }
/** The cases of a recorded output, each with the place of the engine's folder. */
const cases = (path: string): Case[] => text(path).split("\n== ").slice(1).filter((run) => run.includes(" calls a second")).flatMap((run) => {
  const where = /, (disk|memory), starts/.exec(run)![1]!;
  return run.split(/\n(?=(?:A maker|The maker|\d+ people) )/).slice(1).map((one) => ({
    where, name: /^(.*): \d+ calls a second/.exec(one)![1]!, all: Number(/: (\d+) calls a second/.exec(one)![1]),
    maker: Number(/the maker: ([\d.]+) calls/.exec(one)?.[1]), share: Number(/the maker had ([\d.]+)%/.exec(one)?.[1]),
    ms: Number(/the disk took ([\d.]+) ms/.exec(one)?.[1]),
  }));
});
const [rates, long, shares, rules] = ["rate", "long", "share", "rule"].map((name) => cases(`evidence/book-${name}.txt`)) as [Case[], Case[], Case[], Case[]];
const some = (of: Case[], name: RegExp, where = "") => {
  const found = of.filter((one) => one.where.includes(where) && name.test(one.name));
  assert.ok(found.length > 1, `${name} ${where}`);
  return found;
};
const rate = (name: RegExp, where: string) => range(some(rates, name, where).map((one) => one.all));
const share = (name: RegExp) => range(some(shares, name).map((one) => one.share));
/** All calls a second in the long runs, the maker's, the flushes for each block, and the time of one, over each 10 s, run by run. */
const runs = text("evidence/book-long.txt").split("\n== ").map((run) =>
  [...run.matchAll(/^  \d+ \| ([\d.]+) \| ([\d.]+) \| (\d+) \|(?:[^|]+\|){5} (\d+), ([\d.]+) \|/gm)].map(([, all, maker, blocks, flushes, ms]) => ({ all: Number(all), maker: Number(maker), each: Number(flushes) / Number(blocks), ms: Number(ms) }))).filter((run) => run.length);
const spells = runs.flat();
const mean = (all: number[]) => all.reduce((sum, one) => sum + one, 0) / all.length;
const speed = (at: (ms: number) => boolean) => {
  const found = spells.filter(({ ms }) => at(ms));
  return {
    all: mean(found.map((one) => one.all)).toFixed(0), ms: mean(found.map((one) => one.ms)).toFixed(1), each: range(found.map((one) => one.each)), count: found.length,
    makers: runs.map((run) => mean(run.filter(({ ms }) => at(ms)).map((one) => one.maker))),
  };
};
const quick = speed((ms) => ms < 2), slow = speed((ms) => ms >= 3);

const [alone, ten, fifty, beside] = [/^A maker/, /^10 people/, /^50 people/, /^The maker/] as const;
const [one, none, two] = [/with 16 offers and one/, /the same 16 offers/, /with 2 offers/].map(share);
/** The maker with 16 offers that move both tokens, beside the ten: the same case is in all three outputs. */
const same = [...some(rates, beside), ...some(shares, /with 16 offers and both/)];
const both = range([...same, ...some(long, beside)].map((it) => it.share || (100 * it.maker) / it.all));
const rule = (name: RegExp) => {
  const calls = (where: string) => range(some(rules, name, where).map((it) => it.maker));
  return { all: range(some(rules, name, "disk").map((it) => it.all)), disk: calls("disk"), memory: calls("memory"), share: range(some(rules, name).map((it) => it.share)) };
};
const kept = rule(/with both sums kept/), asWanted = rule(/as it wants/);
const memory = same.filter((it) => it.where === "memory");
const line = (path: string, holds: string) => text(path).split("\n").find((it) => it.includes(holds))!;
const flat = (path: string) => text(path).replace(/\s+/g, " ").replace(/\]\([^)]*\)|\[|<[^>]+>/g, "");
const onDisk = range([...same.filter((it) => it.ms < 2).map((it) => it.maker), ...quick.makers]);

test("the long runs have both speeds of the disk, and the short ones only the quick one", () => {
  assert.equal(spells.length, 108);
  assert.ok(quick.count > 40 && slow.count > 40);
  assert.equal(rate(beside, "disk"), quick.all);
  assert.equal(quick.each, slow.each);
});

test("each call of the runs had an answer, as the list of the evidence says", () => {
  assert.ok(line("evidence/README.md", "(book-rate.txt)").includes("Every call got one"));
  const unanswered = ["rate", "share", "long"].flatMap((name) => [...text(`evidence/book-${name}.txt`).matchAll(/(\d+) of \d+ had no answer/g)].map(([, none]) => none));
  assert.ok(unanswered.length > 80 && unanswered.every((none) => none === "0"));
});

test("what the list of the evidence says of ten makers is what was recorded", () => {
  const log = text("evidence/book-makers.txt"), all = (what: RegExp) => [...log.matchAll(what)].map(([, n]) => Number(n));
  const took = all(/took effect: \d+ \(([\d.]+)%\)/g), refused = all(/refused: (\d+) /g), offers = all(/^Ten makers with (\d+) offers/gm);
  assert.deepEqual([took.length, refused], [4, [0, 0, 0, 0]]);
  const row = line("evidence/README.md", "(book-makers.txt)");
  for (const words of [
    `${Math.min(...took)} to ${Math.max(...took)}% of the moves took effect, and none was refused`,
    `came ${range(all(/answer: (\d+) ms at the median/g))} ms after a move was due at the median, and within ${range(all(/median, (\d+) ms at most for 95 of 100/g))} ms for 95 of 100`,
    `Each had ${[...new Set(offers)].join(" or ")} offers`,
  ]) assert.ok(row.includes(words), words);
});

test("each figure about calls that change the book is the recorded one", () => {
  const mixed = (calls = "") => `With 10 people who each moved an offer without a pause, ${quick.all} ${calls}ran a second, ${onDisk} of them the maker's, whose every call moved tokens. When the PC's disk was slower, ${slow.all} ran in all`;
  const ours = `Our market maker's calls usually move no tokens. While the disk got slower, it got ${kept.disk} a second, of ${kept.all} in all`;
  const [, offers] = /^A maker with (\d+) offers/m.exec(text("evidence/book-rate.txt"))!, [, looks] = /pollingIntervalMs = (\d+)/.exec(text("sdk/src/engine.ts"))!;
  const limits = text("evidence/engine-limits.txt"), [, atOnce, aSecond] = /^(\d+) calls at once that write one record: (\d+) a second/m.exec(limits)!, [, ran] = /SDK gives them, (\d+) ran/.exec(limits)!;
  const equal = range([...text("evidence/book-share.txt").matchAll(/equal share is ([\d.]+)%/g)].map(([, n]) => Number(n)));
  // Of the maker beside 10 people, in the runs on a disk: all calls, and the maker's own.
  const beside10 = [...text("evidence/book-rate.txt").matchAll(/^== run \d, disk,[^]*?^The maker beside 10 people.*\n([^]*?)^== run/gm)].map(([, said]) => [...said!.matchAll(/took (\d+) ms at the median/g)].map(([, n]) => Number(n)));
  const all = (where: string) => [...rates, ...shares, ...rules].filter((it) => it.where === where).map((it) => it.all);
  const waits = (which: number) => beside10.map((it) => it[which]!);
  const said: [where: string, words: string, sentences: string[]][] = [
    ["README.md", flat("README.md"), [`on a PC's disk ${range([...all("disk"), Number(quick.all), Number(slow.all)])} of them ran a second in all`]],
    ["Exchange's README", flat("apps/exchange/README.md"), [
      `one maker alone got ${rate(alone, "disk")} calls a second on a quick disk, each with all ${offers} offers. ${mixed()}.`,
      `on the quick disk a call took ${range(waits(0))} ms at the median, and ${range(waits(1))} ms for the maker.`, `**Our market maker's calls** ${ours.slice("Our market maker's calls ".length)}.`, `placed the same offers again got ${none} of 100 calls`,
    ]],
    ["Limits", flat("site/docs/reference/limits/index.html"), [
      `one maker alone changed Exchange's book ${rate(alone, "disk")} times a second on a quick disk. ${mixed("calls ")}, as the engine waits for the disk with each block. ${ours}.`,
      `When ${atOnce} came at once, about ${aSecond} a second ran`, `${ran} of ${atOnce} got a turn`, `gives a call ${Number(blocksIn(300n, GAP_MS)).toLocaleString("en")} blocks`,
    ]],
    ["Exchange's page", flat("site/use/exchange/index.html"), [
      `one maker alone got ${rate(alone, "disk")} such calls a second on a quick disk. ${mixed()}. ${ours}`,
      `a maker with 16 offers got ${none} of 100 calls when it placed the same offers again, which moves no tokens. It got ${both} when its calls moved both tokens.`,
    ]],
    ["evidence, book-rate", line("evidence/README.md", "(book-rate.txt)"), [
      `book ${rate(alone, "disk")} times a second on a PC, replacing all ${offers} of its offers`, `answer every ${looks} ms`, `get ${rate(ten, "disk")} calls a second through`, `it is ${rate(beside, "disk")} in all, and ${onDisk} of them are the maker's`,
      `it is ${rate(alone, "memory")} for the maker, ${rate(ten, "memory")} for the ten, and ${range(memory.map((it) => it.all))} with ${range(memory.map((it) => it.maker))} of the maker's`,
      `50 people get ${rate(fifty, "disk")}, and ${rate(fifty, "memory")} in memory`,
    ]],
    ["evidence, book-long", line("evidence/README.md", "(book-long.txt)"), [
      `get ${quick.all} calls a second in all while that PC's disk takes ${quick.ms} ms for a flush, and ${slow.all} while it takes ${slow.ms}. ${range([...quick.makers, ...slow.makers])} of them are the maker's`,
      `asks for ${quick.each} flushes a block at both speeds`,
    ]],
    ["evidence, book-share", line("evidence/README.md", "(book-share.txt)"), [
      `${none} of 100 calls are a maker's if it places the same 16 offers again`, `it's ${one} if they move one, and ${both} if they move both`, `An equal share is ${equal}.`, `instead of 16 it gets ${two}`,
    ]],
    ["evidence, book-rule", line("evidence/README.md", "(book-rule.txt)"), [
      `it gets ${kept.disk} calls a second beside those ten people, and ${asWanted.disk} without that rule. In memory it's ${kept.memory}, and ${asWanted.memory} without. That is ${kept.share} of 100 calls, and ${asWanted.share} without`,
    ]],
  ];
  for (const [where, words, sentences] of said) for (const sentence of sentences) assert.ok(words.includes(sentence), `${where}: ${sentence}`);
});
