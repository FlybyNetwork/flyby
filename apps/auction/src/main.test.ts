import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { TOKEN } from "@flyby/sdk";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  value = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  dataset = {};
  children: Part[] = [];
  up?: Part;
  style = { setProperty() {} };
  classList = { toggle() {}, add() {}, remove() {} };
  press?: (e: object) => Promise<void>;
  addEventListener(kind: string, heard: Part["press"]) {
    if (kind === "click") this.press = heard;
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
Object.assign(globalThis, {
  document: {
    title: "", body: new Part(), activeElement: null, addEventListener() {},
    getElementById: (id: string) => part(`#${id}`),
    querySelector: part,
    querySelectorAll: (of: string) => (of === ".steps li" ? [part("bidding"), part("showing")] : of.startsWith("button[id]") ? ["bid", "settle"].map((id) => Object.assign(part(`#${id}`), { id })) : []),
    createElement: () => (made.push(new Part()), made.at(-1)),
  },
  location: { hash: "" }, history: { replaceState() {} }, addEventListener() {}, setInterval() {}, setTimeout() {},
});

const at = (inMs: number) => BigInt(Date.now() + inMs) * 1_000_000n;
const lots = [1n, 2n].map((id) => ({ id, auction: id + 10n, operator: 1, over: false, title: `Lot ${id}`, price: 0n, seller: id === 1n ? "HOUSE" : "GOTHER" }));
const app = "11111111111111111111111111111111";
globalThis.fetch = (async () => ({ json: async () => ({ app, seller: "HOUSE", bots: [] }) })) as never;
const sales: Record<string, { shows: bigint; ends: bigint; stalls: number; over: boolean; best?: object }> = {};
/** What this player has in each. */
const mine: Record<string, { deposit: bigint; shown: boolean }> = {};
/** Holds up the reads of the session. */
let slow: Promise<void> | undefined;
let funded = false;
/** Lets the money, or the session's answer, arrive. */
let arrive = () => {};
const arrival = () => new Promise<void>((done) => { arrive = done; });
const bids: unknown[][] = [];
mock.module("./bidder.ts", { namedExports: {
  LEAST: TOKEN, START: 100, NAME: "auction",
  Bidder: class {
    lots = async () => ({ lots, more: false });
    address = "me";
    look = async (auction: bigint) => {
      const found = { sale: sales[String(auction)], bid: mine[String(auction)] };
      await slow;
      return found;
    };
    bids = async () => [];
    secret = async () => undefined;
    balance = async () => (funded ? 100n * TOKEN : 0n);
    approved = async () => funded;
    isSeller = () => false;
    has = () => true;
    start = async () => { await arrival(); funded = true; };
    settle = arrival;
    bid = async (...args: unknown[]) => void bids.push(args);
  },
} });
mock.module("../../signin.ts", { namedExports: { startSignIn: () => ({ who: {}, wanted: () => undefined }), NotSignedIn: class extends Error {} } });
mock.module("../../join.ts", { namedExports: { join: async () => ({
  contracts: { app },
  flyby: {
    status: { operator: 1, feeds: [{ engine: app }] },
    watch: ({ read, show }: { read: () => Promise<unknown>; show: (now: unknown) => void }) => ({ again: async () => show(await read()) }),
  },
}) } });

const open = (over = false) => ({ shows: at(60_000), ends: at(120_000), stalls: 0, over });
const settled = async () => { for (let i = 0; i < 20; i++) await turn(); };
const press = (one: Part) => one.press!({ preventDefault() {} });
/** Presses a lot in the list, where the newest are drawn last. */
async function choose(title: string) {
  await press(made.findLast((one) => one.textContent === title)!);
  await settled();
}
// The player left before the end of the older one.
const best = { bidder: "me", amount: 36n * TOKEN };
Object.assign(sales, { 11: { ...open(true), best }, 12: open() });
mine["11"] = { deposit: 9n * TOKEN, shown: true };
await import("./main.ts");
await settled();

test("whoever left before the end comes back to what they won, what it costs and what comes back", async () => {
  assert.deepEqual([part("#title").textContent, part("#clock").textContent], ["Lot 1", "You won"]);
  assert.equal(part("#phase").textContent, "Lot 1 is yours. You pay 36 XLM and get back 9 XLM.");
  assert.equal(part("#seller").hidden, false);
  delete mine["11"];
  sales["11"] = open();
});

test("what was read about one lot is not shown for another, though they have the same number on two sessions", async () => {
  let go = () => {};
  slow = new Promise((done) => { go = done; });
  mine["11"] = { deposit: 9n * TOKEN, shown: false };
  Object.assign(lots[1]!, { operator: 2, auction: 11n });
  await choose("Lot 1");
  const reading = choose("Lot 2");
  slow = undefined;
  go();
  await reading;
  assert.equal(part("#phase").textContent, "It was put up on an earlier session, and cannot be bid on here.");
  assert.equal(part("#bids").children.length, 0);
  Object.assign(lots[1]!, { operator: 1, auction: 12n });
  delete mine["11"];
  assert.equal(part("#seller").hidden, true);
});

test("a first bid goes to the lot it was pressed on, whichever is chosen while the money is on its way", async () => {
  await choose("Lot 1");
  part("#amount").value = "10";
  part("#deposit").value = "20";
  const bidding = press(part("#bid"));
  await settled();
  await choose("Lot 2");
  part("#amount").value = "99";
  arrive();
  await bidding;
  assert.deepEqual(bids, [[{ id: 1n, auction: 11n }, 10n * TOKEN, 20n * TOKEN]]);
  assert.equal(part("#notice").textContent, "Your bid on Lot 1 is sealed.");
});

test("a first bid is not sent once bidding on its lot has closed, though the one chosen since is open", async () => {
  [funded, bids.length] = [false, 0];
  part("#amount").value = "10";
  await choose("Lot 1");
  const bidding = press(part("#bid"));
  await settled();
  await choose("Lot 2");
  sales["11"] = { ...open(), shows: at(-1000) };
  arrive();
  await bidding;
  assert.deepEqual(bids, []);
  assert.match(part("#notice").textContent, /Bidding on Lot 1 has closed\. Nothing was bid/);
});

test("what came of ending an auction is told of that one", async () => {
  sales["11"] = { ...open(), shows: at(-60_000), ends: at(-10_000) };
  await choose("Lot 1");
  const ending = press(part("#settle"));
  await settled();
  await choose("Lot 2");
  sales["11"] = open(true);
  arrive();
  await ending;
  assert.equal(part("#notice").textContent, "The auction is over.");
});
