import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { address, anything, session, Store } from "../../pretend.ts";
import { budget } from "./budget.ts";
import { Program } from "./program.ts";

const { TOKEN } = sdk;
type Element = { textContent: string; hidden: boolean; click: () => Promise<void> };
const elements = new Map<string, Element>();
/** Remembers its text, and calls what was given for a click. */
function element(): Element {
  let clicked = async (_: object) => {};
  return anything({
    textContent: "", value: "5", hidden: false, ariaDisabled: "false", childElementCount: 0, children: [], dataset: {}, style: anything(), checkVisibility: () => true,
    addEventListener: (kind: string, pressed: typeof clicked) => { if (kind === "click") clicked = pressed; },
    click: () => clicked({ preventDefault() {} }),
  });
}
const part = (id: string) => elements.get(id) ?? elements.set(id, element()).get(id)!;
const held = new Set<string>();
Object.assign(globalThis, {
  document: anything({ hidden: false, activeElement: null, querySelectorAll: () => [], getElementById: part }),
  sessionStorage: new Store(), setInterval: () => 0, matchMedia: () => ({ matches: true }),
});
Object.defineProperty(globalThis, "navigator", { value: { locks: {
  request: async (name: string, _: object, work: (lock: object | null) => unknown) => {
    if (held.has(name)) return work(null);
    held.add(name);
    try { return await work({}); } finally { held.delete(name); }
  },
} } });
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  const found = await next(url, context);
  return url.includes("/budget/src/main.ts") ? { ...found, source: String(found.source).replace("import.meta.env", "({})") } : found;
}`)}`);

/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
const { flyby } = session();
const app = toBase58(address(1)), shop = address(2);
type Watch = { read: () => Promise<unknown>; show: (all: unknown) => void; take: (events: object[]) => boolean };
let watch!: Watch;
Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
Object.assign(flyby, { watch: (given: Watch) => ((watch = given), { again: async () => given.show(await given.read()) }) });
const who = { address: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7", how: "wallet" };
modules.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app, home: "home" } }) } });
modules.module("../../signin.ts", { namedExports: { NotSignedIn: class extends Error {}, startSignIn: () => ({ who, need: async () => who, moneyAgain: async () => {}, wanted() {}, onChange() {} }) } });
modules.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: Date.now, heard() {} }) } });
modules.module("./budget.ts", { namedExports: { ...await import("./budget.ts"), budget: { v0_1: { ...budget.v0_1, PayEvent: { filter: () => ({}), decode: (e: { to?: Uint8Array }) => e.to && { topics: { to: e.to, budget: 7n }, fields: { order: 1n, amount: 1n } } } } } } });
const at = (seconds: number) => BigInt(Date.now() + seconds * 1000) * 1_000_000n;
const running = { to: shop, per_minute: TOKEN, ends: at(200), full_at: at(0), left: 5n * TOKEN, spent: 0n, over: false, returned: 0n, over_in: 0n };
let [now, end] = [running, async () => {}];
modules.module("./owner.ts", { namedExports: { START: 100, isWaiting: () => false, Owner: class {
  place = { id: 0n, session: 7n, key: new Uint8Array(32) };
  shopKey = new Uint8Array(32);
  program = new Program(flyby, address(1), address(3));
  balance = async () => 100n * TOKEN;
  approved = async () => true;
  look = async () => now;
  find = async () => {};
  end = () => end();
  returned = async () => {};
} } });
modules.method(flyby_engine.v0_1.PriceEvent, "decode", () => undefined);
modules.method(FlybyFeed.v0_1.quote, "view", async () => ({ value: { price: 100_000n * 10n ** 8n } }));
let spending = 0;
modules.method(Program.prototype, "spend", async (_id: bigint, _amount: bigint, { isOn }: { isOn: () => boolean }) => {
  spending++;
  while (isOn()) await wait(2);
  spending--;
});
await import("./main.ts");
const again = async () => watch.show(await watch.read());

test("one tab spends at a time, and one that was stopped can start again", async () => {
  held.add(`budget-${app}-7`);
  await part("run").click();
  await wait(10);
  assert.equal(spending, 0);
  assert.equal(part("pace").textContent, "The program runs in another tab of yours.");
  held.clear();
  await part("run").click();
  await part("run").click();
  await part("run").click();
  await wait(10);
  assert.equal(spending, 1);
  assert.equal(part("run").textContent, "Stop the program");
});

test("it counts the payments it hears of, and not those from while it slept", async () => {
  // All of a while are read at once after it.
  mock.method(flyby.client, "getEvents", async () => ({ events: Array(300).fill({ to: shop, event: { to: shop } }), nextCursor: null, latestIndexedBlockHeight: 1n }));
  await again();
  assert.equal(part("pace").textContent, "It runs while this page is open.");
  assert.ok(watch.take([{ to: shop }, { to: address(5) }, { to: shop }]));
  await again();
  assert.match(part("pace").textContent, /^2 payments in the last 5 seconds/);
});

test("the program goes on until the owner has signed the end, and stops then", async () => {
  end = async () => { throw new Error("User declined"); };
  await part("end").click();
  await wait(10);
  assert.equal(spending, 1);
  end = async () => { now = { ...running, over: true, returned: 4n * TOKEN, left: 0n, spent: TOKEN, over_in: 9n }; };
  await part("end").click();
  await wait(10);
  assert.equal(spending, 0);
  await again();
  assert.equal(part("state").textContent, "Your last budget is over. It spent 1 XLM. The other 4 XLM has arrived in your Stellar account.");
});
