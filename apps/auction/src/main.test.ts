import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import "../../errors.ts";
import { Told } from "../../money.ts";
import { buttonsOf } from "../../pretend.buttons.ts";

const player = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  className = "";
  value = "";
  hidden = false;
  inert = false;
  href = "";
  disabled = false;
  ariaDisabled = "false";
  dataset = {};
  children: Part[] = [];
  up?: Part;
  style = { setProperty() {} };
  classList = { toggle() {}, add() {}, remove() {} };
  press?: (e: object) => Promise<void>;
  type?: Part["press"];
  addEventListener(kind: string, heard: Part["press"]) {
    if (kind === "click") this.press = heard;
    if (kind === "input") this.type = heard;
  }
  checkVisibility = () => true;
  append(...inside: unknown[]) {
    // A lot in the list.
    if (typeof inside[0] === "string") this.textContent = inside[0];
    for (const one of inside) if (one instanceof Part) this.children.push(Object.assign(one, { up: this }));
  }
  get lastChild() { return this.children.at(-1) ?? new Part(); }
  remove() { this.up!.children = this.up!.children.filter((one) => one !== this); }
  querySelector = () => new Part();
  replaceChildren() {}
  setAttribute() {}
  removeAttribute() {}
  hidePopover() {}
  scrollIntoView() {}
  focus() {}
  contains = () => false;
}
const parts = new Map<string, Part>();
const part = (name: string) => parts.get(name) ?? parts.set(name, new Part()).get(name)!;
const made: Part[] = [];
const ticks: (() => void)[] = [];
let again = async () => {};
/** What the page does on its own: when it is shown again, on news from the session, and at a time it set. */
const on: Record<string, (e: object) => void> = {};
let news = (_: object[]) => false;
/** The same for every page that was opened, each with a clock of its own. */
const pages: (typeof news)[] = [];
let alarm: { run: () => void; ms: number } | undefined;
Object.assign(globalThis, {
  document: {
    title: "", hidden: false, body: new Part(), activeElement: null, addEventListener: (kind: string, heard: () => void) => { on[kind] = heard; },
    getElementById: (id: string) => part(`#${id}`),
    querySelector: part,
    querySelectorAll: (of: string) => (of.startsWith("button[id]") ? buttonsOf("auction").map((id) => Object.assign(part(`#${id}`), { id })) : []),
    createElement: () => (made.push(new Part()), made.at(-1)),
  },
  location: { hash: "" }, history: { replaceState() {} }, addEventListener() {}, setInterval: (tick: () => void) => void ticks.push(tick),
  setTimeout: (run: () => void, ms: number) => { alarm = { run, ms }; }, clearTimeout() {},
});

const at = (inMs: number) => BigInt(Date.now() + inMs) * 1_000_000n;
const lots = [1n, 2n].map((id) => ({ id, auction: id + 10n, operator: 1, over: false, title: `Lot ${id}`, least: TOKEN / 2n, top: 50n * TOKEN, price: 0n, seller: id === 1n ? "HOUSE" : "GOTHER" }));
const app = "11111111111111111111111111111111";
globalThis.fetch = (async () => ({ json: async () => ({ app, seller: "HOUSE", bots: [] }) })) as never;
const sales: Record<string, { ends: bigint; closes: bigint; over: boolean; best?: object; is_off?: boolean }> = {};
/** This player's bid in each while it is sealed, and all of them. */
const mine: Record<string, object> = {};
const others: Record<string, { address?: string; name: string; isMine: boolean; amount?: bigint; isBack?: boolean; kept?: bigint }[]> = {};
/** What this browser keeps of the bid. */
let secret: { amount: bigint } | undefined;
/** Our program that opens the bids, if it is there. */
let reader: object | undefined = {};
/** Holds up the reads of the session. */
let slow: Promise<void> | undefined;
let funded = false;
/** Lets the money, or the session's answer, arrive. */
let arrive = () => {};
const arrival = () => new Promise<void>((done) => { arrive = done; });
const bids: unknown[][] = [];
const tended: bigint[] = [];
/** When there is something to do for a lot again. */
let dueAt = at(-1000);
let stuck: bigint | undefined;
let refusal: string | undefined;
/** The lot that takes no more bids. */
let full: bigint | undefined;
/** The lots are this player's own. */
let sells = false;
/** Holds up a bid. */
let sending: Promise<void> | undefined;
/** What was read, as the answers came or the questions went out. */
const order: string[] = [];
/** The lots whose end the player has seen. */
const seen = new Set<bigint>();
mock.module("./bidder.ts", { namedExports: {
  LEAST: TOKEN, FORFEIT: 10n, START: 100, MOST_BIDS: 150, NAME: "auction", opensAlone: (reader?: object) => !!reader,
  Bidder: class {
    lots = async () => ({ lots, more: false });
    address = player(2);
    look = async (auction: bigint) => {
      const found = { sale: sales[String(auction)], bid: mine[String(auction)], reader };
      await slow;
      order.push("sale");
      return found;
    };
    bids = async (auction: bigint) => (order.push("bids"), others[String(auction)] ?? []);
    secret = async () => secret;
    isFull = async (auction: bigint) => auction === full;
    balance = async () => (funded ? 100n * TOKEN : 0n);
    approved = async () => funded;
    isSeller = () => sells;
    cancel = async () => {};
    has = () => true;
    hasSeen = (id: bigint) => seen.has(id);
    see = (id: bigint) => void seen.add(id);
    tend = async (auction: bigint) => {
      tended.push(auction);
      if (auction === stuck) return new Promise<bigint>(() => {});
      return dueAt;
    };
    sell = async () => { throw new Error("sent"); };
    bid = async (...args: unknown[]) => {
      if (refusal) throw new Error(refusal);
      await sending;
      bids.push(args);
    };
  },
} });
/** How the money was asked for, and by what. */
const asked: string[] = [];
let bringing: Promise<void> | undefined;
const bring = (how: string) => async () => {
  asked.push(how);
  await (bringing ??= arrival().then(() => { funded = true; }).finally(() => { bringing = undefined; }));
};
class NotSignedIn extends Error {}
const signIn = { who: {} as object | undefined, need: async () => { asked.push("to sign in"); throw new NotSignedIn(); }, wanted: () => undefined, onChange() {}, money: bring("by itself"), moneyAgain: bring("pressed") };
mock.module("../../signin.ts", { namedExports: { startSignIn: () => signIn, NotSignedIn, pageOf: (address: string) => `see ${address}` } });
mock.module("../../panel.ts", { namedExports: { startMoney: () => ({ open: async () => {}, sure: (why: string) => sure(why) }) } });
mock.module("../../trust.ts", { namedExports: { CONFIRM: "Confirm it", payable: async () => {} } });
/** Asks whether the account is theirs. */
let sure = async (_: string) => {};
/** An account that somebody else can use, too. */
let refused: string | undefined;
mock.module("../../passkey.ts", { namedExports: { notRefused: (address?: string) => { if (address && address === refused) throw new Told("Somebody else may be able to spend from it."); } } });
mock.module("../../join.ts", { namedExports: { join: async () => ({
  contracts: { app, home: "CHOME" },
  flyby: {
    status: { operator: 1, network: { passphrase: "Test" }, feeds: [{ engine: app }], tokens: [{ stellar: "XLM" }] },
    watch: ({ read, show, take }: { read: () => Promise<unknown>; show: (now: unknown) => void; take: typeof news }) => {
      news = take;
      pages.push(take);
      return { again: (again = async () => show(await read())) };
    },
  },
}) } });

const open = (over = false) => ({ ends: at(60_000), closes: at(75_000), over });
const settled = async () => { for (let i = 0; i < 20; i++) await turn(); };
const press = (one: Part) => one.press!({ preventDefault() {} });
/** Presses a lot in the list, where the newest are drawn last. */
async function choose(title: string) {
  await press(made.findLast((one) => one.textContent === title)!);
  await settled();
}
// The player left before the end of the older one.
const best = { bidder: player(2), amount: 36n * TOKEN };
Object.assign(sales, { 11: { ...open(true), ends: at(-3_600_000), best }, 12: open() });
others["11"] = [{ name: "You", isMine: true, amount: 36n * TOKEN }];
await import("./main.ts");
await settled();

test("the page brings the first money by itself, and only a press asks for more", async () => {
  assert.deepEqual(asked, ["by itself"]);
  arrive();
  await settled();
  funded = false;
  await again();
  assert.deepEqual(asked.splice(0), ["by itself"]);
  const pressed = press(part("#start"));
  await settled();
  assert.deepEqual(asked.splice(0), ["pressed"]);
  arrive();
  await pressed;
  funded = false;
  await again();
});

test("whoever left before the end comes back to what they won, what it costs and what comes back", async () => {
  assert.deepEqual([part("#title").textContent, part("#clock").textContent], ["Lot 1", "You won"]);
  assert.equal(part("#phase").textContent, "Lot 1 is yours. You pay 36 XLM, and 14 came back.");
  assert.equal(part("#seller").hidden, false);
  // It ended more than ten minutes ago, and comes first until they have seen it.
  assert.deepEqual([...seen], [1n]);
  delete others["11"];
  sales["11"] = open();
});

test("what was read about one lot is not shown for another, though they have the same number on two sessions", async () => {
  let go = () => {};
  slow = new Promise((done) => { go = done; });
  others["11"] = [{ name: "a9Qx", isMine: false }];
  Object.assign(lots[1]!, { operator: 2, auction: 11n });
  await choose("Lot 1");
  const reading = choose("Lot 2");
  slow = undefined;
  go();
  await reading;
  assert.equal(part("#phase").textContent, "This sale was on an earlier session, so you can't bid on it here.");
  assert.equal(part("#bids").children.length, 0);
  Object.assign(lots[1]!, { operator: 1, auction: 12n });
  delete others["11"];
  assert.equal(part("#seller").hidden, true);
});

test("a first bid goes to the lot it was pressed on, whichever is chosen while the money is on its way", async () => {
  await choose("Lot 1");
  part("#amount").value = "10";
  const bidding = press(part("#bid"));
  await settled();
  await choose("Lot 2");
  part("#amount").value = "99";
  arrive();
  await bidding;
  assert.deepEqual(bids, [[{ id: 1n, auction: 11n }, 10n * TOKEN]]);
  assert.equal(part("#notice").textContent, "Your bid on Lot 1 is sealed.");
});

test("nobody bids with a refused account, as what they win would go there", async () => {
  await choose("Lot 1");
  part("#amount").value = "10";
  [bids.length, refused, signIn.who] = [0, "CREFUSED", { address: "CREFUSED" }];
  await press(part("#bid"));
  [refused, signIn.who] = [undefined, {}];
  assert.deepEqual([bids, part("#notice").textContent], [[], "Somebody else may be able to spend from it."]);
});

test("nobody bids with a passkey's account that isn't theirs, also if this app knows it", async () => {
  await choose("Lot 1");
  part("#amount").value = "10";
  // The panel asks nothing about an account that the app knows.
  let asks = "";
  [bids.length, signIn.who] = [0, { address: "CNEW", seenLately: async (asked: () => void) => {
    asked();
    asks = part("#notice").textContent;
    throw new Told("Somebody else may be able to spend from it.");
  } }];
  await press(part("#bid"));
  signIn.who = {};
  assert.deepEqual([bids, asks, part("#notice").textContent], [[], "Confirm it.", "Somebody else may be able to spend from it."]);
});

test("nobody bids for an account that they didn't say is theirs, or that was refused while they were asked", async (t) => {
  await choose("Lot 1");
  part("#amount").value = "10";
  bids.length = 0;
  const was = sure;
  t.after(() => { sure = was; signIn.who = {}; });
  let asks = "";
  sure = async (why) => { asks = why; throw new Told("Nothing was sent, as you didn't say that it's your account."); };
  signIn.who = { address: "CNEW" };
  await press(part("#bid"));
  assert.deepEqual([bids, asks, part("#notice").textContent], [[], "If you win, the lot goes to this account on Stellar.", "Nothing was sent, as you didn't say that it's your account."]);
  // Refused by another app while the question stood.
  sure = async () => { refused = "CNEW"; };
  await press(part("#bid"));
  refused = undefined;
  assert.deepEqual([bids, part("#notice").textContent], [[], "Somebody else may be able to spend from it."]);
  sure = was;
  await press(part("#bid"));
  assert.equal(bids.length, 1);
});

test("a first bid isn't sealed if the account was refused while its money came", async () => {
  [funded, bids.length, signIn.who] = [false, 0, { address: "CREFUSED" }];
  part("#amount").value = "10";
  await choose("Lot 1");
  const bidding = press(part("#bid"));
  await settled();
  refused = "CREFUSED";
  arrive();
  await bidding;
  await settled();
  [refused, signIn.who] = [undefined, {}];
  assert.deepEqual([bids, part("#notice").textContent], [[], "Somebody else may be able to spend from it."]);
});

test("a first bid that comes too late is offered to the next lot, for no more than that one takes", async () => {
  [funded, bids.length] = [false, 0];
  part("#amount").value = "10";
  await choose("Lot 1");
  const bidding = press(part("#bid"));
  await settled();
  sales["11"] = { ...open(), ends: at(-1000) };
  Object.assign(lots[1]!, { top: 8n * TOKEN });
  full = 12n;
  arrive();
  await bidding;
  await settled();
  assert.deepEqual(bids, []);
  assert.match(part("#notice").textContent, /Bidding on Lot 1 closed before your bid was in/);
  await again();
  assert.doesNotMatch(part("#next").textContent, /Lot 2/, "that one takes no more");
  full = undefined;
  await again();
  assert.equal(part("#next").hidden, false);
  assert.match(part("#next").textContent, /^Seal 8 XLM on Lot 2, \d+ s left$/);
  await press(part("#next"));
  assert.deepEqual(bids, [[{ id: 2n, auction: 12n }, 8n * TOKEN]]);
  assert.equal(part("#title").textContent, "Lot 2");
  Object.assign(lots[1]!, { top: 50n * TOKEN });
});

test("a bid that the session takes for too late is offered to the next lot as well", async () => {
  [sales["11"], refusal, bids.length] = [open(), "The auction refused it: WrongTime", 0];
  await choose("Lot 1");
  part("#amount").value = "10";
  await press(part("#bid"));
  refusal = undefined;
  assert.match(part("#notice").textContent, /Bidding on Lot 1 closed before your bid was in/);
  await again();
  await press(part("#next"));
  assert.deepEqual(bids, [[{ id: 2n, auction: 12n }, 10n * TOKEN]]);
});

test("what cannot work is said in plain words, and nothing is sent", async () => {
  [sales["11"], bids.length] = [open(), 0];
  await choose("Lot 1");
  for (const [amount, answer] of [["900", "Bids here go up to 50 XLM."], ["0.4", "Bids here start at 0.5 XLM."], ["", "Enter an amount above zero."], ["-3", "Enter an amount above zero."]] as const) {
    part("#amount").value = amount;
    await press(part("#bid"));
    assert.equal(part("#notice").textContent, answer);
  }
  Object.assign(lots[0]!, { top: 200n * TOKEN });
  part("#amount").value = "5";
  await press(part("#bid"));
  assert.equal(part("#notice").textContent, "Every bidder sets the top price of 200 XLM aside, and you have 100. Pick one with a lower top price.");
  Object.assign(lots[0]!, { top: 50n * TOKEN });
  for (const [what, price, answer, lowest = "0.5"] of [[" ", "10", "Say what it is first."], ["A kite", "0.5", "The top price has to be 1 XLM or more."], ["A kite", "10", "Enter an amount above zero.", "0"], ["A kite", "10", "The lowest price can't be above the top price.", "10.01"], ["🪁".repeat(21), "10", "That name is too long."]] as const) {
    part("#what").value = what;
    part("#lowest-price").value = lowest;
    part("#price").value = price;
    await press(part("#sell"));
    assert.equal(part("#notice").textContent, answer);
  }
  assert.deepEqual(bids, []);
});

test("the bids are turned over one after the other, the lowest first, and only then is there a winner", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  sales["11"] = open();
  others["11"] = [{ address: toBase58(player(5)), name: "a9Qx", isMine: false }, { name: "You", isMine: true }, { name: "Bn4k", isMine: false }];
  await choose("Lot 1");
  await again();
  const shown = () => (ticks.forEach((tick) => tick()), part("#clock").textContent);
  assert.match(shown(), /^(1:00|0:59)/);
  const amounts = [31n, 12n, 7n];
  others["11"] = others["11"]!.map((bid, i) => ({ ...bid, amount: amounts[i]! * TOKEN }));
  sales["11"] = { ...open(true), ends: at(0), best: { bidder: player(5), amount: 31n * TOKEN } };
  await again();
  const seen = [shown()];
  for (now = 0; now <= 2000; now += 50) if (shown() !== seen.at(-1)) seen.push(shown());
  assert.deepEqual(seen, ["0:00.0", "7 XLM", "12 XLM", "31 XLM"]);
  assert.deepEqual(part("#bids").children.map(({ className }) => className), ["shown best", "mine shown", "shown"]);
  assert.equal(part("#phase").textContent, "Sold to the highest bid.");
  assert.equal(part("#mine").textContent, "You bid 12 XLM. The 50 XLM you set aside is back.");
});

test("an amount that is none, on a lot that closes meanwhile, leaves every button working", async () => {
  [sales["11"], sales["12"], bids.length] = [open(), open(), 0];
  await choose("Lot 1");
  part("#amount").value = "3,5 XLM";
  sales["11"] = { ...open(), ends: at(-1000) };
  await press(part("#bid"));
  ticks.forEach((tick) => tick());
  await choose("Lot 2");
  part("#amount").value = "3,5";
  await press(part("#bid"));
  assert.deepEqual(bids, [[{ id: 2n, auction: 12n }, 35_000_000n]]);
});

test("a bid that came too late goes to the next lot to the last place", async () => {
  [sales["11"], bids.length] = [{ ...open(), ends: at(-1000) }, 0];
  await choose("Lot 1");
  sales["11"] = open();
  await again();
  sales["11"] = { ...open(), ends: at(-1000) };
  part("#amount").value = "1,23";
  await press(part("#bid"));
  part("#amount").value = "7";
  await again();
  await press(part("#next"));
  assert.deepEqual(bids, [[{ id: 2n, auction: 12n }, 12_300_000n]]);
});

test("nobody bids or asks for more than they are shown", async () => {
  [sales["11"], sales["12"], bids.length] = [open(), open(), 0];
  await choose("Lot 1");
  for (const [text, why] of [["4.999", /two decimal places/], ["1.2345678", /two decimal places/], ["0.005", /two decimal places/], ["1,000", /without a comma/]] as const) {
    part("#amount").value = text;
    await press(part("#bid"));
    assert.match(part("#notice").textContent, why, text);
    Object.assign(part("#what"), { value: "A postcard" });
    part("#lowest-price").value = "1";
    part("#price").value = text;
    await press(part("#sell"));
    assert.match(part("#notice").textContent, why, text);
  }
  assert.deepEqual(bids, []);
  // A top price that this page would not take, from somewhere else.
  sales["11"] = { ...open(), ends: at(-1000) };
  Object.assign(lots[1]!, { top: 49_999_999n });
  part("#amount").value = "10";
  await press(part("#bid"));
  await again();
  await press(part("#next"));
  assert.deepEqual(bids, [[{ id: 2n, auction: 12n }, 49_900_000n]]);
  Object.assign(lots[1]!, { top: 50n * TOKEN });
});

test("what is filled in first can be bid as it is", async () => {
  for (const [least, amount] of [[TOKEN, "1000"], [1500n * TOKEN, "1500"]] as const) {
    Object.assign(lots[1]!, { least, top: 2000n * TOKEN });
    await choose("Lot 1");
    part("#amount").value = "";
    await choose("Lot 2");
    assert.equal(part("#amount").value, amount);
  }
  Object.assign(lots[1]!, { least: TOKEN / 2n });
  Object.assign(lots[1]!, { top: 50n * TOKEN });
});

test("a player is told to stay unless our program is there, and what became of a bid that nobody opened", async () => {
  sales["11"] = open();
  mine["11"] = { seal: 1 };
  await choose("Lot 1");
  assert.match(part("#mine").textContent, /It opens by itself, even if you leave/);
  reader = undefined;
  await again();
  assert.match(part("#mine").textContent, /^You sealed a bid in another browser, and only that one can open it now/);
  secret = { amount: 7n * TOKEN };
  await again();
  assert.equal(part("#mine").textContent, "You sealed 7 XLM. Keep this page open and in front: it has to open your bid.");
  // Until it did.
  Object.assign(sales["11"]!, { ends: at(-1000), closes: at(14_000) });
  await again();
  assert.match(part("#mine").textContent, /Keep this page open/);
  reader = {};
  await again();
  assert.equal(part("#mine").textContent, "");
  reader = undefined;
  const sealed = mine["11"];
  delete mine["11"];
  others["11"] = [{ name: "You", isMine: true, amount: 7n * TOKEN }];
  await again();
  assert.equal(part("#mine").textContent, "");
  [mine["11"], others["11"]] = [sealed!, []];
  secret = undefined;
  delete mine["11"];
  sales["11"] = { ...open(true), ends: at(-1000) };
  others["11"] = [{ name: "You", isMine: true, isBack: true }];
  await again();
  assert.equal(part("#mine").textContent, "Your bid wasn't opened. The 50 XLM you set aside is back.");
  others["11"] = [{ name: "You", isMine: true, isBack: true, kept: TOKEN / 20n }];
  await again();
  assert.equal(part("#mine").textContent, "Our program found no real bid in yours, so the seller keeps 0.05 XLM. The other 49.95 XLM you set aside are back.");
  // Too long ago to look up what became of it.
  others["11"] = [{ name: "You", isMine: true }];
  await again();
  assert.equal(part("#mine").textContent, "The 50 XLM you set aside is back.");
  assert.equal(part("#phase").textContent, "No bid was opened. The bids are from too long ago for this session to show.");
  reader = {};
  delete others["11"];
});

test("a bid is only said to be sealed once the session has it", async () => {
  [sales["11"], secret, bids.length] = [open(), undefined, 0];
  await choose("Lot 1");
  part("#amount").value = "7";
  let go = () => {};
  sending = new Promise((done) => { go = done; });
  const pressed = press(part("#bid"));
  await settled();
  assert.deepEqual([part("#mine").textContent, part("#notice").textContent], ["Sealing your bid. Stay a moment.", ""]);
  [mine["11"], secret] = [{ at: at(0) }, { amount: 7n * TOKEN }];
  go();
  await pressed;
  assert.equal(part("#mine").textContent, "You sealed 7 XLM. It opens by itself, even if you leave.");
  [sending, secret] = [undefined, undefined];
  delete mine["11"];
});

test("what was typed wrong is said before anybody has to sign in", async () => {
  sales["11"] = open();
  await choose("Lot 1");
  signIn.who = undefined;
  asked.length = 0;
  const click = async (id: string) => {
    on.click!({ target: { closest: () => Object.assign(part(`#${id}`), { id, ariaDisabled: "false" }) }, stopPropagation() {}, preventDefault() {} });
    await settled();
    return part("#notice").textContent;
  };
  part("#amount").value = "99";
  assert.equal(await click("bid"), "Bids here go up to 50 XLM.");
  part("#what").value = "";
  assert.equal(await click("sell"), "Say what it is first.");
  assert.deepEqual(asked, []);
  /** Types something, and gives what the page says then. */
  const type = (id: string, value: string) => {
    part(`#${id}`).value = value;
    part(`#${id}`).type!({});
    return part("#notice").textContent;
  };
  assert.equal(type("what", "A jar"), "");
  part("#amount").value = "abc";
  assert.equal(await click("bid"), "Enter an amount above zero.");
  // It is about the bid, so it goes with it, and nothing else does.
  assert.equal(type("amount", "9"), "");
  part("#notice").textContent = "Sealing your bid";
  assert.equal(type("amount", "9.3"), "Sealing your bid");
  await click("bid");
  assert.deepEqual(asked.splice(0), ["to sign in"]);
  signIn.who = {};
});

test("a finished lot links to its contract on Stellar, once Stellar has the result", async () => {
  sales["11"] = open(true);
  await choose("Lot 1");
  assert.deepEqual([part("#record").hidden, part("#record").href, part("#contract").href], [true, "see CHOME", "see CHOME"]);
  lots[0]!.over = true;
  await again();
  assert.deepEqual([part("#record").hidden, part("#record").textContent], [false, "Lot 1 in the contract on Stellar"]);
  lots[0]!.over = false;
  sales["11"] = open();
  await again();
  assert.equal(part("#record").hidden, true);
});

test("a lot that is full says so, and the bid can go to the next", async () => {
  [sales["11"], refusal, bids.length] = [open(), "The auction refused it: Full", 0];
  await choose("Lot 1");
  part("#amount").value = "10";
  await press(part("#bid"));
  refusal = undefined;
  assert.equal(part("#notice").textContent, "Lot 1 has as many bids as it can take.");
  await again();
  await press(part("#next"));
  assert.deepEqual(bids, [[{ id: 2n, auction: 12n }, 10n * TOKEN]]);
});

test("a full lot takes no press, and another one is offered at once", async () => {
  [sales["11"], others["11"]] = [open(), Array.from({ length: 150 }, (_, i) => ({ name: `a${i}`, isMine: false }))];
  await choose("Lot 1");
  assert.deepEqual([part("#bid").hidden, part("#phase").textContent], [true, "It has as many bids as it can take."]);
  assert.match(part("#next").textContent, /Lot 2/);
  // Whoever is in it sees it like any other.
  mine["11"] = { at: 1n };
  await again();
  assert.match(part("#phase").textContent, /^Other bidders can't see your bid/);
  delete mine["11"];
  others["11"] = [];
});

test("whoever signs in for a bid while the lot fills up hears that it is full, and one that ended closed", async (t) => {
  for (const [ends, says] of [[60_000, "Lot 1 has as many bids as it can take."], [-1000, "Bidding on Lot 1 closed before your bid was in."]] as const) {
    [sales["11"], others["11"], signIn.who] = [open(), [], undefined];
    await choose("Lot 1");
    part("#amount").value = "10";
    const button = Object.assign(part("#bid"), { id: "bid", ariaDisabled: "false" });
    t.mock.method(signIn, "need", async () => {
      [sales["11"], others["11"]] = [{ ...open(), ends: at(ends) }, Array.from({ length: 150 }, (_, i) => ({ name: `a${i}`, isMine: false }))];
      await again();
      [button.ariaDisabled, signIn.who] = ["true", {}];
    }, { times: 1 } as never);
    on.click!({ target: { closest: () => button }, stopPropagation() {}, preventDefault() {} });
    await settled();
    assert.equal(part("#notice").textContent, says);
    button.ariaDisabled = "false";
  }
  others["11"] = [];
  await again();
});

test("whoever sells is told that it was too late to call a lot off, also if nobody bought it", async (t) => {
  t.mock.method(signIn, "need", async () => ({ how: "wallet", signer: async () => ({}) }) as never);
  sells = true;
  sales["11"] = open();
  await choose("Lot 1");
  for (const [is_off, says] of [[true, /^It's called off/], [false, /^Too late to call it off: bidding ended first/]] as const) {
    sales["11"] = open();
    await again();
    const pressed = press(part("#cancel"));
    sales["11"] = { ...open(true), is_off };
    await pressed;
    assert.match(part("#notice").textContent, says);
  }
  sells = false;
});

test("the end of a lot counts as seen only while the page is in front", async () => {
  seen.clear();
  Object.assign(document, { hidden: true });
  sales["11"] = open(true);
  await choose("Lot 1");
  assert.deepEqual([...seen], []);
  Object.assign(document, { hidden: false });
  await again();
  assert.deepEqual([...seen], [1n]);
});

test("each lot gets a bid of its own to start with, unless the player typed one", async () => {
  [sales["11"], sales["12"]] = [open(), open()];
  Object.assign(lots[1]!, { top: 8n * TOKEN });
  part("#amount").value = "";
  await choose("Lot 2");
  await choose("Lot 1");
  assert.equal(part("#amount").value, "25");
  await choose("Lot 2");
  assert.equal(part("#amount").value, "4");
  part("#amount").value = "3";
  await choose("Lot 1");
  assert.equal(part("#amount").value, "3");
  Object.assign(lots[1]!, { top: 50n * TOKEN });
});

test("a page in the back opens its bids on news from the session, and at a time it set for the end", async () => {
  for (const wake of [() => news([]), () => on.visibilitychange!({}), () => alarm!.run()]) {
    tended.length = 0;
    wake();
    await settled();
    assert.deepEqual(tended.toSorted(), [11n, 12n]);
  }
  dueAt = at(30_000);
  news([]);
  await settled();
  assert.ok(alarm!.ms > 29_000 && alarm!.ms <= 30_000, `${alarm!.ms} ms`);
  tended.length = 0;
  news([]);
  await settled();
  assert.deepEqual(tended, [], "nothing is due before");
});

test("a lot whose call has no answer keeps no other of the player waiting, and isn't called for again", async (t) => {
  // Each read of the clock is a moment later than the one before.
  let now = Date.now();
  t.mock.method(Date, "now", () => now++);
  Object.assign(lots[0]!, { id: 21n, auction: 31n });
  Object.assign(lots[1]!, { id: 22n, auction: 32n });
  [stuck, dueAt, tended.length] = [31n, at(-1000), 0];
  for (let i = 0; i < 3; i++) {
    news([]);
    await settled();
  }
  assert.deepEqual(tended, [31n, 32n, 32n, 32n]);
  stuck = undefined;
  Object.assign(lots[0]!, { id: 1n, auction: 11n });
  Object.assign(lots[1]!, { id: 2n, auction: 12n });
});

test("a sale that was called off is not told as one whose bids stayed shut", async () => {
  Object.assign(sales, { 11: { ...open(true), is_off: true } });
  others["11"] = [{ name: "You", isMine: true, isBack: true }];
  await choose("Lot 1");
  assert.equal(part("#phase").textContent, "It was called off.");
  sales["11"] = open(true);
  await again();
  assert.equal(part("#phase").textContent, "No bid was opened.");
});

test("of a finished lot it is known that it is over before its bids are read, so that once is enough", async () => {
  await choose("Lot 1");
  lots[0]!.over = true;
  order.length = 0;
  await again();
  assert.deepEqual(order.slice(0, 2), ["sale", "bids"]);
  lots[0]!.over = false;
  order.length = 0;
  await again();
  assert.deepEqual(order.slice(0, 2), ["bids", "sale"]);
});

test("of two bids alike only the one that won is marked", async (t) => {
  // The bids on this lot were turned over a moment ago, in a test before this one.
  const now = performance.now() + 5000;
  t.mock.method(performance, "now", () => now);
  Object.assign(sales, { 11: { ...open(true), best: { bidder: player(3), amount: 9n * TOKEN } } });
  others["11"] = [3, 4].map((n) => ({ address: toBase58(player(n)), name: "", isMine: false, amount: 9n * TOKEN }));
  await choose("Lot 2");
  await choose("Lot 1");
  assert.deepEqual(part("#bids").children.map(({ className }) => className), ["shown best", "shown"]);
});

test("a linked lot that comes with the second look is like any other: what to do next goes once it is over", async () => {
  Object.assign(location, { hash: "#7" });
  await import(`./main.ts?${"late"}`);
  await settled();
  lots.push({ ...lots[0]!, id: 7n, auction: 17n, title: "Lot 7" });
  sales["17"] = open();
  alarm!.run();
  await settled();
  assert.equal(part("#title").textContent, "Lot 7");
  part("#notice").textContent = "Your bid on Lot 7 is sealed.";
  sales["17"] = open(true);
  await again();
  assert.equal(part("#notice").textContent, "");
  lots.pop();
});

test("a link to a lot that is not there says so, after a second look", async () => {
  Object.assign(location, { hash: "#999" });
  lots[0]!.over = true;
  Object.assign(sales, { 11: { ...open(true), ends: at(-3_600_000) }, 12: open() });
  seen.add(1n).add(2n);
  for (const [isLeft, answer, title] of [[true, "There's no lot 999. This one is open now.", "Lot 2"], [false, "There's no lot 999.", "Lot 1"]] as const) {
    if (!isLeft) lots.pop();
    part("#title").textContent = "";
    await import(`./main.ts?lost${isLeft}`);
    await settled();
    assert.deepEqual([part("#notice").textContent, part("#title").textContent, alarm!.ms], ["", "", 4000]);
    alarm!.run();
    await settled();
    assert.deepEqual([part("#notice").textContent, part("#title").textContent], [answer, title]);
  }
});

test("a listener hears how long is left to bid, once at first and once near the end", async (t) => {
  await choose("Lot 2");
  sales["11"] = open();
  await choose("Lot 1");
  const said = () => (ticks.forEach((tick) => tick()), part("#said").textContent);
  assert.doesNotMatch(said(), /left to bid/, "the clock here may be slow");
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", () => ({ fields: { at: at(0) } }));
  for (const hear of pages) hear([{}]);
  await settled();
  assert.match(said(), /^(59|60|61) seconds left to bid\. Other bidders/);
  sales["11"] = { ...open(), ends: at(30_000) };
  await again();
  assert.match(said(), /^(59|60|61) seconds/, "not again for each second");
  sales["11"] = { ...open(), ends: at(14_000) };
  await again();
  assert.match(said(), /^1[345] seconds left to bid\.$/);
  sales["11"] = { ...open(), ends: at(600_000) };
  await choose("Lot 2");
  await choose("Lot 1");
  assert.match(said(), /^(10|9) minutes left to bid\. Other/);
  for (const [left, says] of [[95_000, /^9[456] seconds left/], [170_000, /^2 minutes left/]] as const) {
    sales["11"] = { ...open(), ends: at(left) };
    await choose("Lot 2");
    await choose("Lot 1");
    assert.match(said(), says, "never more than there is");
  }
  sales["11"] = open();
});

/** Has two lots open, the second with a lower top price, until the test is over. */
function twoLots(t: { after(run: () => void): void }) {
  const before = lots.splice(0);
  t.after(() => { [sending, refusal] = [undefined, undefined]; lots.splice(0, Infinity, ...before); });
  Object.assign(location, { hash: "" });
  for (const id of [1n, 2n]) lots.push({ ...before[0]!, id, auction: id + 10n, title: `Lot ${id}`, over: false, least: TOKEN / 2n, top: (id === 1n ? 50n : 8n) * TOKEN });
  Object.assign(sales, { 11: open(), 12: open() });
  for (const id of ["11", "12"]) delete mine[id];
  [funded, secret, bids.length] = [true, undefined, 0];
  part("#amount").value = "";
}
const locked = () => ["amount", "what", "lowest-price", "price", "time"].map((id) => part(`#${id}`).inert);
const [FREE, BID, SALE] = [[false, false, false, false, false], [true, false, false, false, false], [false, true, true, true, true]];

test("a form can't be changed from its press until that has ended, and the other one can", async (t) => {
  twoLots(t);
  await import("./main.ts?locks" as string);
  await settled();
  for (const [id, value] of [["amount", "7"], ["what", "My bike"], ["lowest-price", "1"], ["price", "10"]]) part(`#${id}`).value = value!;
  let go = () => {};
  sending = new Promise((done) => { go = done; });
  assert.deepEqual(locked(), FREE);
  const bidding = press(part("#bid"));
  await settled();
  assert.deepEqual(locked(), BID);
  go();
  await bidding;
  assert.deepEqual([locked(), bids.map(([, amount]) => amount)], [FREE, [7n * TOKEN]]);
  t.mock.method(signIn, "need", () => new Promise((_, fail) => { go = () => fail(new NotSignedIn()); }));
  const selling = press(part("#sell"));
  await settled();
  assert.deepEqual(locked(), SALE);
  go();
  await selling;
  assert.deepEqual(locked(), FREE);
});

test("money that is on its way, or older lots, lock no form", async (t) => {
  twoLots(t);
  funded = false;
  await import("./main.ts?money" as string);
  await settled();
  arrive();
  await settled();
  funded = false;
  await again();
  const pressed = press(part("#start"));
  await settled();
  assert.deepEqual(locked(), FREE);
  arrive();
  await pressed;
});

test("the amount on the button for the next lot is in the form while it is sealed, and no longer for a lot after that", async (t) => {
  twoLots(t);
  for (const [typed, visit] of [["", 1], ["10", 2]] as const) {
    part("#amount").value = "";
    bids.length = 0;
    await import(`./main.ts?next=${visit}`);
    await settled();
    assert.equal(part("#amount").value, "25");
    if (typed) part("#amount").value = typed;
    refusal = "The auction refused it: WrongTime";
    await press(part("#bid"));
    refusal = undefined;
    await again();
    assert.match(part("#next").textContent, /^Seal 8 XLM on Lot 2/);
    let go = () => {};
    sending = new Promise((done) => { go = done; });
    const sealed = press(part("#next"));
    for (let i = 0; i < 3; i++) {
      assert.deepEqual([part("#title").textContent, part("#amount").value, locked()], ["Lot 2", "8", BID]);
      await settled();
    }
    go();
    await sealed;
    assert.deepEqual([bids.map(([, amount]) => amount), locked()], [[8n * TOKEN], FREE]);
    await choose("Lot 1");
    assert.equal(part("#amount").value, "25");
  }
});
