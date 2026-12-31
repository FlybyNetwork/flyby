import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import * as sdk from "@flyby/sdk";

test("what the status page says of the money is never older than half a minute", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return url.endsWith("/status.ts") ? { ...file, source: `import.meta.env = {}; ${Buffer.from(file.source as Uint8Array)}` } : file;
    },
  });
  const page = readFileSync(new URL("../status/index.html", import.meta.url), "utf8");
  let wrote = 0;
  const rows = [...page.matchAll(/data-check="(\w+)"/g)].map(([, check]) => {
    let text = "";
    const dd = { get textContent() { return text; }, set textContent(now) { text = now; if (check === "money") wrote++; } };
    const parts: Record<string, { textContent: string }> = { dt: { textContent: check! }, dd };
    return { dataset: { check: check! }, className: "", querySelector: (part: string) => parts[part]! };
  });
  const made = () => ({ dataset: {}, textContent: "", cells: [] as { textContent: string }[], append(...all: { textContent: string }[]) { this.cells.push(...all); } });
  let table: ReturnType<typeof made>[] = [];
  /** What the page's title is made from. */
  let verdict: unknown;
  const heads = [.../<table[^>]*id="books">.*?<\/table>/s.exec(page)![0].matchAll(/<th>(.*?)<\/th>/g)].map(([, textContent]) => ({ textContent }));
  const books = { dataset: {}, tHead: { rows: [{ cells: heads }] }, tBodies: [{ replaceChildren: (...all: typeof table) => void (table = all) }] };
  Object.assign(globalThis, { document: { hidden: false, addEventListener: (_: string, take: () => void) => (looks = take), createElement: made, getElementById: (id: string) => (id === "books" ? books : { textContent: "", hidden: false }), querySelectorAll: () => rows } });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  let back = 0;
  const onTime = Date.now.bind(Date);
  t.mock.method(Date, "now", () => onTime() - back);
  // This one can stand still while the computer sleeps.
  t.mock.method(performance, "now", () => 0);

  let looks!: () => void, ledger!: (closed?: object, stands?: boolean) => void;
  let hears!: (session?: object, crowded?: boolean) => void;
  /** What a reading ends with, and how long it takes. */
  let [held, owed, takes, fails] = [100n, 90n, 0, false];
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const never = () => new Promise(() => {});
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  mocked("@flyby/sdk", { ...sdk, connect: async () => ({}), readBacking: async ({ tokens }: { tokens: { symbol: string }[] }) => {
    const sums = tokens.map(({ symbol }) => ({ symbol, held, owed }));
    if (takes) await wait(takes);
    if (fails) throw new Error("No answer");
    return sums;
  } });
  mocked("./council.ts", { AWAY: "", NOBODY: "", UNREAD: "", readCouncil: never, seatText() {}, trustText() {}, works() {} });
  mocked("./pulse.ts", { ANSWER_MS: 4000, GATEWAY: "", LOW_GB: 10, LOW_MEMORY: 0.35, isLow() {}, isResting() {}, onLedger: (take: typeof ledger) => (ledger = take), onSession: (take: typeof hears) => (hears = take), paceText() {} });
  mocked("./headline.ts", { headline: (parts: { name: string; good: unknown }[]) => ((verdict = parts.find(({ name }) => name === "money")!.good), "") });
  mocked("./shell.ts", { APPS: {} });
  mocked("./signers.ts", { watchChange() {} });
  t.mock.method(console, "warn", () => {});
  const status = { hub: "HUB", operator: 1, network: {}, feeds: [], tokens: [{ symbol: "XLM", stellar: "CX", engine: "x" }], freeGb: 100, cashOuts: { waiting: 1, seconds: 0, failed: 0, unpaidAge: 1, unpaid: { CX: { amount: "10" } } } };
  /** Whether Stellar closes a ledger every five seconds, which this page hears of while it is seen. */
  let [goesOn, went] = [true, 0];
  /** Time goes on, a second at a time, and the session answers every other one, unless it is `away`, or refuses the calls. */
  const after = async (seconds: number, session: object | "crowded" | "away" = status) => {
    for (let i = 0; i < seconds; i++) {
      t.mock.timers.tick(1000);
      if (goesOn && !(globalThis.document as { hidden: boolean }).hidden && went++ % 5 === 0) ledger({ sequence: went });
      if (typeof session === "object" && i % 2 === 0) hears({ status: { ...session }, asked: Date.now() });
      if (session === "away") hears(undefined);
      for (let turns = 0; turns < 10; turns++) await new Promise((done) => setImmediate(done));
    }
  };
  const shown = () => {
    const row = rows.find(({ dataset }) => dataset.check === "money")!;
    return [row.className, row.querySelector("dd").textContent, ...table.map(({ cells }) => cells.map(({ textContent }) => textContent).join(" "))];
  };
  const BESIDE = "What waits to be paid out comes on top and stands in its own column. The hub is HUB";
  const good = ["good", `The hub's books have all that the accounts in the session have. ${BESIDE}`, "XLM 0.0000100 0.0000090 0.0000010"];
  const none = "XLM Unknown Unknown Unknown", unknown = ["", "Unknown, as it can't be read now", none];
  /** Stellar doesn't answer, and the session does. */
  const unread = [...unknown.slice(0, 2), "XLM Unknown Unknown 0.0000010"];
  await import("./status.ts");

  await after(6);
  assert.deepEqual(shown(), good);
  assert.deepEqual(table[0]!.cells.map((one) => (one as unknown as { dataset: { in: string } }).dataset.in), ["Token", "In the hub's books", "Accounts have", "Waits to be paid out"]);

  // Stellar's server doesn't answer, answers too late, or refuses. For a while what was read stands, and then it doesn't.
  for (const [ms, isRefused] of [[30_000, true], [45_000, false], [0, true]] as const) {
    [takes, fails] = [ms, isRefused];
    await after(20);
    assert.deepEqual(shown(), good);
    await after(16);
    assert.deepEqual(shown(), unread, `${ms} ms`);
    await after(600);
    assert.deepEqual([verdict, ...shown()], ["unread", ...unread], `${ms} ms, for long`);
    [takes, fails] = [0, false];
    await after(55);
    assert.deepEqual(shown(), good);
  }
  // Its age counts from when it was asked for.
  takes = 20_000;
  await after(26);
  [takes, fails] = [0, true];
  await after(24);
  assert.deepEqual(shown(), unread);
  fails = false;
  await after(6);
  // Nobody loses what they have selected in the row while nothing changes.
  const written = wrote;
  await after(20);
  assert.equal(wrote, written);
  // A slow one is good enough, and so is a lack that it shows.
  takes = 10_000;
  for (let i = 0; i < 60; i++) {
    await after(1);
    assert.deepEqual(shown(), good);
  }
  held = 50n;
  await after(60);
  const bad = ["bad", `Only 0.0000050 XLM in the hub's books for 0.0000090 in the session. ${BESIDE}`, "XLM 0.0000050 0.0000090 0.0000010"];
  assert.deepEqual(shown(), bad);
  [held, takes] = [100n, 0];
  await after(20);
  assert.deepEqual(shown(), good);

  // Nor does a clock that is set back make anything new.
  back = 3_600_000;
  hears({ status, asked: Date.now() });
  assert.deepEqual(shown().slice(0, 2), ["", "Unknown, as it can't be read now"]);
  await after(10);
  assert.deepEqual(shown(), good);

  // One answer that is missed takes nothing away.
  ledger(undefined, false);
  assert.deepEqual(shown(), good);
  await after(20);
  assert.deepEqual(shown(), good);

  // Stellar's server answers, but has had no new ledger for a while.
  goesOn = false;
  ledger(undefined, true);
  assert.deepEqual(shown(), unread);
  await after(30);
  ledger(undefined, false);
  await after(30);
  assert.deepEqual(shown(), unread);
  // Nothing is asked for before it is known to go on, which takes two new ledgers.
  goesOn = true;
  while (went % 5) went++;
  await after(5);
  assert.deepEqual(shown(), unread);
  await after(1);
  assert.deepEqual(shown(), good);
  // It stands still only while it is read.
  takes = 8000;
  await after(6);
  ledger(undefined, true);
  await after(8);
  assert.deepEqual(shown(), unread);
  takes = 0;
  await after(12);
  assert.deepEqual(shown(), good);

  // The tab is hidden for an hour, in which it reads nothing.
  (globalThis.document as { hidden: boolean }).hidden = true;
  await after(3600);
  assert.deepEqual(shown(), unread);
  (globalThis.document as { hidden: boolean }).hidden = false;
  looks();
  assert.deepEqual(shown(), ["", "Asking", unread[2]], "nobody has tried to read it yet");
  await after(10);
  assert.deepEqual(shown(), good);

  // The session refuses calls: what waits is as old as its last answer, whatever else is read.
  await after(26, "crowded");
  assert.deepEqual(shown(), good);
  fails = true;
  await after(7, "crowded");
  assert.deepEqual(shown(), [...good.slice(0, 2), "XLM 0.0000100 0.0000090 Unknown"]);
  await after(40, "crowded");
  assert.deepEqual(shown(), unknown);
  fails = false;
  await after(6);
  assert.deepEqual(shown(), good);

  // It answers, but what it says is as old as the newest block that it counted.
  const aged = (unpaidAge?: number) => ({ ...status, cashOuts: { ...status.cashOuts, unpaidAge } });
  await after(6, aged(20));
  assert.deepEqual(shown(), good);
  for (const age of [31, undefined]) {
    await after(6, aged(age));
    assert.deepEqual(shown(), [...good.slice(0, 2), "XLM 0.0000100 0.0000090 Unknown"], `${age}`);
  }
  await after(6);
  assert.deepEqual(shown(), good);

  // One count can be a server that is behind. A second one isn't, also if the session didn't answer in between.
  held = 80n;
  await after(5);
  assert.deepEqual(shown(), good);
  await after(1, "away");
  assert.deepEqual(shown(), ["", "Unknown while the session isn't answering", none]);
  await after(10);
  assert.equal(shown()[0], "bad");
  // Nor does it say anything of another operator.
  const other = { ...status, operator: 2 };
  await after(1, other);
  assert.deepEqual([verdict, ...shown()], [undefined, "", "Asking", unread[2]]);
  // Within five seconds there is one reading.
  await after(4, other);
  assert.deepEqual(shown(), ["", "Asking", unread[2]]);
  await after(6, other);
  assert.equal(shown()[0], "bad");

  // Exact also where a number would round it, and an older gateway doesn't say what waits.
  [held, owed] = [90071992547409931234567n, 90071992547409931234567n];
  const { unpaid, ...older } = status.cashOuts;
  await after(10, { ...other, cashOuts: older });
  const exact = ["good", "XLM 9,007,199,254,740,993.1234567 9,007,199,254,740,993.1234567 Unknown"];
  assert.deepEqual([shown()[0], shown()[2]], exact);
  // Nor is it nothing if the session names the token in another way.
  await after(10, { ...other, cashOuts: { ...older, unpaidAge: 1, unpaid: { x: { amount: "0" } } } });
  assert.deepEqual([shown()[0], shown()[2]], exact);
});

/** The page with its real `pulse.ts`, each time as if it was just opened. Stellar's server says `health`, and time goes on by `everyMs`. */
async function opened(t: TestContext, name: string) {
  const hooks = registerHooks({
    resolve: (path, context, next) => next(path === "./pulse.ts" ? `${path}?${name}` : path, context),
    load(url, context, next) {
      const file = next(url, context);
      return /\/(status|pulse)\.ts\?/.test(url) ? { ...file, source: `import.meta.env = { VITE_GATEWAY: "session" }; ${Buffer.from(file.source as Uint8Array)}` } : file;
    },
  });
  t.after(() => hooks.deregister());
  const page = readFileSync(new URL("../status/index.html", import.meta.url), "utf8");
  const rows = [...page.matchAll(/data-check="(\w+)"/g)].map(([, check]) => {
    const parts: Record<string, { textContent: string }> = { dt: { textContent: check! }, dd: { textContent: "" } };
    return { dataset: { check: check! }, className: "", querySelector: (part: string) => parts[part]! };
  });
  const made = () => ({ dataset: {}, textContent: "", cells: [] as { textContent: string }[], append(...all: { textContent: string }[]) { this.cells.push(...all); } });
  let table: ReturnType<typeof made>[] = [];
  const books = { dataset: {}, tHead: { rows: [{ cells: [] }] }, tBodies: [{ replaceChildren: (...all: typeof table) => void (table = all) }] };
  const document = Object.assign(new EventTarget(), { hidden: false, createElement: made, getElementById: (id: string) => (id === "books" ? books : { textContent: "", hidden: false }), querySelectorAll: () => rows });
  Object.assign(globalThis, { document, matchMedia: () => new EventTarget() });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
  t.mock.method(performance, "now", () => Date.now() - 1_700_000_000_000);
  t.mock.method(console, "warn", () => {});

  const tokens = [{ symbol: "XLM", stellar: "CX", engine: "x" }, { symbol: "USD", stellar: "CU", engine: "u" }];
  const status = {
    hub: "HUB", operator: 1, network: { rpcUrl: "stellar" }, feeds: [], tokens, block: 1, freeGb: 100,
    cashOuts: { waiting: 2, seconds: 0, failed: 0, unpaidAge: 1, unpaid: { CU: { amount: "3" }, CX: { amount: "10" } } },
  };
  const stellar = { health: (): object => ({}) };
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url === "stellar" ? Response.json({ id: 1, ...stellar.health() }) : url.startsWith("session/status") ? Response.json(status) : new Response("", { status: 404 }));
  const never = () => new Promise(() => {});
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  mocked("@flyby/sdk", { ...sdk, connect: async () => ({}), readBacking: async () => {
    // Or it would always be read at the very moment when the ledgers are asked for.
    await new Promise((done) => setTimeout(done, 300));
    return [{ symbol: "XLM", held: 100n, owed: 90n }, { symbol: "USD", held: 7n, owed: 5n }];
  } });
  mocked("./council.ts", { AWAY: "", NOBODY: "", UNREAD: "", readCouncil: never, seatText() {}, trustText() {}, works() {} });
  mocked("./shell.ts", { APPS: {} });
  mocked("./signers.ts", { watchChange() {} });
  await import(`./status.ts?${name}`);
  return {
    stellar,
    async after(seconds: number, look = () => {}, everyMs = 1000) {
      for (let left = seconds * 1000; left > 0; left -= everyMs) {
        t.mock.timers.tick(everyMs);
        for (let turns = 0; turns < 20; turns++) await new Promise((done) => setImmediate(done));
        look();
      }
    },
    hide(hidden: boolean) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    shown() {
      const row = rows.find(({ dataset }) => dataset.check === "money")!;
      return [row.className, row.querySelector("dd").textContent.split(".")[0], ...table.map(({ cells }) => cells.map(({ textContent }) => textContent).join(" "))];
    },
  };
}
const healthy = (latestLedger: number, closed = Date.now()) => ({ result: { latestLedger, latestLedgerCloseTime: String(Math.floor(closed / 1000)) } });
/** A ledger every five seconds. */
const goingOn = () => healthy(Math.floor(Date.now() / 5000), Math.floor(Date.now() / 5000) * 5000);
const FULL = ["good", "The hub's books have all that the accounts in the session have", "XLM 0.0000100 0.0000090 0.0000010", "USD 0.0000007 0.0000005 0.0000003"];
const NONE = ["XLM Unknown Unknown 0.0000010", "USD Unknown Unknown 0.0000003"];
const ASKING = ["", "Asking", ...NONE], UNREAD = ["", "Unknown, as it can't be read now", ...NONE];

test("a page that was just opened shows the money once Stellar closed a ledger, each token's in its own row", async (t) => {
  const { stellar, after, shown } = await opened(t, "opened");
  stellar.health = goingOn;
  await after(2);
  assert.deepEqual(shown(), ASKING);
  await after(6);
  assert.deepEqual(shown(), FULL);
  await after(120, () => assert.deepEqual(shown(), FULL));
});

for (const [name, health] of Object.entries({
  "answers as if nothing was wrong": () => healthy(7, 1_799_996_400_000),
  "says that its newest ledger is old": () => ({ error: { code: -32603, message: "latency (1h0m0s) since last known ledger closed is too high (>30s)" } }),
}))
  test(`nothing that a Stellar server says which stands still counts, though it ${name}`, async (t) => {
    const { stellar, after, shown, hide } = await opened(t, name.replaceAll(" ", "-"));
    stellar.health = health;
    await after(1);
    await after(28, () => assert.deepEqual(shown(), ASKING));
    await after(5);
    await after(60, () => assert.deepEqual(shown(), UNREAD));

    // It goes on, and then stops while nobody looks.
    stellar.health = goingOn;
    await after(12);
    assert.deepEqual(shown(), FULL);
    if ("error" in health()) {
      // It can say so sooner than half a minute after this page heard of its newest ledger.
      stellar.health = health;
      await after(1);
      await after(40, () => assert.deepEqual(shown(), UNREAD), 100);
      stellar.health = goingOn;
      await after(12);
      assert.deepEqual(shown(), FULL);
    }
    hide(true);
    await after(3600);
    const last = goingOn();
    stellar.health = () => ("error" in health() ? health() : last);
    hide(false);
    assert.deepEqual(shown().slice(0, 2), ["", "Asking"]);
    await after(29, () => assert.notEqual(shown()[0], "good"));
    await after(5);
    await after(60, () => assert.deepEqual(shown(), UNREAD));
    stellar.health = () => healthy(Math.floor(Date.now() / 5000) + 10);
    await after(12);
    assert.deepEqual(shown(), FULL);
  });

test("two Stellar servers that stand still and answer in turn never look like a new ledger after the first time", async (t) => {
  const { stellar, after, shown } = await opened(t, "in-turn");
  const turns = [7, 8, 7, 7, 8, 8, 7];
  let asked = 0;
  stellar.health = () => healthy(turns[asked++ % turns.length]!, 1_799_996_400_000);
  await after(65);
  await after(600, () => assert.deepEqual(shown(), UNREAD));
  stellar.health = goingOn;
  await after(12);
  assert.deepEqual(shown(), FULL);
});
