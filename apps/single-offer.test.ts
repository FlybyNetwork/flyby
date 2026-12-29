// The single offer's page, whose seller gets the prices home whatever the session does.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { document, Element } from "./pretend.page.ts";
import { localStorage } from "./pretend.ts";

// Only Vite fills in `import.meta.env`.
registerHooks({ load(url, context, next) {
  const file = next(url, context);
  return url.includes("/offer/src/main.ts") ? { ...file, source: Buffer.from(file.source as Uint8Array).toString().replace("import.meta.env", "({})") } : file;
} });
const { setTimeout: wait } = globalThis;
Object.assign(globalThis, { setTimeout: (then: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => wait(() => then(...args), ms / 100).unref() });

const parts = new Map<string, Element>();
const part = (id: string) => {
  if (!parts.has(id)) parts.set(id, Object.assign(new Element(), { id }));
  return parts.get(id)!;
};
const BUTTONS = ["price", "over", "raise", "move", "commit", "buy", "home", "back"];
Object.assign(document, { getElementById: part, querySelectorAll: () => BUTTONS.map(part) });

const seller = Keypair.random();
const contracts = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test", friendbot: "" }, hub: "HUB", operator: 3, home: "HOME", app: "11111111111111111111111111111111" };
globalThis.fetch = async () => Response.json(contracts);

/** `pretend.ts` ends the others after each test. */
const modules = new (mock.constructor as new () => typeof mock)();

/** What Stellar has: the offer, its loan and the newest ledger. */
let offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
let record: { delegation: bigint; rollback_from?: number } | undefined;
let sequence = 100;
/** Whether the gateway answers, the loan that the session has, and whether it lets go of one that is asked for. */
let [answers, held, lets]: [boolean, bigint | undefined, boolean] = [true, undefined, true];
let calls: string[] = [];
const call = <T>(name: string, then: (args: never) => T) => async (args: never) => ({
  sign: async () => {},
  send: async () => (calls.push(name), { result: then(args) }),
});
class Offer {
  get_offer = async () => ({ result: offer });
  updt_price = call("price", (to: { sell_price: number; buy_price: number }) => { offer = { ...offer, ...to }; });
  lend = call("lend", () => { record = { delegation: 9n }; held = 9n; return 9n; });
  request_undelegation = call("ask", () => { if (lets) record = held = undefined; else record!.rollback_from = sequence + 720; });
  rollback = call("rollback", () => { record = undefined; offer = { ...offer, sell_price: 0, buy_price: 0 }; });
}
const until = async (_: number, met: () => Promise<unknown>) => {
  for (let i = 0; i < 20; i++) if (await met()) return; else await new Promise((done) => wait(done, 1));
  throw new Error("too long");
};
const flyby = {
  status: contracts, wallet: () => ({ account: { address: new Uint8Array(32) } }), follow() {}, hasRoom: async () => {},
  record: async () => record,
  arrived: async (id: bigint, left?: () => Promise<boolean>) => {
    await until(0, async () => held === id || (await left?.()));
    return held === id;
  },
};
modules.module("@flyby/sdk", { namedExports: {
  ...sdk, until,
  openFlyby: async () => answers ? flyby : Promise.reject(new Error("fetch failed")),
  openHub: () => ({ record: async () => ({ result: record }) }),
  openRpc: () => ({ getAccount: async () => ({}), getLatestLedger: async () => ({ sequence }) }),
} });
modules.module("@flyby/sdk/bindings/stellar/offer/index.js", { namedExports: { Client: Offer } });
modules.module("./storage.ts", { namedExports: { STORAGE: 0n, fund: async () => {} } });
modules.module("./offer/src/offer.ts", { namedExports: { Offer: { v0_1: { prices: { view: async () => ({ value: { sell_price: 1000n, buy_price: 500n } }) }, updtPrice: {}, commit: {} } } } });
modules.method(console, "warn", () => {});

const free = () => BUTTONS.filter((id) => part(id).ariaDisabled === "false" && !part(id).hidden);
const says = () => part("notice").textContent;
const has = async (...ids: string[]) => {
  for (let i = 0; i < 300 && String(free()) !== String(ids); i++) await new Promise((done) => wait(done, 5));
  assert.deepEqual(free(), ids, says());
};
const press = (id: string) => {
  calls = [];
  part(id).dispatchEvent(new Event("click", { cancelable: true }));
};
let opened = 0;
async function open() {
  parts.clear();
  localStorage.setItem("offer-test-keys HOME", JSON.stringify({ seller: seller.secret(), player: Array(32).fill(1) }));
  await import(`./offer/src/main.ts?${opened++}`);
}
const UP = ["raise", "move", "commit", "buy", "home"];

test("prices that the session doesn't give back are taken back on Stellar, and no price is set unasked", async () => {
  await open();
  await has("over", "buy");
  press("over");
  await has(...UP);
  assert.deepEqual(calls, ["lend"]);
  lets = false;
  press("home");
  await new Promise((done) => wait(done, 300));
  assert.match(says(), /in about 60 min/);
  assert.deepEqual([calls, free()], [["ask"], []]);
  sequence += 720;
  await has("back");
  press("back");
  await has("price");
  assert.deepEqual([calls, part("price").textContent], [["rollback"], "Set $0.250"]);
  assert.match(part("there").textContent, /^No valid price/);
  press("price");
  await has("over", "buy");
  assert.deepEqual([calls, offer.buy_price], [["price"], 250]);
});

test("the way home needs no session", async () => {
  [answers, record, held] = [false, { delegation: 9n }, undefined];
  await open();
  await has("home");
  press("home");
  await new Promise((done) => wait(done, 100));
  sequence += 720;
  await has("back");
  press("back");
  for (let i = 0; i < 300 && record; i++) await new Promise((done) => wait(done, 5));
  await new Promise((done) => wait(done, 50));
  assert.match(says(), /^Can't reach the session/);
  assert.deepEqual(free(), []);
  record = { delegation: 9n };
  offer = { ...offer, seller: Keypair.random().publicKey() };
  await open();
  assert.deepEqual([free(), says()], [[], "Another browser made this offer, so only that one can change its price. Can't reach the session. Start it, then reload the page."]);
});

test("a tab goes on with prices that another one has lent again, and can ask for those the session doesn't have", async () => {
  [answers, record, held, lets] = [true, { delegation: 9n }, 9n, true];
  offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
  await open();
  await has(...UP);
  record = { delegation: held = 10n };
  press("commit");
  await has(...UP);
  press("home");
  await has("over", "buy");
  [record, held] = [{ delegation: 11n }, undefined];
  await open();
  await has("over", "home");
  press("home");
  await has("over", "buy");
});
