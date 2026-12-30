import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";

test("the explorer starts anew for another operator on the same hub, and names the callers also if the session comes back later", async (t) => {
  const element = (): object => new Proxy(() => {}, { apply: () => element(), get: (own: object, name) => Reflect.get(own, name) ?? element() });
  const status = { network: {}, hub: "HUB", operator: 1, tokens: [] };
  const named: object[] = [];
  let reloads = 0;
  Object.assign(globalThis, {
    document: { getElementById: element, createElement: element },
    location: { search: "", pathname: "/explorer/", reload: () => reloads++ },
    localStorage: { getItem: () => JSON.stringify(status) },
  });
  let hears!: (session?: object) => Promise<void>;
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  mocked("@flyby/sdk", { ...sdk, openHub: () => ({}) });
  mocked("./shell.ts", {});
  mocked("./pulse.ts", { ANSWER_MS: 0, GATEWAY: "", onLedger() {}, onSession: (take: typeof hears) => (hears = take) });
  mocked("./entries.ts", { NAMES: {}, known: new Map(), aboutLink() {}, detail() {}, learnApps: async () => {}, learnNames: async () => {}, link: element, nameOf() {}, row: element, short() {}, showRows() {}, tokens() {}, txLink() {} });
  mocked("./council.ts", { readCouncil() {}, signersIn() {} });
  mocked("./ledger.ts", { BACK: 720, readHub() {} });
  mocked("./callers.ts", { showCallers: () => ({ of: (its: object) => named.push(its), draw() {} }) });
  mocked("./draws.ts", { showDraws: async () => {} });
  mocked("./readings.ts", { showReadings() {} });
  mocked("./signers.ts", { markChanges: async () => false, watchChange() {} });
  mocked("../../apps/moved.ts", { whenMoved() {} });
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
  await import("./explorer.ts");
  await hears(undefined);
  assert.deepEqual(named, []);
  await hears({ status });
  await hears({ status: { ...status } });
  assert.deepEqual([reloads, named.length], [0, 1]);
  await hears({ status: { ...status, operator: 2 } });
  assert.equal(reloads, 1);
});
