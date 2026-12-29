import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";

const mocked = (t: { mock: { module: Function } }, path: string, namedExports: object) => t.mock.module(path, { namedExports });

test("the page passes each block that it reads on to the session it calls, with when it asked", async (t) => {
  const element = () => ({ textContent: "", hidden: false, addEventListener() {}, setAttribute() {}, replaceChildren() {}, prepend() {}, append() {} });
  const elements = new Map<string, object>();
  Object.assign(globalThis, { document: { hidden: false, getElementById: (id: string) => elements.get(id) ?? (elements.set(id, element()), elements.get(id)), addEventListener() {} }, setInterval: () => 0 });
  const listeners: ((s?: object, crowded?: boolean) => void)[] = [];
  const saw: { background?: boolean; block: bigint; at?: number }[] = [];
  const contracts = { hub: "HUB", operator: 1, home: "HOME", app: "APP" };
  mocked(t, "@flyby/sdk", { ...sdk, openFlyby: async (_: string, { background }: { background?: boolean }) => ({ status: {}, saw: (block: bigint, at?: number) => saw.push({ background, block, at }) }) });
  mocked(t, new URL("./shell.ts", import.meta.url).href, {});
  mocked(t, new URL("./hero.ts", import.meta.url).href, { hero: {} });
  mocked(t, new URL("../../apps/moved.ts", import.meta.url).href, { whenMoved() {} });
  mocked(t, new URL("./ledger.ts", import.meta.url).href, { readHub() {} });
  mocked(t, new URL("./kept.ts", import.meta.url).href, { forget() {}, keep() {}, kept() {}, keptOf() {}, leftBehind() {}, whereIs() {} });
  mocked(t, new URL("./entries.ts", import.meta.url).href, { learnNames: async () => contracts, ownContracts: async () => contracts, nameOf() {}, txLink() {} });
  mocked(t, new URL("./pulse.ts", import.meta.url).href, {
    GATEWAY: "", isLow() {}, isResting() {}, onBlock() {}, onLedger() {}, outOfReach() {}, paceText() {}, way: { text: () => "" },
    onSession: (take: (typeof listeners)[number]) => listeners.push(take),
  });
  await import("./fly.ts");
  await sleep(20);
  for (const take of listeners) {
    take({ status: {}, block: 1234, asked: 5000, perSecond: 90 });
    take(undefined, true);
  }
  assert.deepEqual(saw, [{ background: undefined, block: 1234n, at: 5000 }]);
});

class Part {
  id = "";
  hidden = false;
  inert = false;
  text = "";
  href = "";
  onclick = () => {};
  children: Part[] = [];
  append(...parts: (Part | string)[]) {
    for (const part of parts) typeof part === "string" ? (this.text += part) : this.children.push(part);
  }
  prepend(part: Part) { this.children.unshift(part); }
  replaceChildren(...parts: Part[]) { this.children = parts; }
  get textContent(): string { return this.text + this.children.map((part) => part.textContent).join("|"); }
  set textContent(text: string) { [this.text, this.children] = [text, []]; }
  addEventListener() {}
  setAttribute() {}
  focus() { Object.assign(document, { activeElement: this }); }
  contains(part: unknown): boolean { return this === part || this.children.some((child) => child.contains(part)); }
}

/** What the practice counter has on the session, for each key. */
const practised = new Map<string, bigint>();

let opened = 0;
/** Opens the page in a browser that keeps `store`. The first counter it locks has this `number` on the session, and each holds 5 when it's back. */
async function open(t: Parameters<typeof mocked>[0], store: Map<string, string> | undefined, { number = 7n, isUp = false, ledger = 0 } = {}) {
  const ids = [...readFileSync(new URL("../fly/index.html", import.meta.url), "utf8").matchAll(/ id="([^"]+)"/g)].map(([, id]) => id!);
  const page = new Map(ids.map((id) => [id, Object.assign(new Part(), { id, hidden: ["practice", "practised-line", "aboard"].includes(id) })]));
  const find = (part: Part, id: string): Part | undefined => (part.id === id ? part : part.children.map((child) => find(child, id)).find(Boolean));
  const document = { hidden: false, createElement: () => new Part(), getElementById: (id: string) => page.get(id) ?? [...page.values()].map((part) => find(part, id)).find(Boolean) ?? null, addEventListener() {} };
  const storage = { getItem: (k: string) => store?.get(k) ?? null, setItem: (k: string, v: string) => { if (!store) throw new Error("full"); store.set(k, v); }, removeItem: (k: string) => void store?.delete(k) };
  Object.assign(globalThis, { document, setInterval: () => 0 });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  const contracts = { hub: "HUB", operator: 1, home: "HOME", app: "APP" };
  let take!: (entries: object[], ledger?: number) => void;
  let prepares: Promise<void> | undefined;
  let handOver: Promise<void> | undefined;
  class Practice {
    count = 0n;
    name: string;
    constructor(player: { name: string }) { this.name = player.name; }
    async add() { practised.set(this.name, (practised.get(this.name) ?? 0n) + 1n); }
    async read() { this.count = practised.get(this.name) ?? 0n; }
  }
  class Trip {
    flyby = flyby;
    fund = async () => {};
    get player() { return { name: this.owner.publicKey() }; }
    delegation?: bigint;
    owner: Keypair;
    key: Uint8Array;
    constructor(_: unknown, __: unknown, owner = Keypair.random(), key = new Uint8Array(32)) {
      [this.owner, this.key] = [owner, key];
    }
    prepare = async () => prepares;
    async there() { return this.delegation === undefined ? 0n : 5n; }
    // The page's watch, which would never end, asks with a client.
    async here(client?: object) { return client ? new Promise<bigint>(() => {}) : 0n; }
    async resume() { if (isUp) this.delegation = number; return isUp; }
    async handOver() { await handOver; this.delegation = number++; }
    async bringHome() { return 5n; }
    async isAway() { return true; }
  }
  const flyby = { client: {}, status: { network: { passphrase: "Test" }, tokens: [{ engine: "11111111111111111111111111111111" }] }, saw() {}, hasRoom: async () => {} };
  const beside = (path: string) => new URL(path, import.meta.url).href;
  const mocks = [
    ["@flyby/sdk", { ...sdk, openFlyby: async () => flyby }],
    [beside("./shell.ts"), {}],
    [beside("./hero.ts"), { hero: new Proxy({}, { get: () => () => {} }) }],
    [beside("../../apps/moved.ts"), { whenMoved() {} }],
    [beside("./practice.ts"), { Practice }],
    [beside("../../apps/starter/src/trip.ts"), { TIMER: {}, Trip }],
    [beside("./ledger.ts"), { readHub: (_: unknown, on: typeof take) => (take = on)([], ledger) }],
    [beside("./entries.ts"), { learnNames: async () => contracts, ownContracts: async () => contracts, nameOf: (e: { called: string }) => e.called, txLink: (tx: string) => Object.assign(new Part(), { text: tx.slice(0, 2), href: tx }) }],
    [beside("./pulse.ts"), { GATEWAY: "", isLow() {}, isResting() {}, onBlock() {}, onLedger() {}, onSession() {}, outOfReach() {}, paceText() {}, way: { text: () => "" } }],
  ].map(([path, exports]) => mocked(t, path as string, exports as object));
  await import(`./fly.ts?${++opened}`);
  for (const mock of mocks) mock.restore();
  await sleep(20);
  const at = (id: string) => page.get(id)!;
  const press = async (id: string) => { at(id).onclick(); await sleep(20); };
  return { at, press, take, hold: (until: Promise<void>) => (prepares = until), holdLock: (until: Promise<void>) => (handOver = until) };
}

const tx = (letter: string) => letter.repeat(64);
const event = (id: string, called: string, ledger: number, fields: object, name = "committed") => ({ id, called, name, tx: tx(id), ledger, at: new Date(2026, 11, 29, 2, ledger), fields });
const LOCKED = event("a", "Locked", 10, { arrival: 7n }, "delegated");
const RELEASED = event("c", "Released", 14, { delegation: 7n, released: true });

test("the ledgers that closed meanwhile are counted from the lock to the release, and only if the page was told of both", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  assert.doesNotMatch(page.at("log").textContent, /ledgers closed/);
  page.take([RELEASED]);
  assert.match(page.at("log").textContent, /while it was away\|4\|Released, in ledger 14/);
  // Of the next one it's told only of the release.
  await page.press("go");
  await page.press("home");
  page.take([event("d", "Released", 99, { delegation: 8n, released: true })]);
  assert.match(page.at("log").textContent, /^Released, in ledger 99\|dd\|Back on Stellar with 5/);
});

test("a release told only after the next counter was asked for is not in that one's list", async (t) => {
  const page = await open(t, new Map());
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  const { promise, resolve } = Promise.withResolvers<void>();
  page.hold(promise);
  await page.press("go");
  page.take([RELEASED]);
  assert.equal(page.at("log").textContent, "");
  resolve();
  await sleep(20);
  assert.match(page.at("log").textContent, /^Your counter reached Flyby\|[^|]*$/);
});

test("a counter that came home while the page was closed has no number of ledgers", async (t) => {
  const store = new Map<string, string>();
  await (await open(t, store)).press("go");
  t.mock.method(globalThis, "setTimeout", (work: () => void) => setImmediate(work));
  const again = await open(t, store, { ledger: 15 });
  for (let i = 0; i < 50; i++) await new Promise(setImmediate);
  again.take([RELEASED]);
  assert.match(again.at("log").textContent, /^Back on Stellar with \d\|$/);
});

test("while the counter is being locked a practice one counts, and neither has anything of the other", async (t) => {
  const page = await open(t, new Map());
  const { promise, resolve } = Promise.withResolvers<void>();
  page.holdLock(promise);
  await page.press("go");
  assert.deepEqual(["practice", "practised-line", "aboard"].map((id) => page.at(id).hidden), [false, false, true]);
  for (let i = 0; i < 3; i++) await page.press("try");
  assert.equal(page.at("practised").textContent, "3");
  assert.deepEqual([page.at("there"), page.at("here")].map((at) => at.textContent), ["0", "–"]);
  resolve();
  await sleep(20);
  assert.deepEqual(["practice", "practised-line", "aboard"].map((id) => page.at(id).hidden), [true, true, false]);
  assert.deepEqual([page.at("there"), page.at("here")].map((at) => at.textContent), ["0", "0"]);
  assert.match(page.at("log").textContent, /^Your counter reached Flyby\|[^|]*\|Practice, not on Stellar\|3 in all/);
});

test("a counter that couldn't be locked ends the practice, and one can go on at once with the next try", async (t) => {
  const page = await open(t, new Map());
  page.holdLock(Promise.reject(new Error("no")));
  await page.press("go");
  assert.equal(page.at("practice").hidden, true);
  // It first looks for some seconds whether Stellar took the lock after all.
  await page.press("go");
  await page.press("try");
  assert.equal(page.at("practised").textContent, "1");
  assert.equal(page.at("here").textContent, "–");
});

test("a reload while the counter is being locked goes on with the practice, and one after it does not", async (t) => {
  // It looks for the lock for some seconds, which the test doesn't wait for.
  const later = setTimeout;
  t.mock.method(globalThis, "setTimeout", (...given: Parameters<typeof later>) => later(...given).unref());
  const store = new Map<string, string>();
  const before = await open(t, store);
  before.holdLock(new Promise(() => {}));
  await before.press("go");
  await before.press("try");
  const after = await open(t, store);
  assert.equal(after.at("practice").hidden, false);
  await after.press("try");
  assert.equal(after.at("practised").textContent, "2");
  // The reload after that finds it on the session.
  const { at } = await open(t, store, { isUp: true });
  assert.deepEqual([at("practice").hidden, at("aboard").hidden], [true, false]);
});

test("the keyboard keeps its place when the practice ends: on the real counter, or on what went wrong", async (t) => {
  for (const isLocked of [true, false]) {
    const page = await open(t, new Map());
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    page.holdLock(promise);
    await page.press("go");
    page.at("practice").append(page.at("try"));
    page.at("try").focus();
    if (isLocked) resolve();
    else reject(new Error("no"));
    await sleep(20);
    assert.equal(document.activeElement, page.at(isLocked ? "add" : "notice"));
  }
});
