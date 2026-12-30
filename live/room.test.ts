import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { realClock } from "../gateway/src/clock.ts";
import { startBridge } from "../gateway/src/bridge.ts";

test("the alarm goes by the pace of the last day, and by what is left", async (t) => {
  let room: object = {};
  let files: Record<string, object> = {};
  const server = createServer(({ url }, res) => void (url === "/status" ? res.end(JSON.stringify({ block: 7, resting: true, ...room })) : files[url!] ? res.end(typeof files[url!] === "string" ? files[url!] : JSON.stringify(files[url!])) : res.writeHead(404).end())).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, file = join(mkdtempSync(join(tmpdir(), "room-")), "seen");
  /** What it says with so much free, after it saw these: hours ago, and GB. */
  let more: object = {};
  const says = (freeGb: number, seen: [number, number][], memory?: number, at = url, keep = file, ...pages: string[]) => {
    room = { freeGb, memory, ...more };
    // At each question, as they can take minutes on a busy computer.
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(file, seen.map(([hours, gb]) => `${now - hours * 3600} ${gb}\n`).join(""));
    return new Promise<string>((ok, no) => execFile("sh", [join(import.meta.dirname, "room.sh"), at, keep, ...pages], (e, out) => (e ? no(e) : ok(out.trim()))));
  };
  assert.equal(await says(160, []), "ok: 160 GB free, no growth to tell yet, an unknown part of the memory in use");
  assert.equal(await says(158, [[20, 160]], 0.02), "ok: 158 GB free, 61.7 days until it slows down, 2% of the memory in use");
  const members = ["a", "b", "c", "d"].map((key) => ({ key }));
  const signs = async (on: number, refusing = 0) => {
    more = { council: { threshold: 4, members, on, refusing } };
    const said = await says(158, [[20, 160]], 0.02);
    more = {};
    return said;
  };
  assert.match(await signs(4), /^ok: .*2% of the memory in use$/);
  assert.match(await signs(3), /^soon: .*, 1 of the council's 4 away$/);
  assert.match(await signs(2), /^now: .*only 2 of the council are at work and 3 have to sign$/);
  assert.match(await signs(3, 1), /^now: .*1 of the council signs nothing more/);
  // Ten days, and five.
  assert.match(await says(110, [[12, 115]]), /^ok: 110 GB free, 10\.0 days/);
  assert.match(await says(109, [[12, 114]]), /^soon: 109 GB free, 9\.9 days/);
  assert.match(await says(60, [[12, 65]]), /^soon: 60 GB free, 5\.0 days/);
  assert.match(await says(59, [[12, 64]]), /^now: 59 GB free, 4\.9 days/);
  // The last day starts 24 hours ago.
  assert.match(await says(130, [[25, 400], [23, 132]]), /^ok: 130 GB free, 57\.5 days/);
  assert.equal(readFileSync(file, "utf8").split("\n").length, 3);
  const day = Array.from({ length: 143 }, (_, i): [number, number] => [(143 - i) / 6, 150 - Math.floor(i / 7)]);
  assert.match(await says(129, day), /^soon: 129 GB free, 5\.6 days/);
  // One GB less in a short time can be next to nothing, and a fast fill is told at once.
  assert.match(await says(45, [[1, 46]]), /^ok: 45 GB free, no growth to tell yet/);
  assert.match(await says(66, [[5, 90]]), /^now: 66 GB free, 0\.6 days/);
  // Room that was freed, at once or bit by bit, and a bigger disk take nothing off the pace.
  assert.match(await says(195, [[12, 40], [7, 200]]), /^ok: 195 GB free, 18\.5 days/);
  assert.match(await says(46, [[12, 60], [6, 50], [1, 40]]), /^now: 46 GB free, 0\.9 days/);
  const freed = Array.from({ length: 21 }, (_, i): [number, number] => [15 - i / 6, 20 + 4 * i]);
  assert.match(await says(54, [...freed, [6, 77]]), /^now: 54 GB free, 0\.6 days/);
  // Up and down by one is rounding.
  assert.match(await says(45, Array.from({ length: 140 }, (_, i) => [(140 - i) / 6, 45 + (i % 2)])), /^ok: 45 GB free, no growth to tell yet/);
  assert.match(await says(30, [[12, 30]]), /^ok: 30 GB free/);
  assert.match(await says(29, [[12, 29]]), /^now: 29 GB free/);
  assert.match(await says(8, [[12, 20]]), /^now: 8 GB free, 0\.0 days/);
  // A session that lets old blocks go fills its disk by 3 GB and gets them back, each hour, so only what is free counts.
  const upAndDown = Array.from({ length: 138 }, (_, i): [number, number] => [(138 - i) / 6, 191 - Math.round((i % 6) / 2)]);
  assert.match(await says(188, upAndDown), /^now: 188 GB free, \d\.\d days/, "it would never end, and is told as if it did");
  const kept = async (note: object, env?: string) => {
    more = note;
    if (env) process.env.KEEP_HOURS = env;
    const all = [await says(188, upAndDown)];
    // It fills by five an hour.
    for (const free of [30, 29, 9, 1]) all.push(await says(free, Array.from({ length: 10 }, (_, i) => [10 - i, free + 50 - i * 5])));
    delete process.env.KEEP_HOURS;
    more = {};
    return all.map((said) => said.split(", an unknown")[0]);
  };
  const byRoom = [["ok", 188], ["ok", 30], ["now", 29], ["now", 9], ["now", 1]].map(([word, free]) => `${word}: ${free} GB free, the blocks of the last 24 hours are kept`);
  assert.deepEqual(await kept({ keepHours: 24 }), byRoom);
  assert.deepEqual(await kept({}, "24"), byRoom,"an older gateway doesn't tell, so whoever runs this does");
  assert.match(await says(100, [], 0.3), /^ok: /);
  more = { link: { waiting: 0, seconds: 0, refused: 0, heard: 1, index: 300 } };
  assert.match(await says(100, []), /^now: .*, the engine's index of events is five minutes behind$/);
  more = {};
  assert.match(await says(100, [], 0.5), /^soon: /);
  assert.match(await says(100, [], 0.31), /^soon: /);
  assert.match(await says(100, [], 0.51), /^now: 100 GB free, no growth to tell yet, 51% of the memory in use$/);
  assert.equal(await says(100, [], 0, "http://127.0.0.1:1"), "now: http://127.0.0.1:1 doesn't answer");
  // Whoever is owed money has to be paid.
  const [cashOuts, link] = [{ waiting: 1, seconds: 299, failed: 418, noTrustline: 200, tooLittle: 100, fullOrFrozen: 109 }, { waiting: 400, seconds: 299, refused: 400, heard: 1, results: { seconds: 3 } }];
  more = { cashOuts, link };
  assert.match(await says(100, [], 0), /^ok: .* 0% of the memory in use$/);
  // Results are only posted when there are new ones, which says nothing of the commits.
  more = { cashOuts, link: { ...link, results: { seconds: 4000 } } };
  assert.match(await says(100, [], 0), /^ok: .* 0% of the memory in use$/);
  more = { cashOuts: { ...cashOuts, held: true }, link };
  assert.match(await says(100, [], 0), /^now: 100 GB free, .* in use, payouts are held as the hub's books have less than the session owes$/);
  more = { cashOuts: { ...cashOuts, seconds: 300 }, link };
  assert.match(await says(100, [], 0), /^now: .* in use, someone has waited five minutes for a payout$/);
  more = { cashOuts: { ...cashOuts, failed: 419 }, link };
  assert.match(await says(100, [], 0), /^now: .* in use, Stellar refuses 10 payouts for no known reason$/);
  // Until it opens again, by the owner's own limit.
  const closed = { CDLZ: { why: "limit", seconds: 40_000 }, CAAA: { why: "limit", seconds: 40_000 } };
  more = { cashOuts: { ...cashOuts, closed }, link };
  assert.match(await says(100, [], 0), /^ok: /);
  more = { cashOuts: { ...cashOuts, seconds: 300, closed }, link };
  assert.match(await says(100, [], 0), /^now: .* in use, someone has waited five minutes for a payout$/);
  more = { cashOuts, link: { ...link, seconds: 300, heard: 300 } };
  assert.match(await says(100, [], 0), /^now: .* in use, no commit has landed on Stellar for five minutes, nothing was heard from Stellar for five minutes$/);
  more = { cashOuts, link: { ...link, results: { seconds: 3, failing: 299 } } };
  assert.match(await says(100, [], 0), /^ok: /);
  more = { cashOuts, link: { ...link, results: { seconds: 3, failing: 300 } } };
  assert.match(await says(100, [], 0), /^now: .* in use, no results have reached Stellar for five minutes \(if somebody asks for a sign of life, the operator can be closed after a day of that\)$/);
  // What it reads of the link is what a gateway says of it.
  const bridge = startBridge({ clock: realClock, client: {}, stellar: {}, calls: {}, tokens: [], progress: { bundles: [], offers: [], releases: [], takenBack: [] }, save() {}, report() {} } as never);
  const its = bridge.health();
  void bridge.stop().catch(() => {});
  const read = [...readFileSync(join(import.meta.dirname, "room.sh"), "utf8").matchAll(/late link\.(\w+) /g)].map(([, field]) => field!);
  // gateway/src/main.ts adds the index when it's behind.
  assert.deepEqual(read, ["seconds", "index", "read", "heard"]);
  assert.deepEqual(read.filter((field) => !(field in its)), ["index"]);
  more = { cashOuts, link: its };
  assert.match(await says(100, [], 0), /^ok: .* 0% of the memory in use$/);
  more = { cashOuts, link, noPrice: ["BTC/USD", "XLM/USD"] };
  assert.match(await says(100, [], 0), /^now: .* in use, no price for BTC\/USD,XLM\/USD in the last minute\. If the exchanges are too far apart, it comes back by itself$/);
  // The programs of the apps.
  more = { cashOuts, link };
  const pages = ["coin", "shop"].map((name) => `${url}/${name}`);
  files = { "/coin/alive.json": { at: Date.now() - 240_000 }, "/shop/shop.json": { app: "a", address: "b", at: Date.now() } };
  assert.match(await says(100, [], 0, url, file, ...pages), /^ok: .* in use$/);
  files["/coin/alive.json"] = { at: Date.now() - 310_000 };
  assert.match(await says(100, [], 0, url, file, ...pages), /^now: .* in use, the program of \S+\/coin hasn't done all its jobs for five minutes$/);
  // A clock that was ahead. A few minutes are only two clocks that differ.
  files["/coin/alive.json"] = { at: Date.now() + 200_000 };
  assert.match(await says(100, [], 0, url, file, ...pages), /^ok: .* in use$/);
  files["/coin/alive.json"] = { at: Date.now() + 86_400_000 };
  assert.match(await says(100, [], 0, url, file, ...pages), /^now: .* in use, a time that \S+\/coin tells is later than now, [^,]*$/);
  // In whatever order its values stand.
  files["/coin/alive.json"] = { at: Date.now() - 200_000, was: { at: 5 } };
  assert.match(await says(100, [], 0, url, file, ...pages), /^ok: .* in use$/);
  files = { "/shop/shop.json": { app: "a", address: "b", at: 0 } };
  assert.match(await says(100, [], 0, url, file, ...pages), /^now: .*\/coin hasn't .*\/shop hasn't done all its jobs for five minutes$/);
  // Budget's page has no alive.json, and one that runs from its sources answers with itself.
  files = { "/shop/alive.json": "<!doctype html>" as never, "/shop/shop.json": { at: Date.now() } };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^ok: .* in use$/);
  // What is on Stellar is renewed by a setup every 20 minutes. A page without a program has nothing else.
  const [now, old] = [Date.now(), Date.now() - 10_900_000];
  files = { "/shop/shop.json": { at: now }, "/shop/app-kept.json": { at: now - 10_000_000, alone: false } };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^ok: .* in use$/);
  files["/shop/app-kept.json"] = { at: now + 86_400_000, alone: false };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^now: .* in use, a time that \S+\/shop tells is later than now, /);
  files["/shop/app-kept.json"] = { at: old, alone: false };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^now: .* in use, the contracts of \S+\/shop on Stellar were not renewed for three hours, which stops their commits in a week or two$/);
  files = { "/shop/app-kept.json": { at: now, alone: false } };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^now: .*\/shop hasn't done all its jobs for five minutes$/);
  files = { "/shop/counter-kept.json": { at: now, alone: true }, "/shop/oracle-kept.json": { at: now, alone: true } };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^ok: .* in use$/);
  files["/shop/counter-kept.json"] = { at: old, alone: true };
  assert.match(await says(100, [], 0, url, file, pages[1]!), /^now: .* were not renewed for three hours, which stops their commits in a week or two$/);
  more = { cashOuts, link: { ...link, longest: 3600, read: 300 } };
  assert.match(await says(100, [], 0), /^now: .* in use, what the session sends to Stellar was not read for five minutes$/);
  // The results have seconds of their own, and nothing in them hides what comes after.
  more = { cashOuts, link: { seconds: 0, results: { seconds: 400, failing: 299 }, heard: 1 } };
  assert.match(await says(100, [], 0), /^ok: /);
  more = { cashOuts, link: { seconds: 0, results: { seconds: 400, failing: 300 }, heard: 1 } };
  assert.match(await says(100, [], 0), /^now: .* in use, no results have reached Stellar for five minutes \(if somebody asks for a sign of life, the operator can be closed after a day of that\)$/);
  more = { cashOuts, link: { ...link, newKeys: 5_000_000 } };
  assert.match(await says(100, [], 0), /^now: .* in use, other keys were announced on the hub to sign for this operator$/);
  more = { cashOuts, link: { heard: 1, results: { seconds: 3 }, index: 900 } };
  assert.match(await says(100, [], 0), /^now: .* in use, the engine's index of events is five minutes behind$/);
  more = { cashOuts, link: { seconds: 900, results: { seconds: 3 }, heard: 1 } };
  assert.match(await says(100, [], 0), /^now: .* in use, no commit has landed on Stellar for five minutes$/);
  more = { cashOuts, link: { seconds: 0, results: { seconds: 0 }, heard: 300 } };
  assert.match(await says(100, [], 0), /^now: .* in use, nothing was heard from Stellar for five minutes$/);
  // All that a session can tell, in its order.
  const whole = (seconds: number, heard: number, failing = 2, newKeys?: number) => ({
    council: { threshold: 2, members: [{ url: "https://a.example", key: "7Qhn" }] }, tokens: [{ symbol: "XLM", stellar: "CDLZ", engine: "8uwD" }],
    cashOuts: { waiting: 1, seconds, failed: 1, held: false, closed },
    link: { waiting: 1, seconds: 2, longest: 2, refused: 1, againstRules: 1, heard, read: 1, over: 900, reset: false, results: { seconds: 900, failing, closeFrom: 900, closed: false }, newKeys },
  });
  more = whole(2, 1);
  assert.match(await says(100, [], 0), /^ok: /);
  more = whole(300, 300);
  assert.match(await says(100, [], 0), /^now: .* in use, someone has waited five minutes for a payout, nothing was heard from Stellar for five minutes$/);
  more = whole(2, 1, 900, 900);
  assert.match(await says(100, [], 0), /^now: .* in use, no results have .* after a day of that\), other keys were announced [^,]*$/);
  more = {};
  // It still tells what it can when it can't write.
  mkdirSync(file.replace("seen", "folder"));
  assert.match(await says(100, [], 0, url, file.replace("seen", "folder")), /^now: .*folder can't be written$/);
  mkdirSync(`${file}.new`);
  assert.equal(await says(100, []), `now: 100 GB free, no growth to tell yet, an unknown part of the memory in use, but ${file} can't be written`);
});
