import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import * as titles from "./headline.ts";

test("the status page compares each app with the session it hears, and its title goes by what each row says", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return url.endsWith("/status.ts") ? { ...file, source: `import.meta.env = { VITE_LEFT_OUT: "holdfast,exchange" }; ${Buffer.from(file.source as Uint8Array)}` } : file;
    },
  });
  const page = readFileSync(new URL("../status/index.html", import.meta.url), "utf8");
  const rows = [...page.matchAll(/data-check="(\w+)"/g)].map(([, check]) => {
    const parts: Record<string, { textContent: string }> = { dt: { textContent: check! }, dd: { textContent: "" } };
    return { dataset: { check: check! }, className: "", querySelector: (part: string) => parts[part]! };
  });
  const title = { textContent: "", hidden: false };
  const books = { dataset: {}, tHead: { rows: [{ cells: [] }] }, tBodies: [{ replaceChildren() {} }] };
  const element = () => ({
    textContent: "", dataset: {}, parentElement: {}, isConnected: true,
    append(child: { textContent: string }) { this.textContent += child.textContent; },
    replaceChildren() { this.textContent = ""; },
  });
  const seats = element();
  const byId = (id: string) => (id === "books" ? books : id.startsWith("council-") ? seats : title);
  Object.assign(globalThis, { document: { hidden: false, addEventListener() {}, getElementById: byId, createElement: element, querySelectorAll: () => rows } });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  const app = (operator: number, more = {}) => Response.json({ hub: "HUB", operator, app: "9BdJ", ...more });
  const files: Record<string, () => Response> = {
    "https://dice/app.json": () => app(2),
    "https://auction/app.json": () => app(1, { stopped: true }),
    "https://budget/app.json": () => app(1),
    "https://tapline/market.json": () => app(1),
  };
  t.mock.method(globalThis, "fetch", async (url: string) => files[url]?.() ?? new Response("", { status: 404 }));

  let hears!: (session?: object) => void;
  let parts: Parameters<typeof titles.headline>[0] = [];
  const never = () => new Promise(() => {});
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  let quote = async (): Promise<object> => ({ value: undefined });
  let council = async (): Promise<object> => ({ threshold: 1, members: [], joining: [] });
  mocked("@flyby/sdk", { ...sdk, connect: async () => ({}), engineAddress() {}, readBacking: never });
  mocked("@flyby/sdk/bindings/flyby_feed.ts", { FlybyFeed: { v0_1: { quote: { view: () => quote() } } } });
  mocked("./headline.ts", { headline: (all: typeof parts) => titles.headline((parts = all)) });
  mocked("./council.ts", { AWAY: "Away", NOBODY: "", UNREAD: "Unread", readCouncil: () => council(), seatText: () => [], trustText: () => "Its members", works: () => true });
  mocked("./pulse.ts", { ANSWER_MS: 4000, GATEWAY: "", LOW_GB: 10, LOW_MEMORY: 0.35, isLow() {}, isResting() {}, onLedger() {}, onSession: (take: typeof hears) => (hears = take), paceText() {} });
  mocked("./shell.ts", { APPS: Object.fromEntries(["dice", "auction", "budget", "tapline"].map((name) => [name, `https://${name}`])) });
  mocked("./signers.ts", { watchChange() {} });
  await import("./status.ts");
  const settled = async () => {
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
  };
  const goods = () => ["session", "btc", "dice", "auction", "budget", "tapline"].map((name) => parts.find((part) => part.name === name)!.good);
  const status = { hub: "HUB", operator: 1, block: 1, network: {}, feeds: [{ name: "BTC/USD" }, { name: "XLM/USD" }], freeGb: 100 };

  hears({ status });
  await settled();
  assert.deepEqual(goods(), [true, undefined, "behind", "stopped", true, null]);
  assert.equal(title.textContent, "dice isn't on this session yet");

  const unknown = [undefined, undefined, undefined, undefined];
  hears({ status: { ...status, operator: 2 } });
  assert.deepEqual(goods().slice(2), unknown, "what an app was on the session before says nothing");
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(goods(), [true, undefined, true, "behind", "behind", "behind"]);
  assert.equal(title.textContent, "3 apps aren't on this session yet");

  let answer!: (says: Response) => void;
  t.mock.method(globalThis, "fetch", async (url: string) => (url.includes("dice") ? new Promise<Response>((done) => (answer = done)) : new Response("", { status: 503 })));
  t.mock.timers.tick(5000);
  await settled();
  const late = answer;
  hears({ status: { ...status, operator: 3 } });
  late(app(2));
  await settled();
  assert.equal(goods()[2], undefined, "an answer from before is compared with no session");
  answer(app(2));
  await settled();
  assert.equal(goods()[2], "behind");

  hears(undefined);
  assert.deepEqual(goods().slice(2), unknown);
  t.mock.method(globalThis, "fetch", async (url: string) => files[url]?.() ?? new Response("", { status: 404 }));
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(goods(), [false, undefined, undefined, undefined, undefined, undefined]);
  assert.equal(title.textContent, "session has a problem");
  const leftOut = ["holdfast", "exchange"].map((name) => [parts.find((part) => part.name === name)!.good, rows.find((row) => row.dataset.check === name)!.querySelector("dd").textContent]);
  assert.deepEqual(leftOut, [[null, "This start left it out"], [null, "This start left it out"]], "no session and no answer makes a fault of an app that wasn't started");

  const others = () => ["blocks", "btc", "xlm", "council"].map((name) => parts.find((part) => part.name === name)!.good);
  const later = async (...all: number[]) => {
    for (const ms of all) {
      t.mock.timers.tick(ms);
      await settled();
    }
  };
  let block = 0n, ahead = 0;
  const clock = performance.now.bind(performance);
  t.mock.method(performance, "now", () => clock() + ahead);
  const price = () => ({ value: { at: ++block, price: 100_000_000n } }), members = { threshold: 2, members: [{}], joining: [] };
  let asked = 0;
  const stands = async () => (asked++, { value: { at: 99n, price: 1n } });
  [quote, council] = [async () => price(), async () => members];
  hears({ status: { ...status, operator: 4 }, perSecond: 2 });
  await later(5000, 1500);
  assert.deepEqual(others(), [true, true, true, true]);

  quote = stands;
  await later(5000, 5000);
  ahead = 21_000;
  await later(5000);
  assert.deepEqual(others(), [true, false, false, true]);
  const table = seats.textContent;
  assert.match(table, /Its members/);
  hears(undefined);
  hears({ status: { ...status, operator: 4 }, perSecond: 2 });
  assert.equal(seats.textContent, table, "one missed answer empties nothing");
  hears(undefined);
  await later(5000);
  assert.match(seats.textContent, /Away/);
  hears({ status: { ...status, operator: 4 }, perSecond: 2 });
  await settled();
  assert.deepEqual([others(), seats.textContent], [[true, false, false, true], table], "all is right again at once, and a price that has stopped still has");

  for (const [operator, fails, misses] of [[5, false, false], [6, true, false], [7, false, true]] as const) {
    quote = async () => price();
    hears({ status: { ...status, operator: operator - 1 }, perSecond: 2 });
    await later(5000, 1500, 5000);
    assert.deepEqual(others(), [true, true, true, true]);
    const [before, after]: (() => void)[][] = [[], []];
    const held = (all: (() => void)[], says: () => object) => () => new Promise<object>((done, fail) => all.push(() => (fails && all === before ? fail(new Error("No answer")) : done(says()))));
    [quote, council] = [held(before!, price), held(before!, () => members)];
    await later(5000);
    assert.equal(before!.length, 3);
    // The price of the next operator stands still.
    [quote, council, asked] = [stands, held(after!, () => members), 0];
    assert.equal(seats.textContent, table);
    if (misses) hears(undefined);
    hears({ status: { ...status, operator } });
    assert.deepEqual([others(), seats.textContent], [[undefined, undefined, undefined, undefined], ""], "what was so of the operator before goes at once");
    await settled();
    assert.deepEqual([asked, after!.length], [2, 1], "and the next one's prices and council are asked for at once");
    for (const comes of before!) comes();
    await later(0, 1500, 5000, 1500);
    assert.deepEqual(others(), [undefined, undefined, undefined, undefined], `${fails ? "a failure" : "an answer"} of the one before that comes late is dropped`);
    council = async () => members;
    for (const comes of after!) comes();
    await settled();
    assert.deepEqual(others(), [undefined, undefined, undefined, true]);
  }
});
