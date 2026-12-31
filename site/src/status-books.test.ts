import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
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
  /** Time goes on, a second at a time, and the session answers every other one, unless it is `away`, or refuses the calls. */
  const after = async (seconds: number, session: object | "crowded" | "away" = status) => {
    for (let i = 0; i < seconds; i++) {
      t.mock.timers.tick(1000);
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
  ledger({ sequence: 1 });
  ledger(undefined, false);
  assert.deepEqual(shown(), good);
  await after(20);
  assert.deepEqual(shown(), good);

  // Stellar's server answers, but has had no new ledger for a while.
  ledger(undefined, true);
  assert.deepEqual(shown(), unread);
  await after(30);
  ledger(undefined, false);
  await after(30);
  assert.deepEqual(shown(), unread);
  // What was asked for before it went on is still of the old one,
  takes = 8000;
  await after(6);
  ledger({ sequence: 2 });
  for (let i = 0; i < 7; i++) {
    await after(1);
    assert.deepEqual(shown(), unread);
  }
  // also if it stood still only while that was read.
  await after(12);
  assert.deepEqual(shown(), good);
  await after(3);
  ledger(undefined, true);
  ledger({ sequence: 3 });
  await after(4);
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
  await after(6);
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
