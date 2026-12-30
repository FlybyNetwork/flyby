// The pages of the counter and the single offer, whose owner gets the record home whatever the session does.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { contract, Keypair, scValToNative, StrKey } from "@stellar/stellar-sdk";
import { document, Element } from "./pretend.page.ts";
import { localStorage, offerLentTo } from "./pretend.ts";

// Only Vite fills in `import.meta.env`.
registerHooks({ load(url, context, next) {
  const file = next(url, context);
  return /\/(offer|starter)\/src\/main\.ts/.test(url) ? { ...file, source: Buffer.from(file.source as Uint8Array).toString().replace("import.meta.env", "({})") } : file;
} });
const { setTimeout: wait } = globalThis;
let timers: NodeJS.Timeout[] = [];
Object.assign(globalThis, { setTimeout: (then: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
  const timer = wait(() => then(...args), ms / 100).unref();
  timers.push(timer);
  return timer;
} });
const { now } = performance;
performance.now = () => now.call(performance) * 100;

const parts = new Map<string, Element>();
const part = (id: string) => {
  if (!parts.has(id)) parts.set(id, Object.assign(new Element(), { id }));
  return parts.get(id)!;
};
const BUTTONS = ["price", "over", "add", "raise", "move", "commit", "buy", "home", "back"];
Object.assign(document, { getElementById: part, querySelectorAll: (which: string) => BUTTONS.map(part).filter((b) => which === "button" || b.ariaDisabled === "false") });

const seller = Keypair.random();
const [HUB, OTHER_HUB] = [1, 2].map((n) => StrKey.encodeContract(Buffer.alloc(32, n))) as [string, string];
const HOME = "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI";
const contracts = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test", friendbot: "" }, hub: HUB, operator: 3, home: HOME, app: "11111111111111111111111111111111" };
globalThis.fetch = async () => Response.json(contracts);

/** `pretend.ts` ends the others after each test. */
const modules = new (mock.constructor as new () => typeof mock)();

/** What Stellar has: the offer, its loan and the newest ledger. */
let offer: { seller: string; sell_price: number; buy_price: number } | undefined = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
/** Whether Stellar gives no answer about it. */
let isDown = false;
/** Whether the faucet has nothing, and how often it was asked. */
let [isEmpty, asked] = [false, 0];
/** What it waits for before it gives. */
let first: Promise<unknown> | undefined;
let record: { delegation: bigint; operator: number; rollback_from?: number } | undefined;
let sequence = 100;
/** The hub that has it. */
let through = HUB;
/** Whether the gateway answers, the loan that the session has, and whether it lets go of one that is asked for. */
let [answers, held, lets]: [boolean, bigint | undefined, boolean] = [true, undefined, true];
let calls: string[] = [];
let failing = "";
/** Whether the session takes longer to have a loan than the page waits. */
let isSlow = false;
const call = <T>(name: string, then: (args: never) => T) => async (args: never) => ({
  sign: async () => { if (failing) throw new Told(failing); },
  send: async () => (calls.push(name), { result: then(args) }),
});
class Offer {
  get_offer = async () => {
    if (isDown) throw new Error("fetch failed");
    return offer ? { result: offer } : { simulation: { error: "no offer" }, get result() { throw new Error("no offer"); } };
  };
  create = call("create", () => { offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 250 }; });
  updt_price = call("price", (to: { sell_price: number; buy_price: number }) => { offer = { ...offer!, ...to }; });
  lend = call("lend", () => { record = { delegation: 9n, operator: 3 }; held = isSlow ? undefined : 9n; return 9n; });
  trade = call("trade", () => {});
  request_undelegation = call("ask", () => { if (lets) record = held = undefined; else record!.rollback_from = sequence + 720; });
  rollback = call("rollback", () => { record = undefined; offer = { ...offer!, sell_price: 0, buy_price: 0 }; });
}
/** Its owners, one for each client that signs. */
const owners: string[] = [];
class Counter {
  constructor({ publicKey }: { publicKey?: string }) { if (publicKey) owners.push(publicKey); }
  count = async () => ({ result: { unwrap: () => 5n } });
  delegate = call("lend", () => { record = { delegation: 9n, operator: 3 }; held = 9n; return { unwrap: () => 9n }; });
  request_undelegation = call("ask", () => { if (lets) record = held = undefined; else record!.rollback_from = sequence + 720; });
  rollback = call("rollback", () => { record = undefined; return { unwrap() {} }; });
}
const until = async (_: number, met: () => Promise<unknown>) => {
  for (let i = 0; i < 20; i++) if (await met()) return; else await new Promise((done) => wait(done, 1));
  throw new Error("too long");
};
const flyby = {
  status: { ...contracts, tokens: ["XLM", "TESTUSD"].map((symbol) => ({ symbol, stellar: HOME, engine: contracts.app })) }, wallet: () => ({ account: { address: new Uint8Array(32) } }), follow() {}, hasRoom: async () => {},
  arrived: async (id: bigint, left?: () => Promise<boolean>) => {
    await until(0, async () => held === id || (await left?.()));
    return held === id;
  },
};
modules.module("@flyby/sdk", { namedExports: {
  ...sdk, until,
  openFlyby: async () => answers ? flyby : Promise.reject(new Error("fetch failed")),
  openHub: (_: unknown, hub: string) => ({ record: async () => ({ result: record && hub === through ? { engine_app: new Uint8Array(32), ...record } : null }) }),
  openRpc: () => ({ getAccount: async () => ({}), getLatestLedger: async () => ({ sequence }), getContractData: async () => offerLentTo(record && through) }),
} });
modules.module("@flyby/sdk/bindings/stellar/offer/index.js", { namedExports: { Client: Offer } });
modules.module("@flyby/sdk/bindings/stellar/counter/index.js", { namedExports: { Client: Counter } });
modules.module("@flyby/sdk/bindings/flyby_counter.ts", { namedExports: { Counter: { v0_1: { count: { view: async () => ({ value: 6n }) } } } } });
modules.module("./storage.ts", { namedExports: { STORAGE: 0n, fund: async () => { asked++; await first; if (isEmpty) throw new Told("The test faucet is empty"); } } });
modules.module("./offer/src/offer.ts", { namedExports: { Offer: { v0_1: { prices: { view: async () => ({ value: { sell_price: 1000n, buy_price: 500n } }) }, updtPrice: {}, commit: {} } } } });
modules.method(console, "warn", () => {});
/** What the offer has to sell. */
let stock = 1000n * sdk.TOKEN;
modules.method(contract.AssembledTransaction, "build", async ({ method, args }: { method: string; args: { type: string }[] }) => {
  if (method === "transfer") return call("transfer", () => { stock += BigInt(scValToNative(args[2] as never)); })(undefined as never);
  return { result: stock };
});
const { Told } = await import("./money.ts");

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
const hears = async (what: RegExp) => {
  for (let i = 0; i < 300 && !what.test(says()); i++) await new Promise((done) => wait(done, 5));
  assert.match(says(), what);
};
let opened = 0;
async function open(app = "offer") {
  // The page before is gone.
  for (const timer of timers) clearTimeout(timer);
  timers = [];
  parts.clear();
  part("there").textContent = "–";
  if (app === "offer") localStorage.setItem(`test-keys ${HOME}`, JSON.stringify({ owner: seller.secret(), player: Array(32).fill(1) }));
  await import(`./${app}/src/main.ts?${opened++}`);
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
  await hears(/in about 60 min/);
  assert.deepEqual([calls, free()], [["ask"], []]);
  sequence += 720;
  await has("back");
  press("back");
  await has("price");
  assert.deepEqual([calls, part("price").textContent], [["rollback"], "Set $0.250"]);
  assert.match(part("there").textContent, /^No valid price/);
  press("price");
  await has("over", "buy");
  assert.deepEqual([calls, offer!.buy_price], [["price"], 250]);
});

test("the way home needs no session", async () => {
  [answers, record, held] = [false, { delegation: 9n, operator: 3 }, undefined];
  await open();
  await has("home");
  press("home");
  await hears(/^Stellar has asked for the prices/);
  sequence += 720;
  await has("back");
  press("back");
  for (let i = 0; i < 300 && record; i++) await new Promise((done) => wait(done, 5));
  await hears(/^Can't reach the session/);
  assert.deepEqual(free(), []);
  record = { delegation: 9n, operator: 3 };
  offer = { ...offer!, seller: Keypair.random().publicKey() };
  await open();
  assert.deepEqual([free(), says()], [[], "Another browser made this offer, so only that one can change its price. Can't reach the session. Start it, then reload the page."]);
});

test("a tab goes on with prices that another one has lent again, and can ask for those the session doesn't have", async () => {
  [answers, record, held, lets] = [true, { delegation: 9n, operator: 3 }, 9n, true];
  offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
  await open();
  await has(...UP);
  record = { delegation: held = 10n, operator: 3 };
  press("commit");
  await has(...UP);
  press("home");
  await has("over", "buy");
  [record, held] = [{ delegation: 11n, operator: 3 }, undefined];
  await open();
  await has("over", "home");
  press("home");
  await has("over", "buy");
});

test("prices that another session has can be asked for", async () => {
  [record, held, sequence] = [{ delegation: 9n, operator: 2 }, 9n, 100];
  await open();
  await has("over", "home");
  assert.match(says(), /^The prices are lent, and this session doesn't have them/);
  press("over");
  await has("over", "home");
  assert.deepEqual([calls, says()], [[], "Another session or an older contract has it. Bring it home first."]);
  press("home");
  await has("over", "buy");
});

test("prices that were lent through another hub come home on the page of this one", async () => {
  [record, held, through, lets, sequence] = [{ delegation: 9n, operator: 3, engine_app: new Uint8Array(32).fill(1) } as typeof record, undefined, OTHER_HUB, false, 100];
  await open();
  await has("over", "home");
  press("home");
  await hears(/^Stellar has asked for the prices/);
  sequence += 720;
  await has("back");
  press("back");
  await has("price");
  assert.deepEqual(calls, ["rollback"]);
  [through, lets] = [HUB, true];
  offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
});

test("a browser that keeps no keys lends nothing, and says why", async (t) => {
  t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", () => { throw new Error("QuotaExceededError"); });
  for (const app of ["offer", "starter"]) {
    parts.clear();
    localStorage.removeItem(`test-keys ${HOME}`);
    await assert.rejects(import(`./${app}/src/main.ts?${opened++}`), /doesn't keep the page's keys/);
    assert.deepEqual(free(), []);
    assert.match(says(), /^This browser doesn't keep the page's keys/);
  }
});

test("prices that take long to arrive can't be changed before, and can come home", async () => {
  [record, held, isSlow] = [undefined, undefined, true];
  await open();
  await has("over", "buy");
  press("over");
  await new Promise((done) => wait(done, 5));
  assert.deepEqual([free(), says()], [[], "Lending the prices. Stellar takes about 10 seconds."]);
  await has("over", "home");
  // It arrived after all.
  held = 9n;
  press("over");
  await has(...UP);
  assert.deepEqual(calls, []);
  isSlow = false;
  press("home");
  await has("over", "buy");
});

test("why the prices were not taken back is said, and stays", async () => {
  [record, held] = [{ delegation: 9n, operator: 3, rollback_from: sequence } as typeof record, undefined];
  await open();
  await has("back");
  failing = "The account has no XLM for the fee";
  press("back");
  await has("back");
  assert.equal(says(), failing);
  failing = "";
});

test("an offer is made once, with something to sell, and no answer is not taken for none", async () => {
  [answers, record, held, stock, isDown] = [true, undefined, undefined, 0n, true];
  offer = { ...offer!, seller: Keypair.random().publicKey() };
  calls = [];
  await open();
  assert.deepEqual([calls, free()], [[], []]);
  isDown = false;
  await has("buy");
  assert.deepEqual(calls, [], "not for somebody else's offer");
  offer = undefined;
  await open();
  await has("over", "buy");
  assert.deepEqual([calls, stock], [["transfer", "create"], 1000n * sdk.TOKEN]);
  // One from before that had little left.
  stock = 5n * sdk.TOKEN;
  calls = [];
  await open();
  await has("over", "buy");
  assert.deepEqual([calls, stock], [["transfer"], 1000n * sdk.TOKEN]);
});

test("whoever the faucet had nothing for is asked for again, by the page and by a press", async () => {
  [answers, record, held] = [true, undefined, undefined];
  offer = { seller: Keypair.random().publicKey(), sell_price: 1000, buy_price: 500 };
  for (const presses of [false, true]) {
    isEmpty = true;
    await open();
    await has("buy");
    assert.match(says(), /faucet is empty/);
    if (presses) {
      press("buy");
      await has("buy");
      assert.match(says(), /faucet is empty/);
    }
    isEmpty = false;
    if (presses) press("buy");
    await hears(presses ? /^Bought 2\.00 XLM/ : /^Another browser made this offer/);
    await has("buy");
    const before = asked;
    await new Promise((done) => wait(done, 400));
    assert.equal(asked, before, "not once it has what it needs");
  }
  assert.deepEqual(calls, ["trade"]);
});

test("a seller whom the faucet had nothing for is asked for again wherever the prices are, and presses don't put it off", async () => {
  const atFirst = asked;
  offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
  [record, held, lets, isEmpty] = [undefined, undefined, true, true];
  await open();
  await has("over", "buy");
  press("over");
  await has("over", "buy");
  assert.match(says(), /faucet is empty/);
  assert.deepEqual([calls, asked - atFirst], [[], 2], "nothing is lent that couldn't be changed");
  [record, held] = [{ delegation: 9n, operator: 3 }, 9n];
  await open();
  await has(...UP);
  const [before, start] = [asked, now.call(performance)];
  while (asked === before && now.call(performance) - start < 2000) {
    if (free().includes("commit")) press("commit");
    await new Promise((done) => wait(done, 80));
  }
  assert.equal(asked, before + 1);
  assert.deepEqual(calls, []);
  isEmpty = false;
  await until(0, async () => { await new Promise((done) => wait(done, 40)); return asked === before + 2; });
  await has(...UP);
  assert.equal(says(), "");
  await new Promise((done) => wait(done, 400));
  assert.equal(asked, before + 2, "not once it has what it needs");
  // Nor does it ask sooner while Stellar has asked for the prices, which the page looks at every five seconds.
  [isEmpty, lets] = [true, false];
  await open();
  const opened = asked;
  press("home");
  await hears(/in about 60 min/);
  await new Promise((done) => wait(done, 200));
  assert.equal(asked, opened);
  [isEmpty, lets, record, held] = [false, true, undefined, undefined];
  await has("over", "buy");
});

test("a new visitor sees the price while the faucet is still at work", async () => {
  offer = { seller: Keypair.random().publicKey(), sell_price: 1000, buy_price: 500 };
  let gives = () => {};
  first = new Promise<void>((done) => { gives = done; });
  const page = open();
  await until(0, async () => { await new Promise((done) => wait(done, 5)); return part("there").textContent === "$0.500"; });
  assert.deepEqual(free(), []);
  gives();
  first = undefined;
  await page;
  await has("buy");
});

test("a counter's owner is the same after a reload, and gets it home with a session or without", async () => {
  localStorage.removeItem(`test-keys ${HOME}`);
  [answers, record, held, lets, sequence] = [true, undefined, undefined, true, 100];
  await open("starter");
  await has("over");
  assert.match(says(), /Hand it over to the session/);
  press("over");
  await has("add", "commit", "home");
  // What the buttons do that are on now.
  assert.match(says(), /Commit writes the total to Stellar/);
  await open("starter");
  await has("add", "commit", "home");
  assert.match(says(), /Commit writes the total to Stellar/);
  assert.deepEqual([part("here").textContent, part("there").textContent], ["6", "5"]);
  [answers, lets] = [false, false];
  await open("starter");
  await has("home");
  assert.match(says(), /^Can't reach the session\. Bring your counter home/);
  press("home");
  await hears(/in about 60 min/);
  assert.deepEqual([calls, free()], [["ask"], ["home"]]);
  sequence += 720;
  press("home");
  await hears(/^$/);
  assert.deepEqual([calls, record, says(), free()], [["rollback"], undefined, "", []]);
  assert.equal(new Set(owners.slice(-3)).size, 1);
});

test("the offer's page finds the keys that it kept under their first name, and leaves them there", async () => {
  const [now, first] = [`test-keys ${HOME}`, `offer-test-keys ${HOME}`];
  localStorage.removeItem(now);
  const kept = JSON.stringify({ seller: seller.secret(), player: Array(32).fill(1) });
  localStorage.setItem(first, kept);
  [answers, record, held, lets] = [true, { delegation: 9n, operator: 3 }, 9n, true];
  offer = { seller: seller.publicKey(), sell_price: 1000, buy_price: 500 };
  parts.clear();
  await import(`./offer/src/main.ts?${opened++}`);
  await has(...UP);
  press("home");
  await has("over", "buy");
  assert.deepEqual([JSON.parse(localStorage.getItem(now)!), localStorage.getItem(first)], [{ owner: seller.secret(), player: Array(32).fill(1) }, kept]);
  localStorage.removeItem(first);
});

test("a second tab goes on with a counter that the first one has lent meanwhile", async () => {
  [answers, record, held, lets] = [true, undefined, undefined, true];
  await open("starter");
  await has("over");
  record = { delegation: held = 9n, operator: 3 };
  press("over");
  await has("add", "commit", "home");
  assert.deepEqual([calls, record], [[], { delegation: 9n, operator: 3 }]);
});
