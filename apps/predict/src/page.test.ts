import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { address, anything, localStorage, session, Store } from "../../pretend.ts";
import type { Bet } from "./bets.ts";
import { BetEvent, Player, SettleEvent } from "./player.ts";
import type { Settled, Told } from "./table.ts";

const { NoAnswer, NotTaken, TOKEN } = sdk;
const app = toBase58(address(1));
type Element = { textContent: string; hidden: boolean; className: string; click: () => Promise<void>; children: Element[] };
let elements = new Map<string, Element>();
/** Remembers its text and what is in it, and calls what was given for a click. */
function element(): Element {
  let clicked = async (_: object) => {};
  const children: Element[] = [];
  const it = anything({
    textContent: "", hidden: false, ariaDisabled: "false", checkVisibility: () => true, dataset: {}, style: anything(), children,
    addEventListener: (kind: string, pressed: typeof clicked) => { if (kind === "click") clicked = pressed; },
    click: () => clicked({ preventDefault() {} }), remove() {},
    replaceChildren: (...all: Element[]) => void children.splice(0, children.length, ...all),
    append: (...all: Element[]) => void children.push(...all), prepend: (...all: Element[]) => void children.unshift(...all),
  });
  return it;
}
/** What the page does again and again, and with each frame. */
let [ticks, frame] = [[] as (() => void)[], (_: number) => {}];
const page = anything({
  addEventListener() {}, createElement: element, hidden: false, cookie: "", activeElement: null, fonts: { load: async () => [], ready: Promise.resolve() }, querySelectorAll: () => [],
  getElementById: (id: string) => elements.get(id) ?? (elements.set(id, element()), elements.get(id)),
});
Object.assign(globalThis, {
  document: page, sessionStorage: new Store(), HTMLElement: class {}, HTMLInputElement: class {}, window: globalThis,
  location: { hostname: "localhost", hash: "", search: "", reload() {} }, history: { replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), getComputedStyle: () => anything(), addEventListener() {},
  requestAnimationFrame: (does: typeof frame) => { frame = does; return 0; }, setInterval: (does: () => void) => ticks.push(does),
});
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
}`)}`);
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.method(console, "warn", () => {});
const later = setTimeout;
modules.method(globalThis, "setTimeout", (...given: Parameters<typeof later>) => later(...given).unref());
let flyby: sdk.Flyby;
modules.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app, home: "home" } }) } });
modules.module("./kept.ts", { namedExports: { ...await import("./kept.ts"), readKept: async () => ({}) } });
modules.module("../../trust.ts", { namedExports: { payable: async () => {} } });
modules.module("../../lately.ts", { namedExports: { lately: async () => [] } });
modules.module("../../arrival.ts", { namedExports: { countUp: (at: Element, to: bigint) => { at.textContent = String(Number(to) / 1e7); } } });
let now = 0;
modules.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: () => now, heard() {} }) } });
let side = true;
const press = (up: boolean) => { side = up; void elements.get("chart")!.click(); };
let drawn: { bets: Bet[]; isOn: boolean; isLive: boolean } = { bets: [], isOn: false, isLive: false };
modules.module("./board.ts", { namedExports: {
  isGone: () => false,
  Board: class { clicked() { return side; } draw(scene: typeof drawn) { drawn = scene; } },
} });
let who: object | undefined;
let stays: () => string | undefined;
let brought = 0;
let changed: () => void = () => {};
modules.module("../../signin.ts", { namedExports: { startSignIn: (given: { stays: typeof stays }) => {
  ({ stays } = given);
  // "Log out" can be pressed before the session has answered.
  assert.equal(stays(), undefined);
  return { get who() { return who; }, need: async () => who, moneyAgain: async () => void brought++, onChange: (does: typeof changed) => { changed = does; } };
} } });

type Watch = { read: () => Promise<unknown>; show: (all: unknown) => void; take: (events: object[]) => boolean };
let visits = 0;
const T0 = 1_000_000;
/** A contract's refusal as the SDK gives it. */
const refusal = (name: string) => new Error(name, { cause: Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } }) });

/** Opens the page as somebody with 100 XLM who has signed in, or as nobody. */
async function visit({ isIn = true, open = [] as bigint[], kept = [] as bigint[] } = {}) {
  [elements, ticks, now, brought, who] = [new Map(), [], T0, 0, isIn ? { address: "G", how: "wallet" } : undefined];
  flyby = session().flyby;
  Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
  const told = (id: bigint, up = true, stake = 5n, start = 48_000): Told => ({ id, up, stake: stake * TOKEN, start: BigInt(start) * 100_000_000n, since: BigInt(now), ends: BigInt(now) + 10_000n });
  const at = {
    market: { is_open: true, most_up: 100n * TOKEN, most_down: 100n * TOKEN, bets: open.map((id) => told(id)) }, has: 100n * TOKEN, approved: true,
    past: { settled: [] as Settled[], isWhole: true }, came: { came: 0n, left: 0n, isWaiting: false },
    sent: [] as [boolean, bigint][], settles: [] as bigint[], answer: async (up: boolean, stake: bigint) => told(BigInt(T0 + at.sent.length), up, stake / TOKEN),
  };
  let given: Watch;
  Object.assign(flyby, { watch: (all: Watch) => { given = all; return { again: async () => given.show(await given.read()) }; } });
  const has = (method: keyof Player, does: unknown) => mock.method(Player.prototype, method, does as never);
  has("look", async () => at.market);
  has("balance", async () => at.has);
  has("approved", async () => at.approved);
  has("collect", async () => at.came);
  has("ended", async () => at.past);
  has("settle", async (id: bigint) => void at.settles.push(id));
  has("bet", async (up: boolean, amount: bigint) => {
    at.sent.push([up, amount / TOKEN]);
    const bet = await at.answer(up, amount);
    // As the session has it from then on.
    at.has -= amount;
    at.market = { ...at.market, bets: [...at.market.bets, bet] };
    return bet;
  });
  mock.method(flyby_engine.v0_1.PriceEvent, "decode", ((e: { price?: number }) => e.price && { fields: { at: BigInt(now) * 1_000_000n, price: BigInt(e.price) * 100_000_000n } }) as never);
  mock.method(BetEvent, "decode", ((e: { bet?: Told }) => e.bet && { topics: { player: address(2) }, fields: { bet: e.bet } }) as never);
  mock.method(SettleEvent, "decode", ((e: { settled?: Settled; whose?: number }) => e.settled && { topics: { player: address(e.whose ?? 2) }, fields: e.settled }) as never);
  if (kept.length) localStorage.setItem(`predict-open-${app}-${toBase58(address(2))}`, JSON.stringify(kept.map(String)));
  await import(`./main.ts?visit=${++visits}`);
  const take = (...events: object[]) => { if (given.take(events) !== false) void given.read().then(given.show); };
  take({ price: 48_000 });
  await wait(20);
  await given!.read().then(given!.show);
  const text = (id: string) => elements.get(id)?.textContent ?? "";
  const over = (bet: Told, paid: bigint, end = 48_001): object => {
    at.market = { ...at.market, bets: at.market.bets.filter(({ id }) => id !== bet.id) };
    at.has += paid * TOKEN;
    return { settled: { bet, end: BigInt(end) * 100_000_000n, paid: paid * TOKEN } };
  };
  return {
    at, told, take, over, text, again: async () => given.show(await given.read()),
    has: () => Number(text("has")), notice: () => text("notice"), latest: () => (elements.get("latest")?.children ?? []).map((one) => one.textContent),
    bets: () => (frame(0), drawn.bets.map(({ state, dropped, why }) => (dropped === undefined ? state : why ?? "not taken"))),
    tick: () => { for (const does of ticks) does(); },
  };
}

test("every press is one stake, shown at once, and paid by what the session says", async () => {
  const { at, take, over, has, bets, latest } = await visit();
  const answers: (() => void)[] = [];
  const { answer } = at;
  at.answer = async (up, stake) => { const bet = await answer(up, stake); await new Promise<void>((done) => answers.push(done)); return bet; };
  press(true);
  assert.deepEqual([at.sent, has(), bets()], [[[true, 5n]], 95, ["sending"]], "before any answer");
  press(false);
  assert.deepEqual([at.sent, has()], [[[true, 5n], [false, 5n]], 90]);
  await wait(5);
  for (const does of answers) does();
  await wait(20);
  assert.deepEqual([at.sent.length, has(), bets()], [2, 90, ["open", "open"]]);
  const [one, two] = at.market.bets;
  now += 10_030;
  take(over(one!, 10n));
  take(over(two!, 0n));
  assert.deepEqual([bets(), latest()], [["won", "lost"], ["−5", "+5"]]);
  await wait(20);
  assert.equal(has(), 100);
  assert.equal(at.sent.length, 2);
});

test("a press that gets no answer is not sent again, nor called not taken, and shows up if it did land", async () => {
  const { at, told, again, has, bets, notice } = await visit();
  at.answer = async () => { throw new NoAnswer("lost"); };
  press(true);
  await wait(20);
  assert.deepEqual([at.sent.length, bets(), has()], [1, ["No answer"], 100]);
  assert.match(notice(), /^No answer yet\. It may still have gone through/);
  at.market.bets = [told(9n)];
  at.has = 95n * TOKEN;
  await again();
  assert.deepEqual([at.sent.length, bets(), has()], [1, ["No answer", "open"], 95]);
});

test("a refused bet comes off the board, the money is back, and the reason is in plain words", async () => {
  for (const [why, says] of [[new NotTaken("The gateway said no"), /nothing was sent/], [refusal("SideFull"), /^Our bank has as much on that side/], [refusal("NoPrice"), /^The price was a moment late, so nothing was bet/]] as const) {
    const { at, has, bets, notice } = await visit();
    at.answer = async () => { throw why; };
    press(true);
    assert.equal(has(), 95);
    await wait(20);
    assert.deepEqual([at.sent.length, bets(), has()], [1, ["not taken"], 100], why.message);
    assert.match(notice(), says);
  }
});

test("nothing is sent that the page knows will be refused", async () => {
  const { at, again, notice, bets, take } = await visit();
  const refuses = async (says: RegExp) => {
    press(true);
    await wait(5);
    assert.deepEqual([at.sent, bets()], [[], []]);
    assert.match(notice(), says);
  };
  at.has = 3n * TOKEN;
  await again();
  await refuses(/^You have 3 XLM for a bet\. Bet less/);
  at.has = 100n * TOKEN;
  at.market = { ...at.market, most_up: 4n * TOKEN };
  await again();
  await refuses(/^That's more than our bank takes on one bet/);
  at.market = { ...at.market, most_up: 0n };
  await again();
  await refuses(/^Our bank has as much on that side/);
  at.market = { ...at.market, most_down: 0n };
  await again();
  await refuses(/^Our bank is nearly empty right now/);
  at.market = { ...at.market, most_down: 100n * TOKEN };
  at.market = { ...at.market, most_up: 100n * TOKEN, is_open: false };
  await again();
  await refuses(/^The market takes no bets right now/);
  at.market = { ...at.market, is_open: true };
  await again();
  now += 701;
  await refuses(/^The price was a moment late, so nothing was bet/);
  now += 2300;
  await refuses(/^No live price right now, so nothing was bet/);
  take({ price: 48_001 });
  press(true);
  assert.equal(at.sent.length, 1);
});

test("a price that is too old for a bet puts the fields off, and after three seconds no bet is said to win", async () => {
  const { take, text, bets } = await visit();
  const looks = () => (bets(), [drawn.isOn, drawn.isLive, text("closed")]);
  now += 700;
  assert.deepEqual(looks(), [true, true, ""]);
  now += 1;
  assert.deepEqual(looks(), [false, true, ""]);
  now += 2299;
  assert.deepEqual(looks(), [false, false, "No live price right now. Your bets go on."]);
  take({ price: 48_002 });
  assert.deepEqual(looks(), [true, true, ""]);
});

test("with nothing to bet, a press brings test money once and bets nothing by itself", async () => {
  const { at, again, notice } = await visit();
  [at.has, at.approved] = [0n, false];
  await again();
  press(true);
  press(true);
  await wait(20);
  assert.deepEqual([brought, at.sent], [1, []]);
  assert.match(notice(), /isn't here yet/);
});

test("a page that starts over shows the open bets and tells once how the others ended", async () => {
  const { at, bets, latest, notice, again, told } = await visit({ open: [5n], kept: [3n, 4n, 5n] });
  assert.deepEqual(bets(), ["open"]);
  at.past = { settled: [{ bet: told(4n), end: 1n, paid: 0n }, { bet: told(3n, true, 1n), end: 1n, paid: 2n * TOKEN }], isWhole: true };
  await again();
  await wait(1100);
  assert.deepEqual([notice(), latest()], ["While you were away, 2 bets ended. In all, you lost 4 XLM.", ["−5", "+1"]]);
  assert.equal(localStorage.getItem(`predict-open-${app}-${toBase58(address(2))}`), '["5"]');
});

test("a bet that the session has no word of any more is told as undone, and only if all was looked through", async () => {
  const { at, bets, notice, again } = await visit();
  press(true);
  await wait(20);
  at.market = { ...at.market, bets: [] };
  at.has = 100n * TOKEN;
  // While it runs there is no result to look for.
  await again();
  await wait(600);
  assert.deepEqual(bets(), ["open"]);
  now += 11_600;
  at.past = { settled: [], isWhole: false };
  await again();
  await wait(600);
  assert.deepEqual(bets(), ["open"]);
  at.past.isWhole = true;
  await again();
  await wait(600);
  assert.deepEqual([bets(), notice()], [["Undone"], "The session started over and undid a bet. Its stake is back."]);
});

test("only a bet whose timer never came is settled by the page, and not over and over", async () => {
  const { at, tick } = await visit();
  press(true);
  await wait(20);
  now += 19_900;
  tick();
  assert.deepEqual(at.settles, []);
  now += 200;
  tick();
  tick();
  assert.deepEqual(at.settles, [BigInt(T0) + 1n]);
});

test("an unchanged price is explained the first time, a missing one always, and another player's bets are not told", async () => {
  const { at, take, over, bets, latest, told } = await visit();
  take({ settled: { bet: told(77n), end: 1n, paid: 0n }, whose: 6 });
  assert.deepEqual(latest(), []);
  for (const why of ["Same price", undefined]) {
    press(true);
    await wait(20);
    take(over(at.market.bets[0]!, 5n, 48_000));
    bets();
    assert.equal(drawn.bets.at(-1)!.why, why);
    await wait(20);
  }
  press(false);
  await wait(20);
  take(over(at.market.bets[0]!, 5n, 0));
  bets();
  assert.equal(drawn.bets.at(-1)!.why, "No price");
  assert.deepEqual(latest(), ["5 back", "5 back", "5 back"]);
});

test("logging out says what is in the balance and in bets", async () => {
  await visit();
  assert.equal(stays(), "100 XLM");
  press(true);
  await wait(20);
  assert.equal(stays(), "95 XLM and 5 XLM in bets");
});

test("what old rounds owed is told once it has come", async () => {
  const { at, notice } = await visit();
  at.came = { came: 13n * TOKEN, left: 0n, isWaiting: false };
  changed();
  await wait(20);
  assert.equal(notice(), "13 XLM came in from bets on earlier rounds.");
});

test("before the sign-in a press plays for points, and nothing is sent", async () => {
  const { at, has, take, tick, bets, latest, text } = await visit({ isIn: false });
  assert.deepEqual([has(), text("unit")], [100, "points"]);
  press(true);
  press(false);
  assert.deepEqual([has(), bets(), at.sent], [90, ["open", "open"], []]);
  now += 9000;
  take({ price: 48_010 });
  now += 1200;
  tick();
  assert.deepEqual([bets(), has(), latest()], [["won", "lost"], 100, ["−5", "+5"]]);
});
