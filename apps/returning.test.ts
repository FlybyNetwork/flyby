import assert from "node:assert/strict";
import { register } from "node:module";
import { mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import "./errors.ts";
import * as signin from "./signin.ts";
import * as trust from "./trust.ts";
import { WalletError } from "./wallet.ts";
import { Exchange, exchange } from "./exchange/src/exchange.ts";
import * as stellar from "./exchange/src/kept.ts";
import { fromFeed } from "./exchange/src/market.ts";
import { type NewOrder, Trader } from "./exchange/src/trader.ts";
import { address, anything, localStorage, session, Store } from "./pretend.ts";

let window = new EventTarget();
/** Exchange's market maker, and what the file about friends' says. */
let [itsMaker, listed]: [string, string | Promise<string>] = [toBase58(address(2)), "[]"];
/** What the page does each second or so. */
let ticks: (() => void)[] = [];
/** The page's elements by their names, which keep what they are told. */
let elements = new Map<string, Record<string, unknown>>();
const element = (id: string) => elements.get(id) ?? elements.set(id, anything()).get(id)!;
Object.assign(globalThis, {
  document: anything({ getElementById: element, hidden: false, cookie: "", activeElement: null, fonts: { load: async () => [], ready: Promise.resolve() } }), sessionStorage: new Store(), HTMLElement: class {}, HTMLInputElement: class {},
  window: globalThis, location: { hostname: "localhost", hash: "", search: "", reload() {} }, history: { replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: () => 0, innerWidth: 0, devicePixelRatio: 1, getComputedStyle: () => anything(), ResizeObserver: class { observe() {} }, setInterval: (work: () => void) => ticks.push(work),
  addEventListener: (...given: Parameters<EventTarget["addEventListener"]>) => window.addEventListener(...given),
  fetch: async () => ({ json: async () => ({ app: toBase58(address(1)), maker: itsMaker, home: "C1" }), text: async () => listed }),
});

const XLM = toBase58(address(8)), DOLLAR = toBase58(address(9)), app = toBase58(address(1));
/** What came of each time that the faucet was asked. */
let gifts: number[] = [];
let made: ReturnType<typeof session>;
/** What the page follows the session with. */
let follows: { take(events: object[]): void; connected(): void };
function begin() {
  made = session();
  gifts = [];
  Object.assign(made.flyby.status, { random: app, port: app, tasks: app, feeds: [{ symbol: "XLM/USD", name: "XLM/USD", engine: app }, { symbol: "BTC/USD", engine: app }] });
  Object.assign(made.flyby, {
    faucet: async (_: unknown, _account: unknown, _tokens: unknown, amount?: number) => {
      if (!amount) return false;
      gifts.push(amount);
      made.balances[XLM]! += BigInt(amount) * sdk.TOKEN;
      return true;
    },
    // The page finds nothing there: not yet, or no more.
    watch: () => ({ again: async () => {} }),
    follow: (page: typeof follows) => void (follows = page),
    onCrowded() {},
  });
}
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
// Nothing here answers for the contracts, and a page goes on asking.
modules.method(console, "warn", () => {});
const later = setTimeout;
/** What each page does again after 15 or 20 seconds, such as a look at Exchange's friends.json or at its record on Stellar. */
const looks: (() => void)[] = [];
modules.method(globalThis, "setTimeout", (...given: Parameters<typeof later>) => ([15_000, 20_000].includes(given[1]!) ? later(() => looks.push(given[0] as () => void)) : later(...given)).unref());
// What Vite does for these two.
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  const found = await next(url, context);
  return ["exchange", "budget"].some((app) => url.includes("/" + app + "/src/main.ts")) ? { ...found, source: String(found.source).replace("import.meta.env", "({})") } : found;
}`)}`);
modules.method(Trader.prototype, "orders", async () => ({ asks: [], bids: [] }));
/** The money panel, which has tests of its own. */
let money: { me: Trader; changed(): void };
/** What was approved in it and isn't here yet. */
let panelBrings = 0n;
modules.module("./panel.ts", { namedExports: { startMoney: (given: typeof money) => ((money = given), { open: async () => {}, coming: () => panelBrings, purse: { tellEnds() {} } }) } });
const withdrawAll = async () => {
  await money.me.payOut(money.me.account, address(8), await money.me.held(), async () => {});
  money.changed();
};
modules.module("./trust.ts", { namedExports: { ...trust, payable: async () => {} } });
modules.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => made.flyby } });
/** What Stellar says of Exchange's market. */
let record: (...given: Parameters<typeof stellar.readKept>) => Promise<stellar.Kept> = async () => { throw new Error("busy"); };
modules.module("./exchange/src/kept.ts", { namedExports: { ...stellar, readKept: (...given: Parameters<typeof stellar.readKept>) => record(...given) } });
modules.module("./join.ts", { namedExports: { join: async () => ({ flyby: made.flyby, contracts: { app, home: "home" } }) } });

/** Opens an app's page as somebody who has signed in before, and does no more there than to move the pointer. */
async function open(name: string, visit: number) {
  window = new EventTarget();
  [elements, ticks] = [new Map(), []];
  await import(`./${name}/src/main.ts?visit=${visit}`);
  await wait(50);
  window.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 1 }));
  await wait(150);
}

/** What the browser kept of each app. */
const kept = new Map<string, object>();
for (const name of ["auction", "budget", "coinflip", "exchange", "outgrow", "predict", "stream"]) {
  test(`${name}: whoever had their first money gets no more by opening the page again`, async () => {
    localStorage.setItem("flyby-signed-in", JSON.stringify({ address: Keypair.random().publicKey(), how: "wallet", id: "xbull" }));
    begin();
    await open(name, 1);
    assert.equal(gifts.length, 1, "the first comes by itself");
    made.balances[XLM] = 0n;
    await open(name, 2);
    await open(name, 3);
    assert.equal(gifts.length, 1);
    kept.set(name, { ...localStorage });
  });
}

/** Opens the exchange, with XLM at ten cents. */
async function trade(visit: number) {
  await open("exchange", visit);
  follows.connected();
  follows.take([{ block: 1n, isPrice: true }]);
  await wait(100);
  for (const tick of ticks) tick();
}
const shown = () => ["xlm", "dollars", "all"].map((id) => element(id).textContent);
const press = (id: string) => (element(id).onclick as () => void)();
const place = (start: string) => Object.keys(localStorage).find((key) => key.startsWith(start))!;
const submit = () => press("send");
/** Some is on its way, so nothing offers to bring more. */
const off = () => !!money.me.isComing && element("bring").hidden;
const ONE = ["1,000.00", "0.00", "$100.00"];

test("exchange: what a tab shows while money comes and goes, here and in another tab", async (t) => {
  // Whoever opened it above, as a page's keys are of one player only.
  Object.assign(localStorage, kept.get("exchange"));
  begin();
  const price = BigInt(Math.round(10_000 / fromFeed(1)));
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", ((e: { isPrice?: boolean }) => e.isPrice && { fields: { at: BigInt(Date.now()) * 1_000_000n, price } }) as never);
  t.mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: "SUCCESS", returnValue: nativeToScVal(5n, { type: "u64" }) }));
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => ({ value: 6n, stateBlockHeight: 1n }) });
  Object.assign(made.flyby, { paidOut: async () => {}, record: async () => {} });

  const orders: NewOrder[] = [];
  let answersIn = 0;
  t.mock.method(Trader.prototype, "place", async (order: NewOrder) => {
    orders.push(order);
    await wait(answersIn);
    return { order: 1n, traded: 0n, quote: 0n, open: BigInt(order.lots), block: 1n };
  });
  const { deposit, withdraw } = made.flyby;
  const isKept = () => place("exchange-more-") !== undefined;
  let lands = () => {};
  const held: typeof deposit = async (...given) => {
    given[4]!.set("signed");
    await new Promise<void>((done) => (lands = done));
    return deposit(...given);
  };
  made.balances[XLM] = 1000n * sdk.TOKEN;
  await trade(11);
  assert.deepEqual([shown(), off()], [ONE, false]);

  // Declined in the wallet.
  made.flyby.deposit = async () => { throw new WalletError("You said no"); };
  press("deposit");
  await wait(100);
  assert.deepEqual([shown(), off(), element("head").textContent], [ONE, false, "Not finished"]);

  // One from the money panel of another tab: this page asks for no second one, also before it has drawn that.
  const redraw = async (balance: bigint) => {
    made.balances[XLM] = balance;
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "exchange-in-" }));
    await wait(100);
  };
  await redraw(0n);
  assert.equal(element("bring").hidden, false);
  panelBrings = sdk.TOKEN;
  press("deposit");
  await wait(100);
  assert.deepEqual([element("bring").hidden, element("head").textContent, element("notice").textContent], [true, "Depositing", "Your deposit isn't here yet. Press again once it is."]);
  panelBrings = 0n;
  await redraw(0n);
  assert.equal(element("bring").hidden, false);
  await redraw(1000n * sdk.TOKEN);

  // Another tab has one on its way, and is closed: this one sees it through. What is pressed meanwhile makes no other.
  made.flyby.deposit = held;
  const key = new Trader(made.flyby, address(1))["deposit"].place;
  localStorage.setItem(key, "signed");
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  await wait(100);
  assert.deepEqual([shown(), off()], [ONE, true]);
  press("deposit");
  lands();
  await wait(100);
  assert.deepEqual([shown(), off(), isKept(), made.asked.deposits.length], [["2,000.00", "0.00", "$200.00"], false, false, 1]);

  // Money left in another window beside this one.
  made.balances[XLM] = 1000n * sdk.TOKEN;
  for (const tick of ticks) tick();
  await wait(50);
  assert.deepEqual(shown(), ONE);
  // More left and came than this tab has read. A tab that is looked at again reads at once.
  made.balances[XLM] = 3000n * sdk.TOKEN;
  const { balance } = made.flyby;
  let answers = () => {};
  const slow = new Promise<void>((done) => (answers = done));
  made.flyby.withdraw = async (...given) => {
    const sent = await withdraw(...given);
    made.flyby.balance = (...asked) => slow.then(() => balance(...asked));
    return sent;
  };
  void withdrawAll();
  await wait(100);
  made.balances[XLM] = 1000n * sdk.TOKEN;
  answers();
  made.flyby.balance = balance;
  window.dispatchEvent(new Event("visibilitychange"));
  await wait(50);
  assert.deepEqual(shown(), ONE);

  // A deposit lands while a cash-out is on its way.
  made.flyby.withdraw = async (...given) => {
    const sent = await withdraw(...given);
    lands();
    await wait(200);
    return sent;
  };
  press("deposit");
  await wait(100);
  assert.deepEqual([isKept(), off()], [true, true]);
  void withdrawAll();
  await wait(500);
  assert.deepEqual([shown(), off(), isKept()], [ONE, false, false]);

  // The page closes on a signed deposit, and everything else was cashed out. An order pressed then brings no other money.
  press("deposit");
  await wait(100);
  made.balances[XLM] = 0n;
  const before = made.asked.deposits.length;
  await trade(12);
  assert.deepEqual([shown()[0], off()], ["0.00", true]);
  press("higher");
  element("amount").value = "10";
  submit();
  await wait(100);
  assert.equal(element("notice").textContent, "Your deposit isn't here yet. Press again once it is.");
  lands();
  await wait(200);
  assert.deepEqual([shown(), isKept(), made.asked.deposits.length - before, gifts.length], [ONE, false, 1, 0]);
  assert.deepEqual([orders.length, element("head").textContent], [0, "Deposited"]);

  // They log out on one, press Sell, and log in again. The page starts over with that in its form, and sends it only if pressed.
  press("deposit");
  await wait(100);
  made.balances[XLM] = 0n;
  sessionStorage.setItem("exchange-wanted", JSON.stringify({ at: Date.now(), wanted: JSON.stringify({ buy: false, price: 11_000, lots: 1250, rest: true }) }));
  await trade(14);
  assert.deepEqual([element("amount").value, element("send").textContent, element("notice").textContent], ["12.50", "Sell 12.50 XLM at 0.11000", "Your deposit isn't here yet. Press again once it is."]);
  lands();
  await wait(200);
  assert.deepEqual([shown()[0], orders.length, element("head").textContent], ["1,000.00", 0, "Deposited"]);
  submit();
  await wait(100);
  assert.deepEqual(orders.map(({ buy, lots }) => [buy, lots]), [[false, 1250]]);
  // The page says so when a press comes while an order has no answer, or too soon after it, and only under that order.
  await wait(400);
  const EARLY = "Next press not sent: wait 0.4 s and for the answer";
  const detail = () => element("detail").textContent as string;
  submit();
  submit();
  assert.equal(detail(), EARLY);
  await wait(100);
  assert.deepEqual([orders.length, detail()], [2, EARLY]);
  await wait(400);
  submit();
  await wait(100);
  assert.equal(orders.length, 3);
  assert.match(detail(), /^From your press to the answer/);
  orders.length = 1;

  // The same for two offers taken back.
  const buttons: { ariaLabel: string; onclick(): void }[] = [], cancelled: bigint[] = [];
  const { createElement } = document;
  document.createElement = ((tag: string) => {
    const one = createElement(tag);
    if (tag === "button") buttons.push(one as never);
    return one;
  }) as never;
  const offers = t.mock.method(Trader.prototype, "orders", async () => ({ asks: [3n, 4n].map((id) => ({ id, price: 11_000n, lots: 100n })), bids: [] }) as never);
  let cancelTakes = 0;
  t.mock.method(Trader.prototype, "cancel", async (id: bigint) => {
    cancelled.push(id);
    await wait(cancelTakes);
  });
  for (const tick of ticks) tick();
  await wait(100);
  /** Of the two on the page, which makes new ones as offers change. */
  const cancel = (at: 0 | 1) => buttons.filter((one) => /^Cancel selling/.test(one.ariaLabel)).slice(-2)[at]!.onclick();
  cancel(0);
  cancel(1);
  await wait(100);
  assert.deepEqual([cancelled.length, detail()], [1, "Next press not sent: wait 0.4 s"]);
  await wait(400);
  cancel(1);
  await wait(100);
  assert.deepEqual([cancelled.length, detail()], [2, ""]);
  // A cancel that is answered before an order takes nothing from what is said of that.
  await wait(400);
  answersIn = 100;
  submit();
  submit();
  cancel(0);
  await wait(200);
  assert.deepEqual([orders.length, cancelled.length, detail()], [2, 3, EARLY]);
  // Nor does one say anything under an order that is on its way.
  await wait(400);
  [cancelTakes, answersIn] = [50, 200];
  cancel(0);
  cancel(1);
  submit();
  await wait(100);
  assert.deepEqual([orders.length, cancelled.length, detail()], [3, 4, ""]);
  // Each shows its own time, also when the next is pressed before its answer.
  await wait(500);
  cancelTakes = 600;
  cancel(0);
  await wait(450);
  cancel(1);
  await wait(200);
  assert.equal(cancelled.length, 6);
  assert.ok(parseInt(element("head").textContent as string) >= 590, element("head").textContent as string);
  await wait(500);
  // An order that takes an own offer back asks for the offers after its answer. The next is pressed meanwhile, and still has none when the
  // first is through: another press sends nothing.
  let offersTake = 0;
  offers.mock.mockImplementation(async () => {
    await wait(offersTake);
    return { asks: [], bids: [{ id: 5n, price: 11_000n, lots: 100n }] } as never;
  });
  for (const tick of ticks) tick();
  await wait(100);
  [orders.length, answersIn, offersTake] = [0, 0, 700];
  submit();
  await wait(450);
  [answersIn, offersTake] = [900, 0];
  submit();
  await wait(500);
  submit();
  assert.deepEqual([orders.length, detail()], [2, EARLY]);
  await wait(900);
  [orders.length, answersIn] = [1, 0];
  offers.mock.restore();
  document.createElement = createElement;
  for (const tick of ticks) tick();
  await wait(100);

  // One that was approved and never sent, and that Stellar takes no more.
  made.flyby.deposit = async (...given) => {
    given[4]!.set("signed");
    throw new Error("the page is gone");
  };
  press("deposit");
  await wait(100);
  made.flyby.deposit = async (from, _token, _to, _amount, kept) => {
    kept!.set();
    kept!.anew!();
    await (from as sdk.StellarSigner).signTransaction("", {});
    throw new Error("nobody is asked again");
  };
  await trade(15);
  assert.deepEqual([off(), element("head").textContent, element("notice").textContent], [false, "Not finished", "The deposit you approved wasn't sent in time, so nothing was taken. You can add it again under \"Your money\"."]);
  made.flyby.deposit = held;

  // The same for one who has dollars left, and can trade with those meanwhile.
  press("deposit");
  await wait(100);
  [made.balances[XLM], made.balances[DOLLAR]] = [0n, 5n * sdk.TOKEN];
  await trade(13);
  assert.deepEqual([shown(), off()], [["0.00", "5.00", "$5.00"], true]);
  lands();
  await wait(200);
  assert.deepEqual([shown(), off(), isKept(), gifts.length], [["1,000.00", "5.00", "$105.00"], false, false, 0]);

  // One that Stellar has and the session doesn't yet is gone on with, and is one line in the list.
  let lines = 0;
  Object.assign(element("log"), { prepend: () => void lines++ });
  made.flyby.deposit = async (...given) => (given[4]!.set("signed"), "hash");
  let isHere = false;
  Object.assign(FlybyPort.v0_1.nextArrival, { view: async () => {
    if (!isHere) throw new Error("The deposit has not arrived");
    return { value: 6n, stateBlockHeight: 1n };
  } });
  press("deposit");
  await wait(100);
  assert.deepEqual([lines, isKept()], [1, true]);
  isHere = true;
  window.dispatchEvent(new Event("focus"));
  await wait(100);
  assert.deepEqual([lines, isKept()], [1, false]);

  // The money is here, and the exchange is only being let take it.
  let allows = () => {};
  let allowed = 0n;
  t.mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: allowed }) as never);
  made.flyby.approve = (async () => { await new Promise<void>((done) => (allows = done)); allowed = 10n ** 20n; }) as never;
  await trade(16);
  press("higher");
  element("amount").value = "10";
  submit();
  await wait(100);
  assert.deepEqual([element("head").textContent, element("notice").textContent], ["One moment", "Letting the exchange take what you trade."]);
  allows();
  await wait(200);
  assert.deepEqual([element("head").textContent, element("notice").textContent, orders.length], ["Ready to trade", "Press Buy to send your order.", 1]);
});

test("exchange: how many of the latest trades our market maker was in", async (t) => {
  begin();
  const [us, one, other] = [address(2), address(3), address(4)];
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", (() => undefined) as never);
  t.mock.method(exchange.v0_1.TradeEvent, "decode", ((e: { maker?: unknown }) => e.maker && { topics: { maker: e.maker, taker: other }, fields: { order: 1n, buy: true, price: 11_000n, lots: 100n } }) as never);
  await open("exchange", 21);
  follows.connected();
  await wait(100);
  let block = 1n;
  const says = (...makers: unknown[]) => {
    follows.take(makers.map((maker) => ({ block: block++, maker })));
    return element("share").textContent;
  };
  assert.equal(element("share").textContent, "No trades lately. New ones show here.");
  assert.equal(says(us), "Our market maker took part in this trade.");
  assert.equal(says(us), "Our market maker took part in both trades.");
  assert.equal(says(us), "Our market maker took part in all of the last 3 trades.");
  assert.equal(says(one), "Our market maker took part in 3 of the last 4 trades.");
  assert.equal(says(...Array(300).fill(us)), "Our market maker took part in all of the last 200 trades.");

  await open("exchange", 22);
  follows.connected();
  await wait(100);
  assert.equal(says(one), "Our market maker took no part in this trade.");
  assert.equal(says(one), "Our market maker took no part in the last 2 trades.");
});

test("exchange: friends' market makers are named as that, from when the list has them, and ours only where it was in it", async (t) => {
  const [us, one, other, friend, second] = [address(11), address(12), address(13), address(14), address(15)];
  // The page opens without waiting for the list, which is slow here at first.
  let comes1st = (_text: string) => {};
  [itsMaker, listed] = [toBase58(us), new Promise<string>((done) => (comes1st = done))];
  t.after(() => void ([itsMaker, listed] = [toBase58(address(2)), "[]"]));
  begin();
  let levels = [{ price: 11_000n, lots: 1000n }], asks: typeof levels = [];
  const lots = new Map([[toBase58(us), 300n], [toBase58(friend), 550n]]);
  t.mock.method(Exchange.v0_1.depth, "view", async () => ({ value: { bids: levels, asks } }) as never);
  t.mock.method(Exchange.v0_1.orders, "view", (async ({ args }: { args: { owner: Uint8Array } }) => {
    const its = ([level]: typeof levels) => [{ id: 1n, price: level?.price ?? 0n, lots: lots.get(toBase58(args.owner as never)) ?? 0n, until: 0n }].filter((o) => level && o.lots);
    return { value: { bids: its(levels.slice(-1)), asks: its(asks) } };
  }) as never);
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", (() => undefined) as never);
  t.mock.method(exchange.v0_1.TradeEvent, "decode", ((e: { maker?: unknown; taker?: unknown }) => e.maker && { topics: { maker: e.maker, taker: e.taker }, fields: { order: 1n, buy: true, price: 11_000n, lots: 100n } }) as never);
  const lists = async (text: string) => {
    listed = text;
    comes1st("[]");
    await wait(5);
    looks.splice(0).forEach((look) => look());
    await wait(20);
  };
  // The pages of the tests before go on, and write into the same place, so this one is told to read its book again and again.
  const comes = async (words: string) => {
    for (let times = 0; element("whose").textContent !== words; times++) {
      assert.ok(times < 200, `${words} Instead: ${element("whose").textContent}`);
      if (times % 20 === 0) for (const tick of ticks) tick();
      await wait(5);
    }
  };
  let rows: { title: string; who: string }[] = [];
  const drawn: { className?: string; title: string; ariaLabel: string }[] = [];
  /** What the marked rows of the book say, by hand and aloud. */
  const marks = () => drawn.filter((one) => one.className === "ours").map((one) => [one.title, one.ariaLabel.replace(/^.*? XLM|\. Use.*/g, "")]);
  const createElement = document.createElement;
  t.after(() => void (document.createElement = createElement));
  document.createElement = (() => (drawn.push(anything({ dataset: {}, append(this: Record<string, unknown>, ...parts: { textContent?: string; dataset: { player?: string } }[]) { this.who = parts[2]?.dataset.player ?? parts[2]?.textContent; } })), drawn.at(-1))) as never;
  // The pages from before look no more, or they would name the friend's offers too.
  looks.length = 0;
  await open("exchange", 23);
  Object.assign(element("trades"), { replaceChildren: (...items: typeof rows) => void (rows = items) });
  const newest = () => [rows[0]!.title.replace(/:.*/, ""), rows[0]!.who, element("share").textContent];
  let block = 1n;
  const says = (maker: unknown, taker: unknown) => (follows.take([{ block: block++, maker, taker }]), newest());
  follows.connected();
  await comes("Marked: our market maker's program, 30% of the offers at the best 8 prices on each side.");
  assert.deepEqual(says(friend, other), ["Between two traders", toBase58(other), "Our market maker took no part in this trade."]);

  // Of a list with mistakes the rest counts. The trades from before get their right name too.
  await lists(JSON.stringify(["GBIPIRW7FD663EJR32XM2D4YWT4LZFQ3IRLGPTYRCFRMCKWUED4XIL23", null, `${toBase58(friend)}\n`, ` ${toBase58(friend)}`, toBase58(us)]));
  const its = "A friend's market maker, running our program, took part in";
  assert.deepEqual(newest(), ["With a friend's market maker, running our program", toBase58(other), `${its} this trade.`]);
  for (const broken of ['["', "", "{}", "null", "<!doctype html>"]) {
    await lists(broken);
    assert.deepEqual(newest(), ["With a friend's market maker, running our program", toBase58(other), `${its} this trade.`], broken);
  }
  follows.connected();
  await comes("Marked: our market maker and a friend's, both running our program, 85% of the offers at the best 8 prices on each side.");
  // A price is marked once all that is on offer there is from these programs.
  assert.deepEqual(marks(), []);
  lots.set(toBase58(friend), 700n);
  follows.connected();
  await comes("Marked: our market maker and a friend's, both running our program, 100% of the offers at the best 8 prices on each side.");
  assert.deepEqual(marks(), [["Offered by our market maker and a friend's, both running our program", ", offered by our market maker and a friend's, both running our program"]]);
  lots.set(toBase58(friend), 1000n).delete(toBase58(us));
  follows.connected();
  await comes("Marked: a friend's market maker, running our program, 100% of the offers at the best 8 prices on each side.");
  assert.deepEqual(marks(), [["Offered by a friend's market maker, running our program", ", offered by a friend's market maker, running our program"]]);
  assert.deepEqual(says(one, friend), ["With a friend's market maker, running our program", toBase58(one), `${its} both trades.`]);
  assert.deepEqual(says(one, other), ["Between two traders", toBase58(other), `${its} 2 of the last 3 trades.`]);
  const both = "Our market maker and a friend's, both running our program, took part in";
  assert.deepEqual(says(us, other), ["With our market maker", toBase58(other), `${both} 3 of the last 4 trades.`]);
  for (const [maker, taker, n] of [[us, friend, 4], [friend, us, 5]] as const) {
    assert.deepEqual(says(maker, taker), ["Between our market maker and a friend's, both running our program", "Market maker", `${both} ${n} of the last ${n + 1} trades.`]);
  }
  await lists(JSON.stringify([friend, second].map(toBase58)));
  assert.deepEqual(says(friend, second), ["Between friends' market makers, running our program", "Market maker", "Our market maker and friends', all running our program, took part in 6 of the last 7 trades."]);

  // The line is about the eight best prices of the real book. A practice offer above them all changes nothing.
  levels = Array.from({ length: 8 }, (_, i) => ({ price: 11_000n - BigInt(i), lots: 1000n }));
  follows.connected();
  await comes("Marked: a friend's market maker, running our program, 12% of the offers at the best 8 prices on each side.");
  const practise = (price: number, lots: number, met: number) => sessionStorage.setItem("exchange-practice", JSON.stringify({ lots: 1000, dollars: 1000, offers: [{ buy: true, price, lots, met }] }));
  practise(11_500, 100, 0);
  t.after(() => sessionStorage.removeItem("exchange-practice"));
  // This page's list is slow too, and it waits with the trades from before, or they would get the wrong name first.
  listed = new Promise<string>((done) => (comes1st = done));
  made.flyby.client.getEvents = (async ({ filters }: { filters: unknown[] }) => ({ events: filters.includes("trades") ? [{ event: { maker: friend, taker: other }, blockHeight: 1n }] : [], nextCursor: null })) as never;
  t.mock.method(exchange.v0_1.TradeEvent, "filter", (() => "trades") as never);
  await open("exchange", 24);
  rows = [];
  Object.assign(element("trades"), { replaceChildren: (...items: typeof rows) => void (rows = items) });
  const known = new Set();
  Object.assign(element("whose"), { classList: { add: (name: string) => known.add(name), toggle: (name: string, on: boolean) => (on ? known.add(name) : known.delete(name)) } });
  follows.connected();
  await wait(50);
  assert.deepEqual(rows, []);
  comes1st(JSON.stringify([toBase58(friend)]));
  await wait(20);
  await comes("Marked: a friend's market maker, running our program, 12% of the offers at the best 8 prices on each side.");
  assert.deepEqual([newest(), [...known]], [["With a friend's market maker, running our program", toBase58(other), `${its} this trade.`], ["known"]]);
  levels.push({ price: 10_000n, lots: 1000n });
  follows.connected();
  await comes("None of the best offers are our market maker's.");
  assert.equal(known.size, 0);

  // Nor does one to buy at the price of an offer to sell, which it traded with, or one in an empty book.
  [levels, asks] = [[], [{ price: 11_010n, lots: 300n }]];
  lots.set(toBase58(friend), 300n);
  practise(11_010, 700, 300);
  await open("exchange", 25);
  follows.connected();
  await comes("Marked: a friend's market maker, running our program, 100% of the offers at the best 8 prices on each side.");
  asks = [];
  follows.connected();
  await comes("Nobody has an offer in the book now.");
});

test("exchange: what Stellar has is shown with its ledger and its age, which grows while Stellar doesn't answer", async (t) => {
  begin();
  // Only there does the page know somebody who shows Stellar's transactions.
  made.flyby.status.network = { ...made.flyby.status.network, passphrase: sdk.NETWORKS.testnet.passphrase };
  const now = t.mock.method(Date, "now", () => 1_000_000);
  const market = { at: 950n, trades: 3n, last_at: 940n, last: 1_143_000n, base_held: 0n, base_owed: 0n, quote_held: 0n, quote_owed: 0n } as NonNullable<stellar.Kept["market"]>;
  const asked: unknown[] = [];
  const first = { market, commit: { tx: "aa", ledger: 90, at: new Date() }, ledger: 99, at: 998_000 };
  const next = { ...first, market: { ...market, at: 1010n }, commit: undefined, ledger: 110, at: 1_029_000 };
  const answers = [undefined, first, { ...first, ledger: 103, at: 999_000 }, { ...first, ledger: 107, at: 999_000 }, undefined, next, { ...next, commit: { tx: "bb", ledger: 109, at: new Date() } }];
  record = async (_flyby, _home, shown) => {
    asked.push(shown);
    const [now] = answers.splice(0, 1);
    if (!now) throw new Error("busy");
    return now;
  };
  t.after(() => void (record = async () => { throw new Error("busy"); }));
  looks.length = 0;
  await open("exchange", 26);
  const drawn: { textContent: string; href?: string }[][] = [];
  Object.assign(element("saved"), { replaceChildren: (...items: (string | { textContent: string })[]) => {
    drawn.push(items.map((one) => (typeof one === "string" ? { textContent: one } : one)));
    element("saved").childNodes = drawn.at(-1);
  } });
  const parts = () => drawn.at(-1)!.map((one) => one.textContent);
  const look = async () => {
    looks.splice(0).forEach((one) => one());
    await wait(20);
  };
  await look();
  await look();
  assert.deepEqual(asked, [undefined, undefined, first]);
  assert.deepEqual([parts()[0], parts()[1], parts().slice(4).join("")], ["Saved ", "50 s ago", ", for other contracts to read. Read 1 s ago at ledger 103."]);
  // Somebody may be on one of its links, which stay while they lead to the same places.
  await look();
  await look();
  assert.deepEqual([parts()[5], drawn.length], ["1 s ago at ledger 107.", 1]);
  now.mock.mockImplementation(() => 1_030_000);
  for (const tick of ticks) tick();
  assert.deepEqual([parts()[1], parts()[5]], ["80 s ago", "31 s ago at ledger 107."]);

  // The next save has no link until its own transaction is known.
  const link = () => [parts()[1], drawn.at(-1)![1]!.href?.replace(/.*\//, "")];
  assert.deepEqual(link(), ["80 s ago", "aa"]);
  await look();
  assert.deepEqual(link(), ["20 s ago", undefined]);
  await look();
  assert.deepEqual(link(), ["20 s ago", "bb"]);
});

test("exchange: a press does what its button said, also when somebody signs in or out in another tab meanwhile", async (t) => {
  // Whoever opened it above, who is signed out now.
  const { "flyby-signed-in": who, ...keys } = kept.get("exchange") as Record<string, string>;
  Object.assign(localStorage, keys);
  begin();
  const price = BigInt(Math.round(10_000 / fromFeed(1)));
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", ((e: { isPrice?: boolean }) => e.isPrice && { fields: { at: BigInt(Date.now()) * 1_000_000n, price } }) as never);
  for (const one of [Exchange.v0_1.depth, Exchange.v0_1.orders]) t.mock.method(one, "view", async () => ({ value: { bids: [], asks: [] } }) as never);
  const reload = t.mock.method(location, "reload");
  const placed = t.mock.method(Trader.prototype, "place", async (order: NewOrder) => ({ order: 1n, traded: 0n, quote: 0n, open: BigInt(order.lots), block: 1n }) as never);
  const buttons: { ariaLabel: string; onclick(): void }[] = [];
  const { createElement } = document;
  t.after(() => (document.createElement = createElement));
  document.createElement = ((tag: string) => {
    const one = createElement(tag);
    if (tag === "button") buttons.push(one as never);
    return one;
  }) as never;
  const practised = () => sessionStorage.getItem("exchange-practice")!;
  const isOff = () => element("send").ariaDisabled === "true";
  const write = () => {
    press("higher");
    element("amount").value = "10";
    (element("amount").oninput as () => void)();
  };

  made.balances[XLM] = made.balances[DOLLAR] = 1000n * sdk.TOKEN;
  await trade(31);
  write();
  assert.match(element("send").textContent as string, /^Practice: buy 10 XLM at/);
  for (let i = 0; i < 2; i++) {
    submit();
    await wait(420);
  }
  assert.deepEqual([JSON.parse(practised()).offers.length, placed.mock.callCount()], [2, 0]);
  // The second half of a double click doesn't take back the offer that has moved up.
  for (let i = 0; i < 2; i++) buttons.findLast((one) => /^Cancel buying/.test(one.ariaLabel))!.onclick();
  const before = practised();
  assert.equal(JSON.parse(before).offers.length, 1);

  // They sign in, and the session takes its time to say what they have.
  const { balance } = made.flyby;
  let answers = () => {};
  const slow = new Promise<void>((done) => (answers = done));
  made.flyby.balance = (...asked) => slow.then(() => balance(...asked));
  localStorage.setItem("flyby-signed-in", who!);
  window.dispatchEvent(new Event("focus"));
  for (const pause of [0, 100]) {
    assert.match(element("send").textContent as string, /^Buy 10 XLM at/);
    assert.deepEqual([isOff(), element("practising").hidden, reload.mock.callCount()], [true, true, 0]);
    submit();
    await wait(pause);
  }
  assert.equal(placed.mock.callCount(), 0);
  (element("send").onpointerdown as () => void)();
  answers();
  await wait(100);
  assert.deepEqual([isOff(), shown()[0], placed.mock.callCount()], [false, "1,000.00", 0]);
  // A press that began before that isn't one of the button as it is now.
  submit();
  assert.equal(placed.mock.callCount(), 0);
  submit();
  await wait(100);
  assert.deepEqual([placed.mock.callCount(), practised()], [1, before]);

  // They sign out again, which starts the page over.
  localStorage.removeItem("flyby-signed-in");
  window.dispatchEvent(new Event("focus"));
  assert.equal(reload.mock.callCount(), 1);
  await trade(32);
  write();
  assert.match(element("send").textContent as string, /^Practice: buy 10 XLM at/);
  submit();
  await wait(100);
  assert.deepEqual([JSON.parse(practised()).offers.length, placed.mock.callCount()], [2, 1]);

  // One that is gone before the list shows it can't be cancelled, and the page doesn't say so.
  const gone = buttons.findLast((one) => /^Cancel buying/.test(one.ariaLabel))!;
  await wait(420);
  gone.onclick();
  assert.match(element("notice").textContent as string, /^Cancelled/);
  await wait(420);
  element("notice").textContent = "It traded.";
  gone.onclick();
  assert.deepEqual([element("notice").textContent, JSON.parse(practised()).offers.length], ["It traded.", 1]);

  // The session says nothing more of its book. After four seconds nothing trades with what is left of it.
  await wait(420);
  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  for (const tick of ticks) tick();
  await wait(100);
  for (const one of [Exchange.v0_1.depth, Exchange.v0_1.orders]) t.mock.method(one, "view", () => new Promise(() => {}));
  now += 4001;
  const old = practised();
  submit();
  assert.deepEqual([practised(), (element("notice").textContent as string).slice(0, 34)], [old, "The order book isn't up to date ri"]);
  now -= 1;
  submit();
  assert.equal(JSON.parse(practised()).offers.length, 2);
});

test("exchange: whoever signs in to trade with test money finds what they typed, and nothing of it is sent", async (t) => {
  const { "flyby-signed-in": who, ...keys } = kept.get("exchange") as Record<string, string>;
  sessionStorage.removeItem("exchange-practice");
  Object.assign(localStorage, keys);
  begin();
  made.balances[XLM] = made.balances[DOLLAR] = 1000n * sdk.TOKEN;
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", ((e: { isPrice?: boolean }) => e.isPrice && { fields: { at: BigInt(Date.now()) * 1_000_000n, price: BigInt(Math.round(10_000 / fromFeed(1))) } }) as never);
  for (const one of [Exchange.v0_1.depth, Exchange.v0_1.orders]) t.mock.method(one, "view", async () => ({ value: { bids: [], asks: [] } }) as never);
  const placed = t.mock.method(Trader.prototype, "place", async () => assert.fail("sent"));
  const wanted: unknown[] = [];
  // The dialog has tests of its own.
  t.mock.module("./signin.ts", { namedExports: { ...signin, startSignIn: (options: signin.SignInOptions) => {
    const real = signin.startSignIn(options);
    return Object.create(real, { need: { value: async (order: string) => {
      wanted.push(JSON.parse(order));
      localStorage.setItem("flyby-signed-in", who!);
      window.dispatchEvent(new Event("focus"));
      return real.who;
    } } });
  } } });
  await trade(33);
  press("higher");
  element("amount").value = "10";
  (element("amount").oninput as () => void)();
  press("real");
  await wait(200);
  assert.deepEqual([element("head").textContent, element("notice").textContent], ["Ready to trade", "Press Buy to send your order."]);
  assert.match(element("send").textContent as string, /^Buy 10 XLM at/);
  assert.deepEqual([wanted.length, placed.mock.callCount(), sessionStorage.getItem("exchange-practice")], [1, 0, null]);
});
