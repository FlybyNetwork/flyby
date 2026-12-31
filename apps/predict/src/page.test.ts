import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { address, anything, localStorage, session, Store } from "../../pretend.ts";
import { buttonsOf } from "../../pretend.buttons.ts";
import type { Bet } from "./bets.ts";
import { BetEvent, isFrom, Player, SettleEvent } from "./player.ts";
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
  addEventListener() {}, createElement: element, hidden: false, cookie: "", activeElement: null, fonts: { load: async () => [], ready: Promise.resolve() }, querySelectorAll: (of: string) => (of.startsWith("button[id]") ? buttonsOf("predict").map((id) => elements.get(id)).filter(Boolean) : []),
  getElementById: (id: string) => elements.get(id) ?? (elements.set(id, Object.assign(element(), { id })), elements.get(id)),
});
Object.assign(globalThis, {
  document: page, sessionStorage: new Store(), HTMLElement: class {}, HTMLInputElement: class {}, window: globalThis,
  location: { hostname: "localhost", hash: "", search: "", reload() {} }, history: { replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), getComputedStyle: () => anything(), addEventListener() {},
  requestAnimationFrame: (does: typeof frame) => { frame = does; return 0; }, setInterval: (does: () => void) => ticks.push(does),
});
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  const found = await next(url, context);
  // Only Vite fills it in, and only while somebody works on the page.
  return url.includes("&dev") ? { ...found, source: String(found.source).replace("import.meta.env", "({ DEV: true })") } : found;
}`)}`);
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.method(console, "warn", () => {});
const later = setTimeout;
let visits = 0;
let waits: number[] = [];
modules.method(globalThis, "setTimeout", (...given: Parameters<typeof later>) => {
  const [does, ms] = given as unknown as [() => void, number], page = visits;
  waits.push(ms ?? 0);
  // A page of an earlier test is closed.
  return later(() => { if (page === visits) does(); }, ms).unref();
});
let flyby: sdk.Flyby;
modules.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app, home: "home" } }) } });
modules.module("./kept.ts", { namedExports: { ...await import("./kept.ts"), readKept: async () => ({}) } });
/** What the browser remembers as told. */
const toldNow = () => (JSON.parse(localStorage.getItem(`predict-told-${app}-${toBase58(address(2))}`) ?? "[]") as string[]).map(BigInt);
/** What the page gives the money panel, which has tests of its own. */
let money: { say(text: string): void; changed(): void; collect(): Promise<unknown>; inPlay(): string };
let opened = 0;
modules.module("../../panel.ts", { namedExports: { startMoney: (given: typeof money) => ((money = given), { open: async () => void opened++ }) } });
/** What the feed kept of the seconds before: one price for each. */
let kept: { at: number; price: number }[] = [];
modules.module("../../lately.ts", { namedExports: { lately: async () => kept } });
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
class NotSignedIn extends Error {}
let needs = async () => who;
modules.module("../../signin.ts", { namedExports: { NotSignedIn, startSignIn: (given: { stays: typeof stays }) => {
  ({ stays } = given);
  // "Log out" can be pressed before the session has answered.
  assert.equal(stays(), undefined);
  return { get who() { return who; }, need: () => needs(), moneyAgain: async () => void brought++, onChange: (does: typeof changed) => { changed = does; } };
} } });

type Watch = { read: () => Promise<unknown>; show: (all: unknown) => void; take: (events: object[]) => boolean };
const T0 = 1_000_000;
/** A contract's refusal as the SDK gives it. */
const refusal = (name: string) => new Error(name, { cause: Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } }) });

/** Opens the page as somebody with 100 XLM who has signed in, or as nobody. */
async function visit({ isIn = true, open = [] as bigint[], kept = [] as bigint[], sent = "", isUnread = false, isDev = false } = {}) {
  [elements, ticks, now, brought, who] = [new Map(), [], T0, 0, isIn ? { address: "G", how: "wallet" } : undefined];
  flyby = session().flyby;
  Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
  const told = (id: bigint, up = true, stake = 5n, start = 48_000): Told => ({ id, up, stake: stake * TOKEN, start: BigInt(start) * 100_000_000n, since: BigInt(now), ends: BigInt(now) + 10_000n });
  const at = {
    market: { is_open: true, most_up: 100n * TOKEN, most_down: 100n * TOKEN, bets: open.map((id) => told(id)) }, has: 100n * TOKEN, approved: true,
    past: { settled: [] as Settled[], isWhole: true }, came: { came: 0n, left: 0n, isWaiting: false, isFailed: false },
    sent: [] as [boolean, bigint][], settles: [] as bigint[], answer: async (up: boolean, stake: bigint) => told(BigInt(T0 + at.sent.length), up, stake / TOKEN),
  };
  let given: Watch;
  Object.assign(flyby, { watch: (all: Watch) => { given = all; return { again: async () => given.show(await given.read()) }; } });
  const has = (method: keyof Player, does: unknown) => mock.method(Player.prototype, method, does as never);
  has("look", async () => at.market);
  has("balance", async () => at.has);
  has("approved", async () => at.approved);
  has("collect", async () => at.came);
  has("ended", async (ids: bigint[], sent: number[]) => ({ ...at.past, settled: at.past.settled.filter(({ bet }) => ids.includes(bet.id) || (sent.some((time) => isFrom(time, bet.id)) && !toldNow().includes(bet.id))) }));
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
  if (sent) localStorage.setItem(`predict-sent-${app}-${toBase58(address(2))}`, sent);
  await import(`./main.ts?visit=${++visits}${isDev ? "&dev" : ""}`);
  const take = (...events: object[]) => { if (given.take(events) !== false) void given.read().then(given.show); };
  take({ price: 48_000 });
  await wait(20);
  if (!isUnread) await given!.read().then(given!.show);
  const text = (id: string) => elements.get(id)?.textContent ?? "";
  const over = (bet: Told, paid: bigint, end = 48_001): object => {
    at.market = { ...at.market, bets: at.market.bets.filter(({ id }) => id !== bet.id) };
    at.has += paid * TOKEN;
    return { settled: { bet, end: BigInt(end) * 100_000_000n, paid: paid * TOKEN } };
  };
  return {
    at, told, take, over, text, again: async () => given.show(await given.read()), read: () => given.read(), show: (all: unknown) => given.show(all),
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
  assert.deepEqual([bets(), latest()], [["won", "lost"], ["−5", "+4.75"]]);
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
  await refuses(/^That's more than our bank takes from one player/);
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

test("an empty bank tells whoever works on the page what fills it, and nobody else", async () => {
  for (const isDev of [true, false]) {
    const { at, again, notice } = await visit({ isDev });
    at.market = { ...at.market, most_up: 0n, most_down: 0n };
    await again();
    press(true);
    await wait(20);
    assert.deepEqual(at.sent, []);
    assert.equal(notice(), isDev
      ? "The bank is nearly empty, so nothing was bet. This fills it for as long as it runs: npm run house -w @flyby/predict"
      : "Our bank is nearly empty right now, so nothing was bet. Try again later.");
  }
});

test("a press asks again before it is refused, as nothing tells that the bank was filled or the market is back", async () => {
  const { at, again, notice } = await visit(), { market } = at;
  for (const [gone, says] of [[{ most_up: 0n, most_down: 0n }, /^Our bank is nearly empty/], [{ is_open: false }, /^The market takes no bets/]] as const) {
    at.sent.length = 0;
    at.market = { ...market, ...gone };
    await again();
    press(true);
    await wait(20);
    assert.deepEqual(at.sent, []);
    assert.match(notice(), says);
    at.market = market;
    press(true);
    await wait(20);
    assert.deepEqual(at.sent, [[true, 5n]], "one press, one bet");
  }
});

test("a press before the market was read says so, and sends nothing then or later", async () => {
  const { at, again, notice } = await visit({ isUnread: true });
  press(true);
  await wait(20);
  assert.deepEqual([at.sent, notice()], [[], "One moment, the market is still loading. Press again."]);
  await again();
  await wait(20);
  assert.deepEqual(at.sent, []);
  press(true);
  await wait(20);
  assert.deepEqual(at.sent, [[true, 5n]]);
});

test("a bet that had to wait for that is not sent once the press is old", async () => {
  const { at, again, notice } = await visit(), { market } = at;
  at.market = { ...market, is_open: false };
  await again();
  mock.method(Player.prototype, "look", (async () => { await wait(750); return market; }) as never);
  press(true);
  await wait(800);
  assert.deepEqual([at.sent, notice()], [[], "The session took too long, so nothing was bet. Press again."]);
});

test("the page reads the market from time to time by itself", async () => {
  const { at, tick, text } = await visit();
  at.has = 42n * TOKEN;
  tick();
  await wait(20);
  assert.equal(text("has"), "42");
});

test("a bet that landed while the page was closed is told by the next one, once", async () => {
  const first = await visit(), key = `predict-sent-${app}-${toBase58(address(2))}`;
  first.at.answer = () => new Promise(() => {});
  press(true);
  await wait(5);
  const kept = localStorage.getItem(key)!;
  assert.equal(kept, `[${T0}]`);
  const { at, told, again, notice, latest } = await visit({ sent: kept });
  assert.equal(notice(), "");
  at.past = { settled: [{ bet: told(BigInt(T0) + 40n), end: 1n, paid: 0n }], isWhole: true };
  now += 16_000;
  await again();
  await wait(600);
  assert.equal(notice(), "", "it may still land");
  now += 10_000;
  now += 1000;
  await again();
  await wait(600);
  assert.deepEqual([notice(), latest(), localStorage.getItem(key)], ["While you were away, you lost 5 XLM.", ["−5"], null]);
});

test("a bet that was told is not told again as the one that got no answer, by this page or the next", async () => {
  const { at, take, over, told } = await visit(), key = `predict-sent-${app}-${toBase58(address(2))}`;
  at.answer = async () => { throw new NoAnswer("lost"); };
  press(true);
  await wait(20);
  now += 1000;
  take({ price: 48_010 });
  at.answer = async () => told(BigInt(now));
  press(true);
  await wait(20);
  const other = told(BigInt(T0) + 1000n), end = over(other, 0n);
  take(end);
  assert.equal(localStorage.getItem(key), `[${T0}]`, "the first is still looked for");
  assert.deepEqual(toldNow(), [other.id]);
  const [sent, known] = [localStorage.getItem(key)!, localStorage.getItem(key.replace("sent", "told"))!];
  const next = await visit({ sent });
  localStorage.setItem(key.replace("sent", "told"), known);
  next.at.past = { settled: [{ bet: other, end: 1n, paid: 0n }], isWhole: true };
  now += 30_000;
  await next.again();
  await wait(600);
  assert.deepEqual([next.notice(), next.latest(), localStorage.getItem(key), toldNow()], ["", [], null, []]);
});

test("a bet is written down as sent only until its answer, or while there is none", async () => {
  const { at, take, over, told } = await visit(), key = `predict-sent-${app}-${toBase58(address(2))}`;
  press(true);
  assert.equal(localStorage.getItem(key), `[${T0}]`);
  await wait(20);
  assert.equal(localStorage.getItem(key), null);
  at.answer = async () => { throw refusal("SideFull"); };
  press(true);
  await wait(20);
  assert.equal(localStorage.getItem(key), null);
  at.answer = async () => { throw new NoAnswer("lost"); };
  press(true);
  await wait(20);
  assert.equal(localStorage.getItem(key), `[${T0}]`);
  take({ bet: told(BigInt(T0) + 40n) });
  take(over(told(BigInt(T0) + 40n), 10n));
  assert.equal(localStorage.getItem(key), null, "told here, and not again");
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

test("with everything in open bets a press waits for one of them, and brings no money", async () => {
  const { at, again, told, take, over, notice } = await visit();
  [at.has, at.market.bets] = [0n, [told(5n), told(6n)]];
  await again();
  press(true);
  await wait(20);
  assert.deepEqual([brought, at.sent], [0, []]);
  assert.equal(notice(), "You have 0 XLM for a bet. Wait for one to end.");
  const [one, two] = at.market.bets;
  take(over(one!, 0n), over(two!, 0n));
  await wait(20);
  press(true);
  await wait(20);
  assert.deepEqual([brought, at.sent], [1, []], "once all are lost");
});

test("a page that starts over shows the open bets and tells once how the others ended", async () => {
  const { at, bets, latest, notice, again, told } = await visit({ open: [5n], kept: [3n, 4n, 5n] });
  assert.deepEqual(bets(), ["open"]);
  at.past = { settled: [{ bet: told(4n), end: 1n, paid: 0n }, { bet: told(3n, true, 1n), end: 1n, paid: 2n * TOKEN }], isWhole: true };
  await again();
  await wait(1100);
  assert.deepEqual([notice(), latest()], ["While you were away, 2 bets ended. In all, you lost 4.05 XLM.", ["−5", "+0.95"]]);
  assert.equal(localStorage.getItem(`predict-open-${app}-${toBase58(address(2))}`), '["5"]');
});

test("a result that was told is not told again, however old the read that comes after it", async () => {
  const { at, take, over, again, read, show, has, bets, latest, notice } = await visit();
  press(true);
  await wait(20);
  const [bet] = at.market.bets, old = await read();
  now += 10_030;
  const end = over(bet!, 10n) as { settled: Settled };
  take(end);
  show(old);
  assert.deepEqual([bets(), latest()], [["won"], ["+4.75"]]);
  at.past = { settled: [end.settled], isWhole: true };
  now += 2000;
  await again();
  await wait(600);
  assert.deepEqual([bets(), latest(), notice(), has()], [["won"], ["+4.75"], "", 105]);
  // Another tab may still have it for open.
  const key = `predict-open-${app}-${toBase58(address(2))}`;
  localStorage.setItem(key, JSON.stringify([String(bet!.id)]));
  await again();
  await wait(600);
  assert.deepEqual([latest(), notice(), localStorage.getItem(key)], [["+4.75"], "", null]);
});

test("a bet whose answer comes after its end is told once", async () => {
  const { at, take, over, again, bets, latest, notice } = await visit();
  const { answer } = at;
  let done = () => {};
  at.answer = async (up, stake) => { const bet = await answer(up, stake); await new Promise<void>((does) => { done = does; }); return bet; };
  press(true);
  await wait(5);
  const bet = await answer(true, 5n * TOKEN);
  now += 10_030;
  const end = over(bet, 10n) as { settled: Settled };
  take(end);
  done();
  await wait(5);
  assert.equal(localStorage.getItem(`predict-open-${app}-${toBase58(address(2))}`), null, "a page that starts over now has nothing to tell");
  await wait(20);
  at.market = { ...at.market, bets: [] };
  at.past = { settled: [end.settled], isWhole: true };
  now += 2000;
  await again();
  await wait(600);
  assert.deepEqual([bets(), latest(), notice()], [["won"], ["+4.75"], ""]);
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
  await again();
  await wait(600);
  assert.deepEqual([bets(), notice()], [["Undone"], "The session started over and undid a bet. Its stake is back."]);
});

test("only a bet whose timer never came is settled by the page, and not over and over", async (t) => {
  let minutes = 0;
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
  const { now: real } = performance;
  t.mock.method(performance, "now", () => real.call(performance) + 60_000 * ++minutes);
  for (let i = 0; i < 5; i++) tick();
  assert.equal(at.settles.length, 2, "twice at most, as by then it is not the timer");
});

test("a bet whose end is too long ago to find is over, and that is told once", async () => {
  const { at, bets, notice, again } = await visit(), key = `predict-open-${app}-${toBase58(address(2))}`;
  press(true);
  await wait(20);
  localStorage.setItem(key, JSON.stringify([...JSON.parse(localStorage.getItem(key)!), "3"]));
  [at.market.bets, at.has] = [[], 105n * TOKEN];
  let looked = 0;
  mock.method(Player.prototype, "ended", (async () => (looked++, { settled: [], isWhole: false })) as never);
  now += 3_600_000;
  await again();
  await wait(600);
  assert.deepEqual([bets(), notice(), stays()], [[], "2 bets ended while you were away. Your balance is up to date.", undefined]);
  assert.equal(localStorage.getItem(key), null);
  const before = looked;
  await again();
  await again();
  await wait(600);
  assert.equal(looked, before);
});

test("a bet that is found over while another is looked for has its turn after it", async () => {
  const { bets, latest, again, at, told } = await visit({ open: [5n], kept: [4n, 5n] });
  at.past = { settled: [{ bet: told(4n), end: 1n, paid: 0n }, { bet: told(5n), end: 1n, paid: 10n * TOKEN }], isWhole: true };
  at.market.bets = [];
  await again();
  await wait(1200);
  assert.deepEqual([bets(), latest()], [["won"], ["+4.75", "−5"]]);
});

test("a bet whose end another tab told is over on this board too", async () => {
  const { bets, latest, again, at, told } = await visit({ open: [5n], kept: [5n] });
  at.past = { settled: [{ bet: told(5n), end: 1n, paid: 10n * TOKEN }], isWhole: true };
  at.market.bets = [];
  await again();
  // The list belongs to both tabs, and the other one is done with it.
  localStorage.removeItem(`predict-open-${app}-${toBase58(address(2))}`);
  await wait(700);
  assert.deepEqual([bets(), latest()], [["won"], ["+4.75"]]);
});

test("what a bet brought is told although its call got no answer", async () => {
  const { at, told, take, over, bets, latest } = await visit();
  let fail = (_: Error) => {};
  at.answer = () => new Promise((_, no) => { fail = no; });
  press(true);
  await wait(5);
  take(over(told(9n), 10n));
  fail(new NoAnswer("lost"));
  await wait(20);
  assert.deepEqual([bets(), latest()], [["No answer", "won"], ["+4.75"]]);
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
  assert.equal(stays(), undefined);
  press(true);
  await wait(20);
  assert.equal(stays(), "5 XLM in bets");
});

test("what old rounds owed is told once it has come", async () => {
  const { at, notice } = await visit();
  at.came = { came: 13n * TOKEN, left: 0n, isWaiting: false, isFailed: false };
  changed();
  await wait(20);
  assert.equal(notice(), "13 XLM came in from bets on earlier rounds.");
});

test("old stakes are looked for again after a failure, less and less often, and at the pace of a round while one runs", async () => {
  const { at } = await visit();
  const again = async (came: typeof at.came) => {
    [at.came, waits] = [came, []];
    changed();
    await wait(5);
    return waits.filter((ms) => ms > 10_000);
  };
  const nothing = { came: 0n, left: 0n, isWaiting: false, isFailed: false };
  assert.deepEqual(await again({ ...nothing, isFailed: true }), [12_000]);
  assert.deepEqual(await again({ ...nothing, isFailed: true }), [24_000]);
  assert.deepEqual(await again({ ...nothing, isWaiting: true, isFailed: true }), [12_000]);
  for (let i = 0; i < 6; i++) await again({ ...nothing, isFailed: true });
  assert.deepEqual(await again({ ...nothing, isFailed: true }), [600_000]);
  assert.deepEqual(await again(nothing), []);
  assert.deepEqual(await again({ ...nothing, isFailed: true }), [12_000]);
});

test("the money panel says what a withdrawal leaves behind: open bets, old stakes, and that those couldn't be read", async () => {
  const { at, again } = await visit();
  const says = async (came: Partial<typeof at.came>) => {
    at.came = { came: 0n, left: 0n, isWaiting: false, isFailed: false, ...came };
    await money.collect();
    return money.inPlay();
  };
  assert.equal(await says({}), "");
  assert.equal(await says({ left: 10n * TOKEN, isWaiting: true }), "10 XLM are still on earlier rounds. If you clear this browser's data, they are lost.");
  assert.equal(await says({ isFailed: true }), "What you may have on earlier rounds couldn't be read. Don't clear this browser's data yet.");
  press(true);
  await wait(20);
  await again();
  assert.equal(await says({}), "5 XLM are in bets and stay here.");
  assert.equal(stays(), "5 XLM in bets");
  assert.equal(await says({ left: 10n * TOKEN }), "5 XLM are in bets and stay here. 10 XLM are still on earlier rounds. If you clear this browser's data, they are lost.");
  assert.equal(stays(), "5 XLM in bets and 10 XLM on earlier rounds");
  await says({ left: 10n * TOKEN, isFailed: true });
  assert.equal(stays(), "5 XLM in bets and 10 XLM on earlier rounds and what else you may have on earlier rounds, which couldn't be read,");
});

test("money that moved shows at once, and the way to it stays also with nothing here", async () => {
  const { at, text, notice } = await visit(), before = opened;
  at.has = 0n;
  money.changed();
  await wait(20);
  const out = elements.get("out")!;
  assert.deepEqual([text("has"), out.hidden, (out as unknown as HTMLButtonElement).ariaDisabled], ["0", false, "false"]);
  (out as unknown as { onclick(): void }).onclick();
  assert.equal(opened, before + 1);
  money.say("95 XLM has arrived at your account.");
  assert.equal(notice(), "95 XLM has arrived at your account.");
});

test("a press that had to wait is announced with its own stake", async () => {
  const { at, again, text } = await visit(), { market } = at;
  at.market = { ...market, is_open: false };
  await again();
  mock.method(Player.prototype, "look", (async () => { await wait(50); return market; }) as never);
  press(true);
  (elements.get("stakes")!.children[2] as unknown as { onclick(): void }).onclick();
  await wait(100);
  assert.deepEqual([at.sent, text("said")], [[[true, 5n]], "5 on up, for ten seconds."]);
});

test("the line moves to the price to beat once the session has it, and no end is said before the session says it", async () => {
  const { at, take, tick, bets, text } = await visit();
  const early = { ...await at.answer(true, 5n * TOKEN), start: 0n };
  at.answer = async () => early;
  press(true);
  await wait(20);
  take({ bet: { ...early, start: 48_020n * 100_000_000n } });
  now += 9900;
  take({ price: 48_010 });
  now += 200;
  tick();
  assert.deepEqual([bets(), text("said")], [["open"], "5 on up, for ten seconds."]);
  take({ settled: { bet: { ...early, start: 48_020n * 100_000_000n }, end: 48_010n * 100_000_000n, paid: 0n } });
  assert.deepEqual([bets(), text("said")], [["lost"], "Lost 5."]);
});

test("before the sign-in a press plays for points, and nothing is sent", async () => {
  const { at, has, take, tick, bets, latest, text } = await visit({ isIn: false });
  assert.deepEqual([has(), text("unit")], [100, "points"]);
  press(true);
  press(false);
  assert.deepEqual([has(), bets(), at.sent], [90, ["open", "open"], []]);
  now += 200;
  take({ price: 48_005 });
  tick();
  now += 9500;
  take({ price: 48_010 });
  now += 500;
  tick();
  assert.deepEqual([bets(), has(), latest()], [["won", "lost"], 99.75, ["−5", "+4.75"]]);
});

test("a practice bet gives the points back if the page missed its price to beat, and the feed's history gives it none", async () => {
  const { has, take, tick, bets, text } = await visit({ isIn: false });
  now += 1300;
  take({ price: 48_010 });
  now += 100;
  press(true);
  now += 100;
  tick();
  assert.deepEqual(bets(), ["open"]);
  // The middle of each second that was missed.
  kept = [1500, 2500, 3500].map((ms) => ({ at: T0 + ms, price: 48_005 }));
  now = T0 + 5000;
  take({ price: 48_007 });
  await wait(20);
  kept = [];
  tick();
  assert.deepEqual([bets(), has(), text("said")], [["back"], 100, "There was no price, so your 5 came back."]);
  now = T0 + 11_600;
  take({ price: 48_007 });
  tick();
  assert.deepEqual([bets(), has()], [["back"], 100]);
});

test("in practice the 21st press is refused as the session refuses it", async () => {
  const { has, bets, text } = await visit({ isIn: false });
  (elements.get("stakes")!.children[0] as unknown as { onclick(): void }).onclick();
  for (let i = 0; i < 21; i++) press(true);
  assert.deepEqual([bets().length, has()], [20, 80]);
  assert.equal(text("notice"), "You have as many bets open as there can be. Wait for one to end.");
});

test("closing the log-in window is no failure", async () => {
  await visit({ isIn: false });
  needs = async () => { throw new NotSignedIn(); };
  await elements.get("real")!.click();
  assert.equal(elements.get("notice")!.textContent, "");
  needs = async () => { throw new Error("offline"); };
  await elements.get("real")!.click();
  assert.match(elements.get("notice")!.textContent, /^That didn't work/);
  needs = async () => who;
});
