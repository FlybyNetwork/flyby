import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, mock, test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import * as bindings from "@flyby/sdk/bindings/flyby_feed.ts";

/** As much of an element as the page asks of one. */
class Part {
  /** All that was written to it, in turn. */
  said: string[] = [];
  get textContent() { return this.said.at(-1) ?? ""; }
  set textContent(text) { if (text !== this.textContent) this.said.push(text); }
  href = "";
  hidden = false;
  made: Record<string, string> = {};
  children: Part[] = [];
  onclick?: (e: object) => void;
  setAttribute(name: string, value: string) { this.made[name] = value; }
  removeAttribute(name: string) { delete this.made[name]; }
  append(...children: Part[]) { this.children.push(...children); }
  /** By a script, or by a visitor. */
  click(isTrusted = false) { this.onclick!({ isTrusted }); }
}
/** What the page wrote to its address. */
let written: string[] = [];
const atHome = async () => Response.json({ home: "HOME" });
let found: () => Promise<Response> = atHome;
let parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
const text = (id: string) => part(id).textContent;
Object.assign(globalThis, {
  document: { hidden: false, getElementById: part, createElement: () => new Part(), addEventListener() {} },
  matchMedia: () => new EventTarget(),
  location: { search: "", hash: "" },
  history: { replaceState: (_state: unknown, _title: string, url: string) => void written.push(url) },
  fetch: () => found(),
});

const START = 1_800_000_000_000;
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: START });
mock.method(performance, "now", () => Date.now() - START + 1_000_000);
/** Lets time go by in steps, with whatever is answered in between. */
async function pass(ms: number) {
  for (let i = 0; i < ms; i += 100) {
    mock.timers.tick(100);
    for (let n = 0; n < 5; n++) await settled();
  }
}

let isDown = false;
let follows: { address: string; connected: () => Promise<void> }[] = [];
const status = { network: { passphrase: "Test" }, feeds: ["BTC/USD", "XLM/USD"].map((name) => ({ name, engine: name })) };
const follow = ({ contracts: [address], connected }: { contracts: string[]; connected: () => Promise<void> }) => {
  follows.push({ address: address!, connected });
  void connected();
  return () => {};
};
/** The seconds that were asked for, of which feed, and which of them fail. */
let reads: { feed: string; from: number }[] = [];
let isRefused = (_from: number) => false;
mock.method(bindings.FlybyFeed.v0_1.quote, "view", async () => ({ value: { price: 100n * 10n ** 8n, at: BigInt(Date.now()) * 1_000_000n } }));
mock.method(bindings.FlybyFeed.v0_1.range, "view", async ({ address, args }: { address: string; args: { from: bigint } }) => {
  const from = Number(args.from);
  reads.push({ feed: address, from });
  if (isRefused(from)) throw new Error("Too many questions at once");
  return { value: { low: BigInt(from % 100) * 10n ** 8n, high: BigInt(from % 100) * 10n ** 8n } };
});
const save = { price: 12_000_000n, second: BigInt(START / 1000), low: 11_000_000n, high: 13_000_000n, since: BigInt(START / 1000 - 99) };
let saved: () => Promise<{ result: unknown }> = async () => ({ result: save });
/** What the guard's table was told of our price on Stellar. */
let told: unknown;
/** Which feeds the guard was asked for. */
let guarded: string[] = [];

mock.module("@flyby/sdk", { namedExports: { ...sdk, engineAddress: (name: string) => name, readOptions: () => ({}), openFlyby: async () => {
  if (isDown) throw new Error("Nobody answers");
  return { status, client: {}, follow };
} } });
mock.module("@flyby/sdk/bindings/stellar/oracle/index.js", { namedExports: { Client: class { last_save = () => saved(); } } });
const beside = (name: string, namedExports: object) => mock.module(new URL(name, import.meta.url).href, { namedExports });
beside("./entries.ts", { ownContracts: async () => ({}), short: (name: string) => name });
beside("./guard-table.ts", { tell: (last: unknown) => void (told = last), askGuard: async (base: string, quote: string) => void guarded.push(`${base}/${quote}`) });
// The page's own limit on an answer counts here. Only Vite fills in `import.meta.env`.
registerHooks({ load(url, context, next) {
  const file = next(url, context);
  return url.endsWith("/src/pulse.ts") ? { ...file, source: Buffer.from(file.source as Uint8Array).toString().replace("import.meta.env", "({})") } : file;
} });

let opened = 0;
/** Opens the page at an address. It is ready once the session answers. */
function open(search = "") {
  Object.assign(location, { search });
  return import(`./prices.ts?${opened++}`) as Promise<unknown>;
}
const pick = (i: number) => part("feeds").children[i]!.click();
const picked = () => part("feeds").children.find((b) => b.made["aria-pressed"] === "true")?.textContent;
/** Where the points of the session's line are, from 0 to 1000. */
const line = () => [...(part("run").made.d ?? "").matchAll(/[MH]([\d.]+)/g)].map((m) => Number(m[1])).slice(0, -1);
const second = (n: number) => START / 1000 - n;

afterEach(() => {
  // The page before stops: nothing asks for it any more.
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: START });
  [parts, follows, reads, guarded] = [new Map(), [], [], []];
  [isDown, isRefused, saved, found, written] = [false, () => false, async () => ({ result: save }), atHome, []];
  Object.assign(document, { hidden: false });
  location.hash = "";
});

test("the guard is asked for the linked feed at once, also while the session is down", async () => {
  isDown = true;
  const ready = open("?feed=XLM/USD");
  await pass(7000);
  assert.deepEqual(guarded, ["XLM/USD"]);
  assert.equal(text("fast-note"), "The session isn't answering. Trying again");
  isDown = false;
  await pass(3000);
  await ready;
  assert.equal(picked(), "XLM/USD");
  assert.deepEqual([...new Set(guarded)], ["XLM/USD"]);
  assert.equal(part("absent").hidden, true);
});

test("without a feed in the address, or with an odd one, it is bitcoin's", async () => {
  for (const [search, isAbsent] of [["", false], ["?feed=<b>", true], ["?feed=ETH/USD", true]] as const) {
    [parts, guarded] = [new Map(), []];
    await open(search);
    assert.equal(picked(), "BTC/USD");
    assert.equal(guarded.at(-1), "BTC/USD");
    assert.equal(part("absent").hidden, !isAbsent, search);
  }
});

test("the past minute comes in three parts without a hole or a second read twice", async () => {
  await open();
  await pass(500);
  assert.equal(reads.length, 20);
  await pass(2500);
  assert.deepEqual(reads.map((r) => r.from).toSorted((a, b) => a - b), Array.from({ length: 60 }, (_, i) => second(60 - i)));
  // The oldest two or three have left the picture by now.
  const points = line();
  assert(points.length >= 57, String(points.length));
  for (const [i, at] of points.slice(1, -1).entries()) if (i) assert(Math.abs(at - points[i]! - 1000 / 60) < 0.2, `${points[i]} to ${at}`);
});

test("a part that fails once is asked for again, and one that fails twice waits for the next connection", async () => {
  let refusals = 1;
  isRefused = (from) => from === second(30) && refusals-- > 0;
  await open();
  await pass(5000);
  assert.equal(new Set(reads.map((r) => r.from)).size, 60);

  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: START });
  [parts, follows, reads] = [new Map(), [], []];
  isRefused = (from) => from === second(30);
  await open();
  await pass(5000);
  // Nothing older than the part that is missing, as that would leave a hole.
  assert.deepEqual([Math.min(...reads.map((r) => r.from)), line().length < 25], [second(40), true]);
  isRefused = () => false;
  reads = [];
  void follows[0]!.connected();
  await pass(4000);
  assert.equal(reads.length, 60);
  assert(line().length > 50);
});

test("another feed picked while the past is coming ends the reads of the one before", async () => {
  await open();
  await pass(500);
  pick(1);
  await pass(4000);
  assert.deepEqual([reads.filter((r) => r.feed === "BTC/USD").length, reads.filter((r) => r.feed === "XLM/USD").length], [20, 60]);
});

test("a new connection while the past is coming does not ask for it twice", async () => {
  await open();
  await pass(500);
  void follows[0]!.connected();
  await pass(4000);
  assert.equal(reads.length, 60);
});

test("the range of a write says how long it is", async () => {
  await open();
  await pass(200);
  assert.equal(text("slow-range"), "Between $0.11000 and $0.13000 in the 100 seconds before");
  assert.deepEqual(told, { price: 12n * 10n ** 12n, seconds: START / 1000 });
  assert.equal(part("commits").href, "/explorer/?contract=HOME#lookup");
  saved = async () => ({ result: { ...save, since: save.second } });
  await pass(3000);
  assert.equal(text("slow-range"), "Between $0.11000 and $0.13000 in the second before");
});

test("Stellar counts as silent after 15 seconds without an answer, and a late one is used", async () => {
  await open();
  await pass(1000);
  assert.equal(text("slow-note"), "From 1 second ago");
  let answer = (_: { result: unknown }) => {};
  saved = () => new Promise((done) => (answer = done));
  await pass(16_000);
  assert.match(text("slow-note"), /^From \d+ seconds ago$/);
  await pass(3000);
  assert.match(text("slow-note"), /^Stellar isn't answering\. Price from \d+ seconds ago$/);
  answer({ result: { ...save, price: 12_500_000n } });
  await pass(200);
  assert.equal(text("slow"), "$0.12500");
  assert.match(text("slow-note"), /^From \d+ seconds ago$/);
});

test("an error of the oracle's is not told as Stellar's silence", async () => {
  saved = async () => ({ get result() { throw new Error("Contract, #1"); } });
  await open();
  await pass(200);
  assert.equal(text("slow-note"), "The oracle's call failed");
  saved = async () => ({ result: save });
  await pass(3000);
  saved = async () => ({ get result() { throw new Error("Contract, #1"); } });
  await pass(20_000);
  assert.match(text("slow-note"), /^The oracle's call failed\. Price from \d+ seconds ago$/);
});

test("a visitor's choice of feed goes into the address, and the page's own does not", async () => {
  location.hash = "#guard";
  await open();
  assert.deepEqual([picked(), written], ["BTC/USD", []]);
  part("feeds").children[1]!.click(true);
  assert.deepEqual([picked(), written], ["XLM/USD", ["?feed=XLM/USD#guard"]]);
});

test("a read of Stellar that is never answered ends after ten seconds, and the next one counts", async () => {
  await open();
  await pass(1000);
  let asks = 0;
  saved = () => (asks++, new Promise(() => {}));
  await pass(11_000);
  assert.equal(asks, 1);
  await pass(5000);
  assert.equal(asks, 2);
  saved = async () => ({ result: { ...save, price: 12_500_000n } });
  await pass(13_000);
  assert.equal(text("slow"), "$0.12500");
  assert.match(text("slow-note"), /^From /);
});

test("a request for the oracle's address that is never answered ends too", async () => {
  found = () => new Promise(() => {});
  await open();
  await pass(9000);
  assert.equal(text("slow"), "–");
  found = atHome;
  await pass(1500);
  assert.equal(text("slow-note"), "The oracle's address didn't load. Trying again");
  await pass(3000);
  assert.equal(text("slow"), "$0.12000");
});

test("time in the background is not Stellar's silence", async () => {
  await open();
  await pass(1000);
  // The last call before the tab goes away fails, and the first one after takes its time.
  saved = async () => { throw new Error("Nobody answers"); };
  await pass(3000);
  Object.assign(document, { hidden: true });
  await pass(60_000);
  saved = () => new Promise(() => {});
  Object.assign(document, { hidden: false });
  await pass(5000);
  assert.match(text("slow-note"), /^From \d+ seconds ago$/);
});

test("an answer without a price leaves the last one, and says so until there is one again", async () => {
  await open();
  await pass(1000);
  const empty = async () => ({ result: undefined });
  saved = empty;
  await pass(3000);
  assert.equal(text("slow"), "$0.12000");
  assert.equal(text("slow-note"), "The oracle has no current price. The last one is from 4 seconds ago");
  // A call that fails tells nothing new, until Stellar counts as silent.
  saved = async () => { throw new Error("Nobody answers"); };
  await pass(3000);
  assert.equal(text("slow-note"), "The oracle has no current price. The last one is from 7 seconds ago");
  await pass(18_000);
  assert.equal(text("slow-note"), "Stellar isn't answering. Price from 25 seconds ago");
  saved = empty;
  await pass(3000);
  assert.equal(text("slow-note"), "The oracle has no current price. The last one is from 28 seconds ago");
  assert(!part("slow-note").said.includes("The oracle has no price for this one right now"));
  saved = async () => ({ result: { ...save, price: 12_500_000n, second: save.second + 29n } });
  await pass(3000);
  assert.deepEqual([text("slow"), text("slow-note")], ["$0.12500", "From 2 seconds ago"]);
});

test("after time in the background, an old answer without a price counts no more", async () => {
  await open();
  await pass(1000);
  saved = async () => ({ result: undefined });
  await pass(3000);
  Object.assign(document, { hidden: true });
  await pass(60_000);
  saved = () => new Promise(() => {});
  Object.assign(document, { hidden: false });
  await pass(1000);
  assert.equal(text("slow-note"), "From 65 seconds ago");
});

test("without any price from the oracle, the page says so", async () => {
  saved = async () => ({ result: undefined });
  await open();
  await pass(4000);
  assert.deepEqual([text("slow"), text("slow-note")], ["–", "The oracle has no price for this one right now"]);
});
