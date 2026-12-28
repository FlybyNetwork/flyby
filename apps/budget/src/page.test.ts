import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { NotTaken, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { address, anything, session, Store } from "../../pretend.ts";
import { budget } from "./budget.ts";
import { Program } from "./program.ts";

const BUTTONS = ["out", "open", "add", "run", "end", "close"];
type Element = { id: string; textContent: string; value: string; hidden: boolean; ariaDisabled: string; click: () => Promise<void> };
let elements = new Map<string, Element>();
/** Remembers its text, and calls what was given for a click. */
function element(id = ""): Element {
  let clicked = async (_: object) => {};
  return anything({
    id, textContent: "", value: "", hidden: false, ariaDisabled: "false", childElementCount: 0, children: [], dataset: {}, style: anything(), checkVisibility: () => true,
    addEventListener: (kind: string, pressed: typeof clicked) => { if (kind === "click") clicked = pressed; },
    click: () => clicked({ preventDefault() {} }),
  });
}
const part = (id: string) => elements.get(id) ?? elements.set(id, element(id)).get(id)!;
const text = (id: string) => part(id).textContent;
const works = (id: string) => !part(id).hidden && part(id).ariaDisabled !== "true";
/** The tabs of this browser that spend. */
const held = new Set<string>();
Object.assign(globalThis, {
  document: anything({
    hidden: false, activeElement: null, getElementById: part, createElement: () => element(),
    querySelectorAll: (of: string) => (of.startsWith(".") ? [part(of)] : BUTTONS.map(part)),
  }),
  sessionStorage: new Store(), setInterval: () => 0, matchMedia: () => ({ matches: true }), requestAnimationFrame: () => 0,
});
Object.defineProperty(globalThis, "navigator", { value: { locks: {
  request: async (name: string, _: object, work: (lock: object | null) => unknown) => {
    if (held.has(name)) return work(null);
    held.add(name);
    try { return await work({}); } finally { held.delete(name); }
  },
} } });
const main = new URL("./main.ts", import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  const found = await next(url, context);
  return url.startsWith(${JSON.stringify(main)}) ? { ...found, source: String(found.source).replace("import.meta.env", "({})") } : found;
}`)}`);

/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.method(console, "warn", () => {});
const { flyby } = session();
const app = toBase58(address(1)), [shop, here] = [flyby.wallet(new Uint8Array(32)).account.address, address(9)];
type Watch = { read: () => Promise<unknown>; show: (all: unknown) => void; take: (events: object[]) => boolean };
let watch!: Watch;
Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
Object.assign(flyby, { watch: (given: Watch) => ((watch = given), { again: async () => given.show(await given.read()) }) });
const who = { address: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7", how: "wallet" };
modules.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app, home: "home" } }) } });
modules.module("../../trust.ts", { namedExports: { payable: async () => {} } });
modules.module("../../signin.ts", { namedExports: { NotSignedIn: class extends Error {}, startSignIn: () => ({ who, need: async () => who, moneyAgain: async () => {}, wanted() {}, onChange() {} }) } });
modules.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: Date.now, heard() {} }) } });
const { PayEvent } = budget.v0_1;
modules.method(PayEvent, "decode", ((e: { to?: Uint8Array }) => e.to && { topics: { to: e.to, budget: 7n }, fields: { order: 1n, amount: 1n } }) as never);
modules.method(flyby_engine.v0_1.PriceEvent, "decode", () => undefined);
modules.method(FlybyFeed.v0_1.quote, "view", async () => ({ value: { price: 100_000n * 10n ** 8n } }));

const at = (seconds: number) => BigInt(Date.now() + seconds * 1000) * 1_000_000n;
const running = () => ({ from: here, to: shop, per_minute: TOKEN, ends: at(200), full_at: at(0), left: 5n * TOKEN, spent: 0n, over: false, returned: 0n, over_in: 0n });
const waiting = () => ({ ...running(), left: 0n, ends: at(599) });
const over = () => ({ ...running(), over: true, returned: 4n * TOKEN, left: 0n, spent: TOKEN, over_in: 9n });
type Place = { id: bigint; session: bigint; key?: Uint8Array };
/** What the session has, and what this browser kept. */
let now: ReturnType<typeof running> | undefined;
let place: Place | undefined;
let does: Record<"open" | "fund" | "find" | "end", () => Promise<void>>;
const mine = { id: 0n, session: 7n, key: new Uint8Array(32) };
const { isWaiting } = await import("./owner.ts");
modules.module("./owner.ts", { namedExports: { START: 100, isWaiting, Owner: class {
  address = here;
  get place() { return place; }
  shopKey = new Uint8Array(32);
  program = new Program(flyby, address(1), address(3));
  balance = async () => 100n * TOKEN;
  approved = async () => true;
  prepare = async () => {};
  look = async () => now;
  open = async () => (await does.open(), 7n);
  fund = () => does.fund();
  find = () => does.find();
  end = () => does.end();
  returned = async () => {};
} } });
let spending = 0;
/** What the contract says once the budget is done. */
let refuses = "";
modules.method(Program.prototype, "spend", async (_id: bigint, _amount: bigint, { isOn }: { isOn: () => boolean }) => {
  spending++;
  while (isOn() && !refuses) await wait(2);
  spending--;
  if (refuses) throw new Error(refuses);
});

let visits = 0;
const again = async () => watch.show(await watch.read());
/** Opens the page with this budget on the session, kept in this browser or not. */
async function visit(budget: typeof now, kept?: Place, more: Partial<typeof does> = {}) {
  [now, place, refuses, elements] = [budget, kept, "", new Map()];
  const nothing = async () => {};
  does = { open: nothing, fund: nothing, find: nothing, end: nothing, ...more };
  Object.assign(part("amount"), { value: "5" });
  Object.assign(part("limit"), { value: "1" });
  Object.assign(part("time"), { value: "300" });
  part(".live").hidden = true;
  part("open").ariaDisabled = "true";
  await import(`./main.ts?visit=${++visits}`);
  // Until it has looked for a budget.
  while (!more.find && part(".live").hidden && !works("open")) await wait(5);
}

test("a budget that is signed but has no money yet is shown, with when it closes and a way to add some", async () => {
  await visit(undefined);
  assert.deepEqual([part(".live").hidden, part(".plan").hidden, works("open")], [true, false, true]);
  does.open = async () => { [now, place] = [waiting(), mine]; };
  does.fund = async () => { throw new NotTaken("Nothing was sent: the session did not answer"); };
  await part("open").click();
  assert.deepEqual([part(".live").hidden, part(".plan").hidden, part("open").hidden], [false, true, true]);
  assert.equal(text("until"), "Closes in");
  assert.match(text("ends"), /^9:5\d$/);
  assert.equal(text("state"), "Signed. Its time starts once you add the money. If none comes, it closes.");
  assert.match(text("notice"), /nothing was sent/);
  assert.ok(works("add"));
});

test("a budget without money that another browser opened can only be ended here", async () => {
  await visit({ ...waiting(), from: address(5) }, { id: 0n, session: 7n });
  assert.match(text("state"), /^You opened this budget in another browser, and only that one can add its first money\./);
  assert.deepEqual([part("add").hidden, part("there").hidden, works("end"), text("pace")], [true, true, true, ""]);
});

test("while Stellar doesn't say if a budget runs, none can be opened, and it is asked again", async () => {
  let asked = 0;
  await visit(undefined, undefined, { find: async () => {
    if (!asked++) throw new Error("Stellar is busy");
    [now, place] = [running(), { id: 1n, session: 8n }];
  } });
  while (!text("state")) await wait(5);
  assert.deepEqual([asked, works("open")], [1, false]);
  assert.equal(text("state"), "This page can't tell yet if a budget of yours is open. It keeps asking.");
  while (text("state")) await wait(5);
  assert.deepEqual([asked, part("open").hidden, works("end"), text("state")], [2, true, true, ""]);
});

test("what was said of a budget goes when it is over, whichever notice it was", async () => {
  await visit(undefined);
  part("agent").value = toBase58(address(6));
  does.open = async () => { [now, place] = [running(), { id: 0n, session: 7n }]; };
  await part("open").click();
  assert.equal(text("notice"), "Your program can spend it now.");
  now = over();
  await again();
  assert.equal(text("notice"), "");
  await again();
  assert.equal(text("state"), "Your last budget is over. It spent 1 XLM. The other 4 XLM has arrived in your Stellar account.");
});

test("an outside program that pays nothing has spent it all, is at the limit, or is waited for", async () => {
  const outside = { id: 0n, session: 7n };
  await visit(running(), outside);
  assert.equal(text("pace"), "Waiting for your program to pay.");
  now = { ...running(), full_at: at(60) };
  await again();
  assert.equal(text("pace"), "Your program is at the limit, which refills over a minute.");
  now = { ...running(), left: 0n, spent: 5n * TOKEN };
  await again();
  assert.equal(text("pace"), "Your program has spent the budget.");
});

test("one tab spends at a time, and one that was stopped can start again", async () => {
  await visit(running(), mine);
  held.add(`budget-${app}-7`);
  await part("run").click();
  await wait(10);
  assert.equal(spending, 0);
  assert.equal(text("pace"), "The program runs in another tab of yours.");
  held.clear();
  await part("run").click();
  await part("run").click();
  await part("run").click();
  await wait(10);
  assert.equal(spending, 1);
  assert.equal(text("run"), "Stop the program");
});

test("it counts the payments it hears of, and not those from while it slept", async () => {
  // All of a while are read at once after it.
  mock.method(flyby.client, "getEvents", async () => ({ events: Array(300).fill({ to: shop, event: { to: shop } }), nextCursor: null, latestIndexedBlockHeight: 1n }));
  await again();
  assert.equal(text("pace"), "It runs while this page is open.");
  assert.ok(watch.take([{ to: shop }, { to: address(5) }, { to: shop }]));
  await again();
  assert.match(text("pace"), /^2 payments in the last 5 seconds/);
});

test("the program goes on until the owner has signed the end, and stops then", async () => {
  does.end = async () => { throw new Error("User declined"); };
  await part("end").click();
  await wait(10);
  assert.equal(spending, 1);
  does.end = async () => { now = over(); };
  await part("end").click();
  await wait(10);
  assert.equal(spending, 0);
  assert.match(text("state"), /^Your last budget is over\./);
});

test("money that is added takes away that the budget is spent", async () => {
  await visit(running(), mine);
  await part("run").click();
  refuses = "NotEnough";
  await wait(20);
  assert.match(text("pace"), /The budget is spent/);
  await part("add").click();
  assert.deepEqual([text("pace"), text("notice")], ["", "The money is in. Start the program to go on."]);
});
