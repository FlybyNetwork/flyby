import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";

test("the status page shows a shortfall only once it stays, and no sum of an operator that is gone", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return url.endsWith("/status.ts") ? { ...file, source: `import.meta.env = {}; ${Buffer.from(file.source as Uint8Array)}` } : file;
    },
  });
  const page = readFileSync(new URL("../status/index.html", import.meta.url), "utf8");
  const rows = [...page.matchAll(/data-check="(\w+)"/g)].map(([, check]) => {
    const parts: Record<string, { textContent: string }> = { dt: { textContent: check! }, dd: { textContent: "" } };
    return { dataset: { check: check! }, className: "", querySelector: (part: string) => parts[part]! };
  });
  const made = () => ({ dataset: {}, textContent: "", cells: [] as { textContent: string }[], append(...all: { textContent: string }[]) { this.cells.push(...all); } });
  let table: ReturnType<typeof made>[] = [];
  const heads = [.../<table[^>]*id="books">.*?<\/table>/s.exec(page)![0].matchAll(/<th>(.*?)<\/th>/g)].map(([, textContent]) => ({ textContent }));
  const books = { tHead: { rows: [{ cells: heads }] }, tBodies: [{ replaceChildren: (...all: typeof table) => void (table = all) }] };
  Object.assign(globalThis, { document: { hidden: false, createElement: made, getElementById: (id: string) => (id === "books" ? books : { textContent: "", hidden: false }), querySelectorAll: () => rows } });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  t.mock.method(performance, "now", () => Date.now());

  let hears!: (session?: object) => void;
  let holds: () => Promise<{ deposited: bigint; paid: bigint }>;
  const never = () => new Promise(() => {});
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  const real = { ...(await import("./books.ts")) };
  mocked("@flyby/sdk", { ...sdk, connect: async () => ({}) });
  mocked("./books.ts", { ...real, from: (_: unknown, __: unknown, status: object) => ({ status, pool: () => holds(), owed: async () => 90n }) });
  let [isStellarAway, isStellarSlow] = [true, false];
  let looks = 0;
  mocked("../../live/holdings.ts", { holdings: async () => (looks++, isStellarSlow ? never() : isStellarAway ? Promise.reject(new Error("No answer")) : { tokens: [{ symbol: "XLM", books: 300n, has: 300n }], isAll: true }) });
  mocked("./council.ts", { AWAY: "", NOBODY: "", UNREAD: "", readCouncil: never, seatText() {}, trustText() {}, works() {} });
  mocked("./pulse.ts", { ANSWER_MS: 4000, GATEWAY: "", LOW_GB: 10, LOW_MEMORY: 0.35, isLow() {}, isResting() {}, onLedger() {}, onSession: (take: typeof hears) => (hears = take), paceText() {} });
  mocked("./shell.ts", { APPS: {} });
  mocked("./signers.ts", { watchChange() {} });
  t.mock.method(console, "warn", () => {});
  const settled = async () => {
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
  };
  const after = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settled();
  };
  /** One more count: the page reads the hub, and then the session answers again. */
  const next = async (session: object | undefined = status) => {
    await after(5000);
    await answers(session, 2000);
  };
  const answers = async (session: object | undefined, ms: number) => {
    await after(ms);
    hears(session && { status: session, asked: Date.now() });
    await settled();
  };
  const shown = () => {
    const row = rows.find(({ dataset }) => dataset.check === "money")!;
    return [row.className, row.querySelector("dd").textContent, table.map(({ cells }) => cells.map(({ textContent }) => textContent))];
  };
  const waiting = (amount: string) => ({ waiting: 0, seconds: 0, failed: 0, unpaid: { CX: { amount, surely: amount } } });
  const status = { hub: "HUB", operator: 1, network: {}, feeds: [], tokens: [{ symbol: "XLM", stellar: "CX", engine: "11111111111111111111111111111111" }], freeGb: 100, cashOuts: waiting("10") };
  await import("./status.ts");

  holds = async () => ({ deposited: 100n, paid: 0n });
  await answers(status, 0);
  await answers(status, 2000);
  assert.deepEqual(shown().slice(0, 2), ["", "The hub's books have all that the session owes. Whether it has the tokens too can't be read now. The hub is HUB"]);
  isStellarAway = false;
  for (let i = 0; i < 3; i++) await next();
  assert.deepEqual([looks, ...shown()], [2, "good", "The hub holds all that the session owes. The hub is HUB", [["XLM", "0.0000100", "0.0000090", "0.0000010"]]], "asked again soon after no answer");

  // It is paid out after the last answer, so that one is too old to compare. The page waits for one that was asked for later.
  holds = async () => ({ deposited: 100n, paid: 10n });
  await after(5000);
  assert.equal(shown()[0], "good");
  hears({ status, asked: Date.now() });
  await settled();
  assert.equal(shown()[0], "good", "the gateway may have counted a second ago");
  await answers({ ...status, cashOuts: waiting("0") }, 2000);
  assert.deepEqual(shown(), ["good", "The hub holds all that the session owes. The hub is HUB", [["XLM", "0.0000090", "0.0000090", "0.0000000"]]]);
  // While the session refuses calls nothing is compared, and nothing that was read long before.
  holds = async () => ({ deposited: 90n, paid: 10n });
  await after(5000);
  await answers(status, 60_000);
  assert.equal(shown()[0], "good");

  const short = { deposited: 109n, paid: 10n };
  holds = async () => short;
  for (let i = 0; i < 3; i++) await next();
  assert.deepEqual(shown().slice(0, 2), ["", "At the last count the hub held less than the session owes. Counting again. The hub is HUB"], "a server can be a few ledgers behind");
  await next();
  assert.deepEqual(shown().slice(0, 2), ["bad", "The hub holds 0.0000001 XLM less than the session owes. The hub is HUB"]);

  // An answer that doesn't come says nothing about the money.
  for (let i = 0; i < 6; i++) {
    if (i % 3 === 2) {
      hears(undefined);
      assert.equal(shown()[1], "Unknown while the session isn't answering");
      await answers(status, 2000);
    }
    await next();
    assert.equal(shown()[0], "bad", `after ${i} more`);
  }
  // A balance that was read an hour ago, before the page was hidden, says nothing now.
  holds = async () => ({ deposited: 110n, paid: 10n });
  await next();
  assert.equal(shown()[0], "good");
  isStellarSlow = true;
  await after(3_600_000);
  await answers(status, 2000);
  await next();
  assert.deepEqual(shown().slice(0, 2), ["", "The hub's books have all that the session owes. Looking whether it has the tokens too. The hub is HUB"]);
  isStellarSlow = false;
  holds = async () => short;
  for (let i = 0; i < 4; i++) await next();
  assert.equal(shown()[0], "bad");

  // An answer that was asked for before the change comes after it.
  let late!: (pool: typeof short) => void;
  holds = () => new Promise((done) => (late = done));
  await after(5000);
  const other = { ...status, operator: 2 };
  await answers(other, 2000);
  const unknown = [["XLM", "Unknown", "Unknown", "Unknown"]];
  assert.deepEqual(shown(), ["", "Asking", unknown]);
  holds = async () => short;
  late(short);
  await settled();
  await answers(other, 2000);
  assert.deepEqual(shown(), ["", "Asking", unknown]);
  await next(other);
  assert.equal(shown()[0], "", "the new operator's are counted anew");
  assert.match(String(shown()[1]), /^At the last count/);

  hears(undefined);
  assert.deepEqual(shown(), ["", "Unknown while the session isn't answering", unknown]);
});
