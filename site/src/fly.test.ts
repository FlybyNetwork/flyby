import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { WalletError } from "../../apps/wallet.ts";
import { keep } from "./kept.ts";

const { setTimeout: later } = globalThis;
const waits = new Set<ReturnType<typeof later>>();
Object.assign(globalThis, { setTimeout: (...given: Parameters<typeof later>) => {
  const wait = later(...given);
  waits.add(wait);
  return wait;
} });
// A page ends with its test. It would go on in the next one's, as they share the document and the storage.
afterEach(() => {
  waits.forEach(clearTimeout);
  waits.clear();
});

const mocked = (t: { mock: { module: Function } }, path: string, namedExports: object) => t.mock.module(path, { namedExports });

test("the page passes each block that it reads on to the session it calls, with when it asked", async (t) => {
  const element = () => ({ textContent: "", hidden: false, addEventListener() {}, setAttribute() {}, replaceChildren() {}, prepend() {}, append() {} });
  const elements = new Map<string, object>();
  Object.assign(globalThis, { document: { hidden: false, getElementById: (id: string) => elements.get(id) ?? (elements.set(id, element()), elements.get(id)), addEventListener() {} }, setInterval: () => 0 });
  const listeners: ((s?: object, crowded?: boolean) => void)[] = [];
  const saw: { background?: boolean; block: bigint; at?: number }[] = [];
  const contracts = { hub: "HUB", operator: 1, home: "HOME", app: "APP" };
  mocked(t, "@flyby/sdk", { ...sdk, openFlyby: async (_: string, { background }: { background?: boolean }) => ({ status: { network: {} }, saw: (block: bigint, at?: number) => saw.push({ background, block, at }) }) });
  mocked(t, new URL("./shell.ts", import.meta.url).href, {});
  mocked(t, new URL("./hero.ts", import.meta.url).href, { hero: {} });
  const watched: string[][] = [];
  mocked(t, new URL("../../apps/moved.ts", import.meta.url).href, { whenMoved: (...what: string[]) => watched.push(what), startOver: (...what: string[]) => watched.push(what) });
  mocked(t, new URL("./ledger.ts", import.meta.url).href, { BACK: 720, readHub() {} });
  mocked(t, new URL("./kept.ts", import.meta.url).href, { forget() {}, keep() {}, keepLast() {}, kept() {}, keptOf() {}, lastTrip() {}, leftBehind() {}, whereIs() {} });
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
  assert.deepEqual(watched, [["/counter.json", "APP"]], "it starts over once there is another than the one it loaded");
});

class Part {
  id = "";
  hidden = false;
  inert = false;
  keydown = (_: object) => {};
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
  addEventListener(type: string, take: (e: object) => void) { if (type === "keydown") this.keydown = take; }
  setAttribute() {}
  disabled = false;
  focus() { if (!this.disabled) Object.assign(document, { activeElement: this }); }
  contains(part: unknown): boolean { return this === part || this.children.some((child) => child.contains(part)); }
}

const WALLET = { publicKey: () => "WALLET" };

/** What the practice counter has on the session, for each key. */
const practised = new Map<string, bigint>();

let opened = 0;
/** Opens the page in a browser that keeps `store`. The first counter it locks has this `number` on the session, and each holds 5 when it's back. */
async function open(t: Parameters<typeof mocked>[0], store: Map<string, string> | undefined, { number = 7n, isUp = false, ledger = 0 } = {}) {
  const ids = [...readFileSync(new URL("../fly/index.html", import.meta.url), "utf8").matchAll(/ id="([^"]+)"/g)].map(([, id]) => id!);
  const page = new Map(ids.map((id) => [id, Object.assign(new Part(), { id, hidden: ["practice", "practised-line", "aboard", "arrival", "use"].includes(id) })]));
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
  const trips: Trip[] = [];
  class Trip {
    flyby = flyby;
    fund = async () => {};
    get player() { return { name: this.owner.publicKey() }; }
    delegation?: bigint;
    owner: Keypair;
    key: Uint8Array;
    constructor(_: unknown, __: unknown, owner = Keypair.random(), key = new Uint8Array(32)) {
      [this.owner, this.key] = [owner, key];
      trips.push(this);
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
  const flyby = { client: {}, status: { network: { passphrase: "Test" }, tokens: [{ engine: "11111111111111111111111111111111" }] }, saw() {}, hasRoom: async () => {}, turn: async () => {} };
  const beside = (path: string) => new URL(path, import.meta.url).href;
  const mocks = [
    ["@flyby/sdk", { ...sdk, openFlyby: async () => flyby }],
    [beside("./shell.ts"), {}],
    [beside("./hero.ts"), { hero: new Proxy({}, { get: () => () => {} }) }],
    [beside("../../apps/moved.ts"), { startOver() {} }],
    [beside("../../apps/wallet.ts"), { WalletError, connect: async () => WALLET }],
    [beside("./practice.ts"), { Practice }],
    [beside("../../apps/starter/src/trip.ts"), { TIMER: {}, Trip }],
    [beside("./ledger.ts"), { BACK: 720, readHub: (_: unknown, on: typeof take) => (take = on)([], ledger) }],
    [beside("./entries.ts"), { learnNames: async () => contracts, ownContracts: async () => contracts, nameOf: (e: { called: string }) => e.called, txLink: (tx: string) => Object.assign(new Part(), { text: tx.slice(0, 2), href: tx }) }],
    [beside("./pulse.ts"), { GATEWAY: "", isLow() {}, isResting() {}, onBlock() {}, onLedger() {}, onSession() {}, outOfReach() {}, paceText() {}, way: { text: () => "" } }],
  ].map(([path, exports]) => mocked(t, path as string, exports as object));
  await import(`./fly.ts?${++opened}`);
  for (const mock of mocks) mock.restore();
  await sleep(20);
  const at = (id: string) => page.get(id)!;
  const press = async (id: string) => { at(id).onclick(); await sleep(20); };
  return { at, press, take, trips, hold: (until: Promise<void>) => (prepares = until), holdLock: (until: Promise<void>) => (handOver = until), last: () => (at("last").hidden ? undefined : at("steps").children.map((line) => [line.textContent, line.children[1]!.children[0]?.href])) };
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
  assert.match(again.at("log").textContent, /^Released, in ledger 14\|cc\|Back on Stellar with \d\|$/);
});

/** What can be pressed on it, of the controls that take each other's place. */
const controls = (page: Awaited<ReturnType<typeof open>>) => ["practice", "use", "aboard"].filter((id) => !page.at(id).hidden);

test("the practice goes on when the counter is there, until they press to use that, and neither has anything of the other", async (t) => {
  const page = await open(t, new Map());
  const { promise, resolve } = Promise.withResolvers<void>();
  page.holdLock(promise);
  page.at("go").focus();
  await page.press("go");
  assert.deepEqual([controls(page), page.at("arrived").textContent], [["practice"], "Your counter is on its way."]);
  assert.equal(document.activeElement, page.at("try"));
  for (let i = 0; i < 3; i++) await page.press("try");
  assert.equal(page.at("practised").textContent, "3");
  assert.deepEqual([page.at("there"), page.at("here")].map((at) => at.textContent), ["0", "–"]);
  resolve();
  await sleep(20);
  assert.deepEqual([controls(page), page.at("arrived").textContent, page.at("use").textContent], [["practice", "use"], "Your counter is on Flyby.", "Go to your counter"]);
  assert.equal(document.activeElement, page.at("try"));
  await page.press("try");
  assert.equal(page.at("practised").textContent, "4");
  // A key that is held down on it presses nothing of what comes.
  const key = (id: string, repeat: boolean) => {
    let isStopped = false;
    page.at("controls").keydown({ key: "Enter", repeat, target: page.at(id), preventDefault: () => (isStopped = true) });
    return isStopped;
  };
  assert.equal(key("use", false), false);
  await page.press("use");
  assert.deepEqual([controls(page), page.at("practised-line").hidden, document.activeElement], [["aboard"], true, page.at("add")]);
  assert.deepEqual([key("add", true), key("add", false), key("add", true)], [true, false, false]);
  assert.deepEqual([page.at("there"), page.at("here")].map((at) => at.textContent), ["0", "0"]);
  assert.match(page.at("log").textContent, /^Your counter reached Flyby\|[^|]*\|Practice, not on Stellar\|4 in all/);
  // After the landing the keyboard goes on with the next one.
  await page.press("home");
  assert.deepEqual([controls(page), document.activeElement === page.at("go")], [[], true]);
});

test("the practice goes on when the counter couldn't be locked, until they stop it, and the next try goes on with its number", async (t) => {
  const page = await open(t, new Map());
  const { promise, reject } = Promise.withResolvers<void>();
  page.holdLock(promise);
  await page.press("go");
  reject(new Error("no"));
  await sleep(20);
  assert.deepEqual([controls(page), page.at("arrived").textContent, page.at("own").hidden], [["practice", "use"], "It isn't here yet.", true]);
  await page.press("try");
  await page.press("use");
  assert.deepEqual([controls(page), document.activeElement], [[], page.at("go")]);
  // It first looks for some seconds whether Stellar took the lock after all.
  await page.press("go");
  await page.press("try");
  assert.deepEqual([controls(page), page.at("practised").textContent, page.at("here").textContent], [["practice"], "2", "–"]);
});

test("a wallet that says no doesn't bring its button to the place of the practice", async (t) => {
  const page = await open(t, new Map());
  page.holdLock(Promise.reject(new WalletError("no")));
  await page.press("go");
  assert.deepEqual([controls(page), page.at("own").hidden], [["practice", "use"], true]);
  await page.press("use");
  assert.equal(page.at("own").hidden, false);
});

test("a counter whose account the faucet refused can be started with a wallet, and one that may be locked cannot", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  const { promise, reject } = Promise.withResolvers<void>();
  page.hold(promise);
  await page.press("go");
  assert.equal(page.at("own").hidden, true, "it's still being tried");
  reject(new Error("Friendbot refused: 429"));
  await sleep(20);
  assert.deepEqual([controls(page), page.at("own").hidden, page.at("own").disabled, store.size], [["practice", "use"], false, false, 0]);
  // It's below the practice, so that this doesn't move.
  const html = readFileSync(new URL("../fly/index.html", import.meta.url), "utf8");
  assert(html.indexOf('id="own"') > html.indexOf('id="try"'));

  const lock = Promise.withResolvers<void>();
  page.holdLock(lock.promise);
  page.hold(Promise.resolve());
  await page.press("own");
  assert.deepEqual([page.trips.length, page.trips.at(-1)!.owner], [2, WALLET]);
  assert.equal(page.at("own").hidden, true);
  lock.reject(new Error("no answer"));
  await sleep(20);
  assert.equal(page.at("own").hidden, true, "it may be locked");
});

test("a reload while the counter is being locked goes on with the practice, and one after it does not", async (t) => {
  const store = new Map<string, string>();
  const before = await open(t, store);
  before.holdLock(new Promise(() => {}));
  await before.press("go");
  await before.press("try");
  const after = await open(t, store);
  assert.equal(after.at("practice").hidden, false);
  await after.press("try");
  assert.equal(after.at("practised").textContent, "2");
  // The reload after that finds it on the session, and the one after that knows from the start that it is there.
  const found = await open(t, store, { isUp: true });
  assert.deepEqual(controls(found), ["practice", "use"]);
  const { at } = await open(t, store, { isUp: true });
  assert.deepEqual([at("practice").hidden, at("arrival").hidden, at("aboard").hidden], [true, true, false]);
});

const STEPS = [["Stellar ledgers closed while it was away|4", undefined], ["Released, in ledger 14|cc", tx("c")], ["Back on Stellar with 5|0 ms", undefined], ["Your counter reached Flyby|0 ms", undefined], ["Locked, in ledger 10|aa", tx("a")]];
const timeless = (lines?: (string | undefined)[][]) => lines?.map(([text, href]) => [text!.replace(/\d+ ms$/, "0 ms"), href]);

test("the last trip that finished stays on the page after a reload, as the list of steps had it", async (t) => {
  const store = new Map<string, string>();
  const first = await open(t, store);
  assert.equal(first.last(), undefined);
  first.take([LOCKED]);
  await first.press("go");
  await first.press("home");
  first.take([RELEASED]);
  assert.equal(first.last(), undefined, "the list of steps has it");

  const again = await open(t, store, { number: 8n });
  assert.deepEqual(timeless(again.last()), STEPS);
  assert.match(again.at("ended").textContent, /^Ended with 5, .*14/);
  again.take([LOCKED, RELEASED]);
  assert.deepEqual(timeless(again.last()), STEPS);
  await again.press("go");
  assert.equal(again.last(), undefined, "the next one is under way");
  assert.deepEqual(timeless((await open(t, store, { isUp: true })).last()), undefined, "also after a reload");
});

test("a trip whose release came before its count is kept too", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  page.at("home").onclick();
  page.take([RELEASED]);
  await sleep(20);
  assert.equal((await open(t, store)).last()?.length, STEPS.length);
});

/** The page's own lines of a trip, without those that Stellar tells. */
const LANDED = STEPS.slice(2, 4);

test("a trip stays from its landing on, and gets its release from the next page if this one closed before it was told", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  const again = await open(t, store, { number: 8n });
  assert.deepEqual(timeless(again.last()), STEPS.slice(2));
  // It hears of others, of what it has already, and then of the release.
  again.take([event("d", "Released", 13, { delegation: 8n, released: true }), LOCKED]);
  assert.deepEqual(timeless(again.last()), STEPS.slice(2));
  again.take([RELEASED]);
  assert.deepEqual(timeless(again.last()), STEPS);
  assert.match(again.at("ended").textContent, /^Ended with 5, .*14/);
  assert.deepEqual(timeless((await open(t, store)).last()), STEPS);
});

test("once another trip is over the one before it isn't the last, and each gets only its own release", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  await page.press("go");
  page.take([RELEASED]);
  const kept = JSON.parse(store.get("counter-last")!);
  assert.deepEqual([kept.lines.length, kept.waits], [STEPS.length, undefined], "told while the next one was away");
  await page.press("home");
  page.take([RELEASED]);
  const later = await open(t, store);
  assert.deepEqual(timeless(later.last()), LANDED);
  later.take([event("b", "Locked", 20, { arrival: 8n }, "delegated"), event("d", "Released", 26, { delegation: 8n, released: true })]);
  assert.deepEqual(timeless(later.last())?.slice(0, 2), [["Stellar ledgers closed while it was away|6", undefined], ["Released, in ledger 26|dd", tx("d")]]);
});

test("a counter found home after a reload is the last trip too, with what Stellar tells of it", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  page.take([RELEASED]);
  const mine = { owner: Keypair.random(), key: new Uint8Array(32) };
  keep({ hub: "HUB", operator: 1, home: "HOME", app: "APP" }, { ...mine, delegation: 9n }, true);
  const found = await open(t, store);
  found.take([event("b", "Locked", 20, { arrival: 9n }, "delegated")]);
  // It looks three times, two seconds apart, before it's sure.
  for (let i = 0; !/Back on Stellar/.test(found.at("log").textContent) && i < 100; i++) await sleep(100);
  assert.match(found.at("log").textContent, /^Back on Stellar with 0\|\|Locked, in ledger 20/);
  assert.equal(found.last(), undefined, "the list of steps has it");
  const lines = [["Back on Stellar with 0|", undefined], ["Locked, in ledger 20|bb", tx("b")]];
  assert.deepEqual((await open(t, store)).last(), lines);
  found.take([event("d", "Released", 26, { delegation: 9n, released: true })]);
  assert.deepEqual((await open(t, store)).last(), [["Stellar ledgers closed while it was away|6", undefined], ["Released, in ledger 26|dd", tx("d")], ...lines]);

  // One that an older page kept has no number to look for.
  keep({ hub: "HUB", operator: 1, home: "HOME", app: "APP" }, mine, true);
  const old = await open(t, store);
  for (let i = 0; !/Back on Stellar/.test(old.at("log").textContent) && i < 100; i++) await sleep(100);
  assert.equal(old.last(), undefined);
  assert.deepEqual((await open(t, store)).last(), lines.slice(0, 1));
});

test("a tab that sees an older trip home late doesn't put it in the place of a newer one", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  const newer = { session: "HUB", count: "9", at: Date.UTC(2099, 0), keptAt: Date.UTC(2099, 0), lines: [] };
  const mine = () => JSON.parse(store.get("counter-last")!);
  await page.press("home");
  page.take([RELEASED]);
  newer.session = mine().session;
  store.set("counter-last", JSON.stringify(newer));
  const late = await open(t, store, { number: 7n });
  late.take([LOCKED]);
  await late.press("go");
  await late.press("home");
  assert.deepEqual(mine(), newer, "nor with a release that it wasn't told of");
  late.take([RELEASED]);
  assert.deepEqual(mine(), newer);
});

test("of two trips at the same time the one that ended last is kept, and one that nobody saw end has no time", async (t) => {
  const store = new Map<string, string>();
  const mine = () => JSON.parse(store.get("counter-last")!);
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  const session = mine().session;
  store.clear();
  // Another tab's began and ended while this one was away.
  const slow = await open(t, store, { number: 7n });
  slow.take([LOCKED]);
  await slow.press("go");
  await sleep(5);
  const other = { session, count: "9", at: +RELEASED.at - 1000, keptAt: Date.now(), lines: [] };
  store.set("counter-last", JSON.stringify(other));
  await sleep(5);
  await slow.press("home");
  assert.equal(mine().count, "5", "before its release is told");
  // Both landed within a moment, and this device saw the other one later.
  store.set("counter-last", JSON.stringify({ ...other, keptAt: Date.now() + 1000 }));
  slow.take([RELEASED]);
  assert.deepEqual([mine().count, mine().at], ["5", +RELEASED.at], "by Stellar's clock");

  store.clear();
  keep({ hub: "HUB", operator: 1, home: "HOME", app: "APP" }, { owner: Keypair.random(), key: new Uint8Array(32), delegation: 9n }, true);
  const found = await open(t, store);
  for (let i = 0; !/Back on Stellar/.test(found.at("log").textContent) && i < 100; i++) await sleep(100);
  const again = await open(t, store);
  assert.equal(again.at("ended").textContent, "Ended with 0");
  again.take([event("d", "Released", 26, { delegation: 9n, released: true })]);
  assert.match(again.at("ended").textContent, /^Ended with 0, /);
});

test("a trip is kept after one that was released a moment before, also on a device whose clock is behind", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  page.take([{ ...RELEASED, at: new Date(Date.now() + 600_000) }]);
  await page.press("go");
  await page.press("home");
  assert.equal(JSON.parse(store.get("counter-last")!).waits?.delegation, "8");
});

test("a counter found home gets its transactions, whatever others did after it", async (t) => {
  const store = new Map<string, string>();
  await open(t, store);
  keep({ hub: "HUB", operator: 1, home: "HOME", app: "APP" }, { owner: Keypair.random(), key: new Uint8Array(32), delegation: 9n }, true);
  const others = (from: number) => Array.from({ length: 30 }, (_, i) => event(`f${from + i}`, "Saved", from + i, { delegation: 100n + BigInt(i) }));
  const page = await open(t, store);
  page.take([event("b", "Locked", 20, { arrival: 9n }, "delegated"), event("d", "Released", 26, { delegation: 9n, released: true }), ...others(30)]);
  for (let i = 0; !/Back on Stellar/.test(page.at("log").textContent) && i < 100; i++) await sleep(100);
  assert.match(page.at("log").textContent, /while it was away\|6\|Released, in ledger 26\|dd\|Locked, in ledger 20\|bb/);
});

test("a trip that its owner took back is kept too", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  page.take([event("e", "Taken back", 14, { delegation: 7n }, "rolled_back")]);
  assert.match(String((await open(t, store)).last()), /Taken back, in ledger 14/);
});

test("while the page looks for a counter that is away it shows no earlier trip", async (t) => {
  const store = new Map<string, string>();
  const page = await open(t, store);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  page.take([RELEASED]);
  keep({ hub: "HUB", operator: 1, home: "HOME", app: "APP" }, { owner: Keypair.random(), key: new Uint8Array(32) }, true);
  const looking = await open(t, store);
  assert.deepEqual([looking.at("notice").textContent, looking.last()], ["Looking for the counter you started", undefined]);
});

test("a browser that keeps nothing has the page as before", async (t) => {
  const page = await open(t, undefined);
  page.take([LOCKED]);
  await page.press("go");
  await page.press("home");
  page.take([RELEASED]);
  assert.equal(page.last(), undefined);
  assert.match(page.at("log").textContent, /while it was away\|4\|Released, in ledger 14\|cc\|Back on Stellar with 5/);
});
