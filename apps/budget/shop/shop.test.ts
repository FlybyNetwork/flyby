import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { address } from "../../pretend.ts";
import type { Flyby } from "@flyby/sdk";
import { ThruputError, toBase58 } from "@thruputchain/client";
import { Budgets, budget } from "../src/budget.ts";
import { Buyer } from "../src/buyer.ts";
import { MOST_OPEN, type Payment, payments, PRICE, settled, type Sold } from "../src/shop.ts";
import { type Feed, Files, lifeOf, next, nothing, open, Shop, standing } from "./shop.ts";

/** A feed that has a price in these seconds. Each is worth its own number. */
function feed(has: (second: number) => boolean, newest = 1000) {
  const it = { newest, asked: 0, isDown: false };
  const from: Feed = {
    newest: async () => it.newest,
    range: async (first, seconds) => {
      it.asked++;
      if (it.isDown) throw new Error("The session is away");
      if (seconds > 200) throw new Error("Contract view faulted");
      const found = Array.from({ length: seconds }, (_, i) => first + i).filter((second) => second <= it.newest && has(second));
      return found.length ? { low: found[0]!, high: found.at(-1)! + 0.5 } : undefined;
    },
  };
  return Object.assign(it, { from });
}
const app = "contract";
const folder = () => {
  const root = mkdtempSync(join(tmpdir(), "shop-"));
  return { kept: join(root, "data"), page: join(root, "public"), served: join(root, "dist") };
};
const pay = (block: number, budget = 1, amount = PRICE, order = block * 10): Payment => ({ budget: BigInt(budget), agent: "it", order: BigInt(order), amount, block: BigInt(block) });
/** Under another name, as some tests have a `settled` of their own. */
const paidOrMissed = settled;
const none = { find: async () => {}, standing: async () => [] };
const seconds = (sold: Sold | undefined) => sold?.bought.map(({ second }) => second);

test("each payment gets a second that the budget has not got yet: first the newest, then those before", async () => {
  const prices = feed(() => true), at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(prices.from, files);
  shop.take([pay(1), pay(2), pay(3)]);
  await shop.answer();
  assert.deepEqual(files.read(1n), {
    first: 998, last: 1000, low: 998, high: 1000.5, count: 3, paid: String(3n * PRICE), block: "3", nth: 1,
    bought: [{ by: "it", order: "10", second: 1000, low: 1000, high: 1000.5 }, { by: "it", order: "20", second: 999, low: 999, high: 999.5 }, { by: "it", order: "30", second: 998, low: 998, high: 998.5 }],
  });
  // What has passed meanwhile comes before what is older.
  prices.newest = 1002;
  shop.take([pay(4), pay(5), pay(6)]);
  await shop.answer();
  assert.deepEqual(seconds(files.read(1n)), [1000, 999, 998, 1001, 1002, 997]);
  // Another budget begins anew, and what is known is not asked for again.
  prices.asked = 0;
  shop.take([pay(7, 2)]);
  await shop.answer();
  assert.deepEqual([seconds(files.read(2n)), prices.asked], [[1002], 0]);
});

test("one who paid for many holds up nobody: each budget gets a few answers in turn", async () => {
  const prices = feed(() => true, 5000), at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(prices.from, files);
  const many = Array.from({ length: 1000 }, (_, i) => pay(i + 1));
  shop.take([...many, pay(1001, 2)]);
  assert.equal(await shop.answer(), true);
  assert.deepEqual([files.read(1n)!.count, files.read(2n)!.count], [10, 1]);
  // And who comes while it's at it.
  shop.take([pay(1002, 3)]);
  assert.equal(await shop.answer(), true);
  assert.deepEqual([files.read(1n)!.count, files.read(3n)!.count], [20, 1]);
  let turns = 2;
  while (await shop.answer()) turns++;
  assert.deepEqual([turns, files.read(1n)!.count, files.read(1n)!.paid, shop.isBehind], [99, 1000, String(1000n * PRICE), false]);
});

test("a shop that starts again goes on where it was, and answers nothing twice", async () => {
  const prices = feed(() => true), at = folder(), files = new Files(at.kept, at.page, at.served, app);
  const before = new Shop(prices.from, files);
  before.take([pay(1), pay(2)]);
  await before.answer();
  const shop = new Shop(prices.from, files);
  // The last ones are read again, and one was paid while it was away.
  shop.take([pay(1), pay(2), pay(3)]);
  shop.take([pay(3)]);
  await shop.answer();
  assert.deepEqual(seconds(files.read(1n)), [1000, 999, 998]);
  assert.equal(shop.isBehind, false);
});

test("each payment of one transaction gets its second, also if the shop had time for only some of them before it started again", async () => {
  const prices = feed((second) => second >= 1000), at = folder(), files = new Files(at.kept, at.page, at.served, app);
  const both = [pay(1), pay(2, 1, PRICE, 21), pay(2, 2), pay(2, 1, PRICE, 22), pay(2, 1, PRICE, 22)];
  const before = new Shop(prices.from, files);
  prices.newest = 1001;
  before.take(both);
  before.take(both.slice(1));
  await before.answer();
  assert.deepEqual([files.read(1n)?.count, before.isBehind], [2, true]);
  prices.newest = 1010;
  for (const shop of [new Shop(prices.from, files), new Shop(prices.from, files), before]) {
    shop.take(both);
    shop.take(both.slice(1));
    await shop.answer();
    const sold = files.read(1n)!;
    assert.deepEqual([sold.bought.map(({ order }) => order), new Set(seconds(sold)).size, sold.paid, files.read(2n)?.count], [["10", "21", "22", "22"], 4, String(4n * PRICE), 1]);
    if (shop !== before) continue;
    shop.take([...both.slice(1), pay(3)]);
    await shop.answer();
    assert.equal(files.read(1n)?.count, 5);
  }
});

test("payments that could not be taken, as a file could not be read, are taken the next time", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let found = [pay(1), pay(2), pay(3, 2)];
  const full = t.mock.method(files, "read", () => { throw new Error("too many open files"); });
  const said: object[] = [];
  const stop = open({ follow: () => () => {} }, toBase58(address(1)), shop, files, async () => found.splice(0), none, { report: (event) => said.push(event), alive: () => {} });
  t.after(stop);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  shop.drop(60_000);
  assert.deepEqual([said.length, files.answered], [1, -1n]);
  full.mock.restore();
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual([files.read(1n)?.count, files.read(2n)?.count], [2, 1]);
});

test("a payment that no second is left for waits for the next one", async () => {
  // A session that has just begun.
  const prices = feed((second) => second >= 1000), at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(prices.from, files);
  shop.take([pay(1), pay(2), pay(3)]);
  await shop.answer();
  assert.deepEqual([seconds(files.read(1n)), shop.isBehind], [[1000], true]);
  prices.newest = 1005;
  await shop.answer();
  assert.deepEqual([seconds(files.read(1n)), shop.isBehind], [[1000, 1001, 1002], false]);
});

test("while the session is away nothing is lost, and what was answered before is kept", async () => {
  const prices = feed(() => true), at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(prices.from, files);
  prices.isDown = true;
  shop.take([pay(1)]);
  await assert.rejects(shop.answer(), /away/);
  assert.deepEqual([files.read(1n), shop.isBehind], [undefined, true]);
  prices.isDown = false;
  shop.take([pay(2)]);
  await shop.answer();
  assert.deepEqual(files.read(1n)?.bought.map(({ order }) => order), ["10", "20"]);
});

test("what comes while it answers is answered too", async () => {
  const prices = feed(() => true), at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(prices.from, files);
  shop.take([pay(1)]);
  const answered = shop.answer();
  shop.take([pay(2)]);
  await answered;
  await shop.answer();
  assert.equal(files.read(1n)?.count, 2);
});

test("less than the price buys nothing, and counts as seen", async () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  shop.take([pay(1, 1, PRICE - 1n)]);
  await shop.answer();
  assert.deepEqual([files.read(1n)?.count, files.read(1n)?.paid], [0, String(PRICE - 1n)]);
  shop.take([pay(2)]);
  await shop.answer();
  assert.deepEqual([files.read(1n)?.low, files.read(1n)?.count], [1000, 1]);
});

test("only the newest answers stay in the file: more than a program that waits for them leaves open", async () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  shop.take(Array.from({ length: 200 }, (_, i) => pay(i + 1)));
  while (await shop.answer());
  const sold = files.read(1n)!;
  assert.deepEqual([sold.count, sold.bought.length, sold.first, sold.last, sold.bought.at(-1)!.second], [200, 24, 801, 1000, 801]);
  assert(sold.bought.length > 2 * MOST_OPEN);
});

test("a program that can't read its answers for a while finds them all, however much the others of its budget buy", async () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files), said: string[] = [];
  const slow = new Buyer("slow", async (id) => files.read(id), async () => ({ app, address: "shop", at: Date.now() }), async () => settled(files.read(1n)), (text) => said.push(text));
  slow.found(1n, "shop", 0n);
  const its = Array.from({ length: MOST_OPEN }, (_, i) => i + 1);
  for (const order of its) {
    slow.paying(1n, BigInt(order));
    slow.sent(1n, BigInt(order), true);
  }
  const from = (agent: string, paid: Payment) => ({ ...paid, agent });
  shop.take([...its.map((i) => from("slow", pay(i, 1, PRICE, i))), ...Array.from({ length: 700 }, (_, i) => from(`other ${i % 7}`, pay(i + 100)))]);
  while (await shop.answer());
  await slow.look();
  assert.deepEqual([said.filter((line) => line.includes("for order")).length, slow.may(1n)], [MOST_OPEN, true]);
});

test("the next second is found across a time without prices, and never one that has none", async () => {
  for (const [from, to] of [[1, 1], [1, 2], [3, 50], [1, 101], [1, 102], [1, 598]] as const) {
    const has = (second: number) => second <= 5000 - to || second > 5000 - from;
    const prices = feed(has, 6000).from;
    assert.deepEqual((await next(prices, { first: 5000 - from + 1, last: 6000 }))?.[0], 5000 - to, `back over ${from} to ${to}`);
    assert.deepEqual((await next(prices, { first: 1, last: 5000 - to }))?.[0], 5000 - from + 1, `on over ${from} to ${to}`);
  }
  // Longer than it looks back, but it always finds what has come since.
  const prices = feed((second) => second <= 1000 || second > 5000, 6000).from;
  assert.equal(await next(prices, { first: 5001, last: 6000 }), undefined);
  assert.equal((await next(prices, { first: 900, last: 1000 }))?.[0], 5001);
  assert.equal(await next(feed(() => false).from, {}), undefined);
});

test("a page has the files too, also one that is built or put in place later", () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app);
  const sold = (count: number): Sold => ({ low: 1, high: 1, count, paid: "0", block: "0", bought: [] });
  const countIn = (root: string, budget = 1) => JSON.parse(readFileSync(join(root, "shop", app, `${budget}.json`), "utf8")).count;
  const write = (budget: bigint, count: number) => (files.write(budget, sold(count)), files.show(budget));
  write(1n, 1);
  assert.deepEqual([countIn(at.page), existsSync(at.served)], [1, false], "there is no page to serve yet");
  mkdirSync(at.served);
  files.serve(60_000);
  write(2n, 2);
  assert.deepEqual([countIn(at.served), countIn(at.served, 2)], [1, 2]);
  // An update brings a new folder for the page, and the shop's data stays.
  rmSync(at.page, { recursive: true });
  assert.equal(files.read(1n)?.count, 1);
  files.serve(60_000);
  assert.equal(countIn(at.page), 1);
  // A power cut leaves half a file.
  writeFileSync(join(at.kept, "shop", app, "3.json"), "{\"cou");
  assert.equal(files.read(3n), undefined);
});

test("old files go everywhere, whichever contract they are of, and new ones stay", () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app);
  mkdirSync(at.served);
  for (const budget of [1n, 2n]) {
    files.write(budget, nothing());
    files.show(budget);
  }
  mkdirSync(join(at.page, "shop/earlier"));
  writeFileSync(join(at.page, "shop/earlier/7.json"), "{}");
  utimesSync(join(at.page, "shop/earlier/7.json"), 0, 0);
  const all = [at.kept, at.page, at.served];
  for (const root of all) utimesSync(join(root, "shop", app, "1.json"), 0, 0);
  files.drop(60_000);
  assert.deepEqual(all.map((root) => readdirSync(join(root, "shop", app))), [["2.json"], ["2.json"], ["2.json"]]);
  assert.deepEqual(readdirSync(join(at.page, "shop/earlier")), []);
});

test("it answers as it hears of a payment, one look at a time, and gives signs of life only while it can look", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let [looks, abreast, most, isDown, found]: [number, number, number, boolean, Payment[]] = [0, 0, 0, false, []];
  let hear = () => {};
  const signs: number[] = [], said: object[] = [];
  const stop = open({ follow: ({ take }) => ((hear = () => take([])), () => {}) }, toBase58(address(1)), shop, files, async () => {
    looks++;
    most = Math.max(most, ++abreast);
    await new Promise((done) => setImmediate(done));
    abreast--;
    if (isDown) throw new Error("away");
    return found.splice(0);
  }, none, { report: (event) => said.push(event), alive: (now) => signs.push(now) });
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  // Once more after it found the budgets.
  assert.deepEqual([looks, signs], [2, [0, 1_000_000]]);
  found = [pay(1)];
  hear();
  hear();
  hear();
  await settled();
  assert.deepEqual([looks, most, files.read(1n)?.count], [4, 1, 1]);
  isDown = true;
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(5000);
    await settled();
  }
  assert.deepEqual([signs.length, said.length], [2, 1], "the same trouble is told once");
  isDown = false;
  t.mock.timers.tick(5000);
  await settled();
  assert.equal(signs.length, 3);
  // The clock is set back by an hour.
  const { now } = Date;
  t.mock.method(Date, "now", () => now() - 3_600_000);
  for (const count of [4, 4, 5]) {
    t.mock.timers.tick(5000);
    await settled();
    assert.equal(signs.length, count);
  }
  stop();
});

test("what was answered is not sold again once its file is gone, also after a restart", async () => {
  const prices = feed(() => true), at = folder(), files = () => new Files(at.kept, at.page, at.served, app);
  const before = new Shop(prices.from, files());
  before.take([pay(1), pay(2), pay(3, 2)], 3n);
  before.drop(-1);
  assert.equal(files().answered, -1n, "some wait");
  await before.answer();
  before.drop(-1);
  assert.deepEqual([files().read(1n), files().answered], [undefined, 3n]);
  const shop = new Shop(prices.from, files());
  shop.take([pay(1), pay(2), pay(3, 2), pay(4, 3)]);
  await shop.answer();
  assert.deepEqual([files().read(1n), files().read(2n), seconds(files().read(3n))], [undefined, undefined, [1000]]);
});

test("an answer that could not be written down is given again, and one that could not be copied is not", async (t) => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  for (const [fails, waits, blocks] of [["write", true, [1, 2]], ["show", false, [3]]] as const) {
    const full = t.mock.method(files, fails, () => { throw new Error("The disk is full"); });
    shop.take(blocks.map((block) => pay(block)));
    await assert.rejects(shop.answer(), /full/);
    assert.equal(shop.isBehind, waits);
    full.mock.restore();
    await shop.answer();
  }
  assert.deepEqual([seconds(files.read(1n)), files.read(1n)?.paid], [[1000, 999, 998], String(3n * PRICE)]);
});

test("a copy keeps its file's date, and a page that is being swapped is not made", () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app);
  files.write(1n, nothing());
  const file = (root: string) => join(root, "shop", app, "1.json"), then = new Date(Date.now() - 5000);
  utimesSync(file(at.kept), then, then);
  files.serve(60_000);
  assert.equal(Math.round(statSync(file(at.page)).mtimeMs / 1000), Math.round(then.getTime() / 1000));
  const gone = new Files(at.kept, at.page, join(at.served, "budget"), app);
  gone.show(1n);
  assert.equal(existsSync(at.served), false);
});

/** A session with these events, each `[block, budget, order]`, or only a block for one of another app. A page is what is ours among the
 * next 1,000 of all. `lag` is how far its events are behind, `blocks` how far it is at least. */
function session(t: { mock: typeof import("node:test").mock }, all: number[][]) {
  const it = { lag: 0, blocks: 1, to: address(2), over: new Set<bigint>(), pages: 0 };
  t.mock.method(budget.v0_1.PayEvent, "decode", ([, id, order]: number[]) => ({ topics: { budget: BigInt(id!) }, fields: { agent: address(8), order: BigInt(order!), amount: PRICE } }));
  t.mock.method(budget.v0_1.PayEvent, "filter", () => "pay");
  t.mock.method(budget.v0_1.FundEvent, "decode", ([, id]: number[]) => ({ topics: { budget: BigInt(id!) } }));
  t.mock.method(budget.v0_1.FundEvent, "filter", () => "fund");
  const tip = () => BigInt(Math.max(all.at(-1)?.[0] ?? 1, it.blocks));
  t.mock.method(Budgets.v0_1.budget, "view", async ({ args: { id } }: { args: { id: bigint } }) =>
    ({ value: { programs: [{ to: address(6), spent: 7n * PRICE }, { to: it.to, spent: BigInt(all.filter(([, one]) => one === Number(id)).length) * PRICE }], over: it.over.has(id) }, stateBlockHeight: tip() }));
  const getEvents = async ({ filters, limit, cursor, start }: { filters: string[]; limit: number; cursor?: string; start?: { order: string; anchor: { blockHeight?: bigint } } }) => {
    const latestIndexedBlockHeight = tip() - BigInt(it.lag && it.lag--);
    // Another block comes before the next question.
    if (filters[0] === "fund") it.blocks = Number(tip()) + 1;
    // The first payment of each budget stands for its money.
    if (filters[0] === "fund") return { events: [...new Map(all.filter(([, id]) => id).reverse().map((one) => [one[1], one])).values()].reverse().map((event) => ({ event, blockHeight: BigInt(event[0]!) })), nextCursor: null, latestIndexedBlockHeight };
    if (limit > 1) it.pages++;
    const way = cursor ? Number(cursor.split(" ")[0]) : start!.order === "descending" ? -1 : 1;
    const first = way > 0 && !cursor ? all.findIndex(([block]) => BigInt(block!) >= start!.anchor.blockHeight!) : all.length - 1;
    const events: { event: number[]; blockHeight: bigint }[] = [];
    let at = cursor ? Number(cursor.split(" ")[1]) : first < 0 ? all.length : first;
    for (let seen = 0; seen < 1000 && events.length < limit && all[at]; seen++, at += way) if (all[at]![1]) events.push({ event: all[at]!, blockHeight: BigInt(all[at]![0]!) });
    return { events, nextCursor: all[at] ? `${way} ${at}` : null, latestIndexedBlockHeight };
  };
  const flyby = { client: { getEvents }, status: { blockMs: 100 } } as unknown as Flyby;
  return Object.assign(it, {
    tip,
    look: (files: Files) => payments(flyby.client, address(1), address(2), 1000, { after: files.answered < 0n ? undefined : files.answered, blocks: lifeOf(flyby.status) }),
    budgets: () => standing(flyby, address(1), address(2)),
  });
}

// What came while the shop was away: events of other apps, and payments of another budget.
for (const [others, more, hasNote, answered] of [
  [25_000, 0, true, 15], [0, 1001, true, 15], [18_000, 0, false, 15], [21_000, 0, false, 5], [0, 990, false, 15], [0, 1000, false, 5], [0, 1001, false, 5],
] as const) {
  test(`after ${others} events of other apps and ${more} payments of another budget, ${hasNote ? "with" : "without"} its note, the shop has answered ${answered} of 15, and the program goes on`, async (t) => {
    const at = folder(), prices = feed(() => true, 100_000);
    const all = Array.from({ length: 5 }, (_, i) => [i + 1, 1, i + 1]), its = session(t, all);
    let files = new Files(at.kept, at.page, at.served, app);
    const start = async () => {
      files = new Files(at.kept, at.page, at.served, app);
      const shop = new Shop(prices.from, files), look = its.look(files), budgets = its.budgets();
      shop.take(await look(), look.upTo);
      while (await shop.answer());
      shop.note();
      await budgets.find();
      const standings = await budgets.standing();
      shop.take(await look(), look.upTo);
      shop.settle(standings);
      while (await shop.answer());
      shop.note();
    };
    await start();
    const said: string[] = [];
    let clock = 1_000_000;
    t.mock.method(Date, "now", () => clock);
    const buyer = new Buyer("it", async (id) => files.read(id), async () => ({ app, address: "shop", at: clock }), async () => 15n * PRICE, (text) => said.push(text));
    buyer.found(1n, "shop", 0n);
    for (let i = 6; i <= 15; i++) {
      all.push([100 + i, 1, i]);
      buyer.paying(1n, BigInt(i));
      buyer.sent(1n, BigInt(i), true);
    }
    await buyer.look();
    assert.equal(buyer.may(1n), false);
    for (let i = 0; i < others; i++) all.push([200 + i]);
    for (let i = 0; i < more; i++) all.push([200 + i, 2, i]);
    if (!hasNote) rmSync(join(at.kept, `shop-answered-${app}.json`));
    await start();
    const sold = files.read(1n)!, missed = 15 - answered;
    assert.deepEqual([sold.count, settled(sold), sold.missed], [answered, 15n * PRICE, missed ? String(BigInt(missed) * PRICE) : undefined]);
    assert.equal(settled(files.read(2n)), BigInt(more) * PRICE);
    assert.ok(files.answered >= BigInt(all.at(-1)![0]!) - 1n && files.answered < its.tip());
    clock += 10_000;
    said.length = 0;
    await buyer.look();
    assert.deepEqual([buyer.may(1n), said.filter((line) => /missed/.test(line))], [true, missed ? [`Budget 1: ${missed} payments were missed while the shop was away`] : []]);
    // It starts once more, reads only what is new, and counts nothing twice.
    its.pages = 0;
    await start();
    assert.deepEqual([files.read(1n), its.pages], [sold, 2]);
  });
}

test("a budget whose first payments the shop finds only after its note is answered, and a note from before a crash is no hindrance", async (t) => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), all = [[1], [50]], its = session(t, all);
  const start = async () => {
    const shop = new Shop(feed(() => true).from, files), look = its.look(files);
    shop.take(await look(), look.upTo);
    await shop.answer();
    shop.note();
  };
  await start();
  assert.equal(files.answered, 49n);
  // In the last block that was read, and one after it.
  all.push([50, 3, 1], [51, 4, 1]);
  await start();
  assert.deepEqual([files.read(3n)?.count, files.read(4n)?.count], [1, 1]);
  // The session is only at block 20 again.
  all.splice(1, Infinity, [20], [60, 5, 1]);
  const late = all.pop()!;
  await start();
  all.push(late);
  await start();
  assert.equal(files.read(5n)?.count, 1);
});

test("the budgets are settled after a start and each time the session is back, and again if that failed", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let [asked, spent, isDown, back]: [number, bigint, boolean, () => unknown] = [0, PRICE, true, () => {}];
  const stop = open({ follow: ({ connected }) => ((back = connected!), () => {}) }, toBase58(address(1)), shop, files, async () => [], { find: async () => {
    asked++;
    if (isDown) throw new Error("away");
  }, standing: async () => [{ budget: 1n, spent, block: 1n }] }, { report: () => {}, alive: () => {} });
  t.after(stop);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  isDown = false;
  for (const _ of [1, 2]) {
    t.mock.timers.tick(5000);
    await settled();
    assert.deepEqual([asked, files.read(1n)?.missed], [2, String(PRICE)]);
  }
  spent = 3n * PRICE;
  void back();
  await settled();
  assert.deepEqual([asked, files.read(1n)?.missed], [3, String(3n * PRICE)]);
});

test("only open budgets that pay this shop are settled, and only once the session's events are as far as what they spent", async (t) => {
  const its = session(t, [[1, 1, 1], [2, 2, 1], [3, 3, 1]]), budgets = its.budgets();
  await budgets.find();
  its.over.add(2n);
  // The block that they were read at can still get payments, so it asks until there is a later one.
  let block = its.tip();
  await budgets.standing();
  assert.equal(its.tip(), block + 2n);
  its.lag = 3;
  block = its.tip();
  assert.deepEqual(await budgets.standing(), [{ budget: 1n, spent: PRICE, block }, { budget: 3n, spent: PRICE, block }]);
  assert.equal(its.lag, 0);
  its.to = address(5);
  assert.deepEqual(await budgets.standing(), []);
});

test("blocks that are gone before the open budgets were looked for in them are named, and the rest is read", async (t) => {
  t.mock.method(budget.v0_1.FundEvent, "decode", (id: bigint) => ({ topics: { budget: id } }));
  t.mock.method(budget.v0_1.FundEvent, "filter", () => "fund");
  const spent = { over: false, programs: [{ to: address(2), spent: PRICE }] };
  t.mock.method(Budgets.v0_1.budget, "view", async () => ({ value: spent, stateBlockHeight: 899n }));
  const tip = 900n + lifeOf({ blockMs: 100 } as Flyby["status"]), missed: bigint[][] = [];
  const getEvents = async ({ limit, start }: { limit: number; start: { anchor: { blockHeight: bigint } } }) => {
    if (limit > 1 && start.anchor.blockHeight < 1000n) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 1000n } } } as never);
    return { events: limit > 1 ? [{ event: 7n, blockHeight: 1000n }] : [], nextCursor: null, latestIndexedBlockHeight: tip };
  };
  const budgets = standing({ client: { getEvents }, status: { blockMs: 100 } } as unknown as Flyby, address(1), address(2), (...range) => void missed.push(range));
  await assert.rejects(budgets.find());
  await budgets.find();
  assert.deepEqual([missed, await budgets.standing()], [[[900n, 1000n]], [{ budget: 7n, spent: PRICE, block: 899n }]]);
});

test("what waits is not missed, nor what is paid after the budgets were read, and payments in blocks that a crash took are", async () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), prices = feed((second) => second >= 1000), shop = new Shop(prices.from, files);
  shop.take([pay(1), pay(2), pay(3), pay(4)]);
  shop.settle([{ budget: 1n, spent: 3n * PRICE, block: 3n }]);
  await shop.answer();
  shop.settle([{ budget: 1n, spent: 4n * PRICE, block: 4n }]);
  prices.newest = 1010;
  await shop.answer();
  assert.deepEqual([files.read(1n)?.count, files.read(1n)?.missed], [4, undefined]);
  // Blocks 3 and 4 are lost, and three payments come in new ones.
  shop.take([pay(3, 1, PRICE, 31), pay(4, 1, PRICE, 41)]);
  shop.settle([{ budget: 1n, spent: 5n * PRICE, block: 4n }]);
  assert.equal(settled(files.read(1n)), 5n * PRICE);
});

test("the shop opens and answers while it still goes through three days for the budgets", async (t) => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let isThrough = () => {};
  const signs: number[] = [], found = [pay(1)];
  const budgets = { find: () => new Promise<void>((done) => { isThrough = done; }), standing: async () => [{ budget: 1n, spent: 3n * PRICE, block: 5n }] };
  const stop = open({ follow: () => () => {} }, toBase58(address(1)), shop, files, async () => found.splice(0), budgets, { report: () => {}, alive: (now) => signs.push(now) });
  t.after(stop);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  assert.deepEqual([signs.length, files.read(1n)?.count, files.read(1n)?.missed], [2, 1, undefined]);
  isThrough();
  await settled();
  assert.deepEqual([files.read(1n)?.count, files.read(1n)?.missed], [1, String(2n * PRICE)]);
});

test("while the budgets can't be read the shop goes on, tells that once, and compares them as soon as they can", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let [isBehind, tries]: [boolean, number] = [true, 0];
  const signs: number[] = [], said: object[] = [], found: Payment[] = [];
  const budgets = { find: async () => {}, standing: async () => {
    tries++;
    if (isBehind) throw new Error("far behind");
    return [{ budget: 1n, spent: 5n * PRICE, block: 9n }];
  } };
  const stop = open({ follow: () => () => {} }, toBase58(address(1)), shop, files, async () => found.splice(0), budgets, { report: (event) => said.push(event), alive: (now) => signs.push(now) });
  t.after(stop);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  for (let i = 1; i <= 4; i++) {
    found.push(pay(i));
    t.mock.timers.tick(10_000);
    await settled();
    assert.deepEqual([files.read(1n)?.count, files.read(1n)?.missed, signs.length], [i, undefined, i + 2]);
  }
  assert.ok(tries >= 5, String(tries));
  assert.equal(said.length, 1);
  isBehind = false;
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual([files.read(1n)?.count, files.read(1n)?.missed], [4, String(PRICE)]);
});

test("how the budgets stood before the session was away is not used after it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let [spent, isAway, back, read]: [bigint, boolean, () => unknown, () => void] = [3n * PRICE, true, () => {}, () => {}];
  const budgets = { find: async () => {}, standing: async () => {
    const then = spent;
    await new Promise<void>((done) => { read = done; });
    return [{ budget: 1n, spent: then, block: 9n }];
  } };
  const stop = open({ follow: ({ connected }) => ((back = connected!), () => {}) }, toBase58(address(1)), shop, files, async () => { if (isAway) throw new Error("away"); return []; }, budgets, { report: () => {}, alive: () => {} });
  t.after(stop);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  // Read, but no payments could be, and then once more while it is away.
  await settled();
  read();
  await settled();
  void back();
  await settled();
  // It lost its last blocks, and two of the payments in them.
  [spent, isAway] = [PRICE, false];
  void back();
  read();
  await settled();
  assert.equal(files.read(1n), undefined);
  t.mock.timers.tick(5000);
  await settled();
  read();
  await settled();
  assert.equal(files.read(1n)?.missed, String(PRICE));
});

test("a payment that shows up in a block after another of it was answered is answered too, also by a shop that started again", async (t) => {
  for (const restarts of [false, true]) {
    const at = folder(), files = new Files(at.kept, at.page, at.served, app), all = [[1], [50, 1, 1]], its = session(t, all);
    let shop = new Shop(feed(() => true).from, files), look = its.look(files);
    const round = async () => {
      shop.take(await look(), look.upTo);
      await shop.answer();
      shop.note();
    };
    await round();
    assert.deepEqual([files.read(1n)?.count, files.answered], [1, 49n]);
    if (restarts) [shop, look] = [new Shop(feed(() => true).from, files), its.look(files)];
    all.push([50, 2, 1]);
    await round();
    all.push([51]);
    await round();
    assert.deepEqual([files.read(1n)?.count, files.read(2n)?.count, files.answered], [1, 1, 50n]);
  }
});

test("a session that is back with fewer blocks takes the note back, so what a new budget pays in new ones is answered", async (t) => {
  for (const restarts of [false, true]) {
    const at = folder(), files = new Files(at.kept, at.page, at.served, app), all = [[1], [51]], its = session(t, all);
    let shop = new Shop(feed(() => true).from, files), look = its.look(files);
    const round = async () => {
      shop.take(await look(), look.upTo);
      await shop.answer();
      shop.note();
    };
    await round();
    assert.equal(files.answered, 50n);
    all.splice(1, 1, [20]);
    if (restarts) [shop, look] = [new Shop(feed(() => true).from, files), its.look(files)];
    // As the shop compares it before it pays.
    shop.settle([{ budget: 1n, spent: 0n, block: 20n }]);
    await round();
    assert.equal(files.answered, 19n);
    for (let i = 0; i < MOST_OPEN; i++) all.push([30 + i, 1, i]);
    await round();
    assert.deepEqual([files.read(1n)?.count, files.read(1n)?.missed, files.answered], [MOST_OPEN, undefined, 38n]);
  }
});

test("payments that are answered while the budgets are compared hide none of those that were missed", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  let [spent, block, read]: [number, number, () => void] = [9, 9, () => {}];
  const found: Payment[] = [];
  const settles = { find: async () => {}, standing: async () => {
    const then = [{ budget: 1n, spent: BigInt(spent) * PRICE, block: BigInt(block) }];
    await new Promise<void>((done) => { read = done; });
    return then;
  } };
  const buyer = new Buyer("it", async (id) => files.read(id), async () => ({ app, address: "shop", at: Date.now() }), async () => BigInt(spent) * PRICE, () => {});
  buyer.found(1n, "shop", 9n * PRICE);
  await buyer.look();
  let hear = () => {};
  const stop = open({ follow: ({ take }) => ((hear = () => take([])), () => {}) }, toBase58(address(1)), shop, files, async () => found.splice(0), settles, { report: () => {}, alive: () => {} });
  t.after(stop);
  const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  // It has lost nine, and the program pays as it is answered, once more in the round that compares.
  const buys = (nth: number) => {
    assert.equal(buyer.may(1n), true);
    const order = 100 + nth;
    block++;
    found.push(pay(block, 1, PRICE, order));
    spent++;
    buyer.paying(1n, BigInt(order));
    buyer.sent(1n, BigInt(order), true);
  };
  for (let nth = 1; nth <= 8; nth++) {
    buys(nth);
    hear();
    await settled();
    await buyer.look();
  }
  buys(9);
  assert.equal(files.read(1n)?.missed, undefined);
  read();
  await settled();
  const sold = files.read(1n)!;
  assert.deepEqual([spent, sold.count, sold.missed, paidOrMissed(sold)], [18, 9, String(9n * PRICE), 18n * PRICE]);
  t.mock.timers.tick(5000);
  await settled();
  await buyer.look();
  assert.deepEqual([files.read(1n), buyer.may(1n)], [sold, true]);
});

test("each budget is compared with its own payments, up to and with the block that it was read at", async () => {
  const at = folder(), files = new Files(at.kept, at.page, at.served, app), shop = new Shop(feed(() => true).from, files);
  shop.compares();
  // Read one after the other: the first lost one payment, and the second none.
  const standings = [{ budget: 1n, spent: 3n * PRICE, block: 10n }, { budget: 2n, spent: 2n * PRICE, block: 12n }];
  const paid = [pay(9), pay(10), pay(11), pay(11, 2), pay(12, 2), pay(13), pay(13, 2), pay(14, 2)];
  shop.take(paid, 14n);
  await shop.answer();
  shop.settle(standings);
  const of = (id: bigint) => { const sold = files.read(id); return [sold?.count, sold?.missed]; };
  assert.deepEqual([of(1n), of(2n)], [[4, String(PRICE)], [4, undefined]]);
});
