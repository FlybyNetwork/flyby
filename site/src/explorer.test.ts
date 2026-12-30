import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";

test("the explorer starts anew for another operator on the same hub, and names callers and apps also if they come later", async (t) => {
  const element = (): object => new Proxy(() => {}, { apply: () => element(), get: (own: object, name) => Reflect.get(own, name) ?? element() });
  const status = { network: {}, hub: "HUB", operator: 1, tokens: [] };
  const named: object[] = [];
  let reloads = 0;
  Object.assign(globalThis, {
    document: { getElementById: element, createElement: element, createTextNode: element, querySelector: (which: string) => ({ textContent: which }) },
    location: { search: "", pathname: "/explorer/", reload: () => reloads++ },
    localStorage: { getItem: () => JSON.stringify(status) },
  });
  let asked: string[] = [];
  let closes!: (ledger: object) => void;
  let hears!: (session?: object) => Promise<void>;
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  mocked("@flyby/sdk", { ...sdk, openHub: () => ({}) });
  mocked("./shell.ts", { APPS: { dice: "https://dice", tapline: "https://tapline" } });
  mocked("./pulse.ts", { ANSWER_MS: 0, GATEWAY: "", isTestnet: () => false, onLedger: (take: typeof closes) => (closes = take), onSession: (take: typeof hears) => (hears = take) });
  mocked("./council.ts", { readCouncil() {}, signersIn() {} });
  mocked("./ledger.ts", { BACK: 720, readHub() {} });
  mocked("./callers.ts", { showCallers: () => ({ of: (its: object) => named.push(its), draw() {} }) });
  mocked("./draws.ts", { showDraws: async () => {} });
  mocked("./readings.ts", { showReadings() {} });
  mocked("./signers.ts", { markChanges: async () => false, watchChange() {} });
  const watched: (string | undefined)[][] = [];
  mocked("../../apps/moved.ts", { whenMoved: (...what: string[]) => watched.push(what), startOver: (...what: string[]) => watched.push(what) });
  t.mock.method(console, "warn", () => {});
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const at = (letter: string) => `C${letter.repeat(55)}`;
  const on = (operator: number, home: string) => () => Response.json({ hub: "HUB", operator, home: at(home) });
  const files: Record<string, () => Response> = { "https://dice/app.json": on(0, "A"), "https://tapline/market.json": on(1, "T"), "/counter.json": () => Response.json({ home: at("C"), app: "APP" }) };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.startsWith("https:")) asked.push(url);
    return files[url]?.() ?? new Response("", { status: 404 });
  });
  const { known } = await import("./entries.ts");
  await import("./explorer.ts");
  await hears(undefined);
  assert.deepEqual(named, []);
  await hears({ status });
  await hears({ status: { ...status } });
  assert.deepEqual([reloads, named.length], [0, 1]);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(watched, [["/counter.json", "APP"]], "it starts over once there is another than the one it loaded");

  let sequence = 0;
  /** Which files are asked for as a ledger closes at this time. */
  const ledger = async (time: number) => {
    [now, asked] = [time, []];
    closes({ sequence: ++sequence });
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
    return asked.sort();
  };
  const both = ["https://dice/app.json", "https://tapline/market-xlm.json", "https://tapline/market.json"];
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(asked.sort(), both);
  files["https://dice/app.json"] = () => new Response("", { status: 503 });
  assert.deepEqual(await ledger(5000), both, "Dice named an earlier session, so the next ledger asks again");
  files["https://dice/app.json"] = on(1, "D");
  files["https://tapline/market-xlm.json"] = on(1, "X");
  assert.deepEqual(await ledger(10_000), [], "nobody names one any more");
  assert.deepEqual([known.has(at("D")), known.has(at("X"))], [false, false]);
  assert.deepEqual(await ledger(66_000), both, "one that failed and a board that wasn't open are still asked");
  assert.deepEqual([known.has(at("D")), known.has(at("X"))], [true, true]);
  assert.deepEqual(await ledger(200_000), [], "each has named this session");
  await hears({ status: { ...status, operator: 2 } });
  assert.equal(reloads, 1);
});
