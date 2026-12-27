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
  children = [];
  style = { setProperty() {} };
  classList = { toggle() {}, add() {}, remove() {} };
  press?: (e: object) => Promise<void>;
  addEventListener(kind: string, heard: Part["press"]) {
    if (kind === "click") this.press = heard;
  }
  checkVisibility = () => true;
  append() {}
  replaceChildren() {}
  setAttribute() {}
  removeAttribute() {}
  hidePopover() {}
  scrollIntoView() {}
  focus() {}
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
const lots = [1n, 2n].map((id) => ({ id, auction: id + 10n, operator: 1, over: false, title: `Lot ${id}`, price: 0n }));
const sales: Record<string, { shows: bigint; ends: bigint; stalls: number; over: boolean }> = {};
let funded = false;
/** Lets the money, or the session's answer, arrive. */
let arrive = () => {};
const arrival = () => new Promise<void>((done) => { arrive = done; });
const bids: unknown[][] = [];
mock.module("./bidder.ts", { namedExports: {
  LEAST: TOKEN, START: 100, NAME: "auction",
  Bidder: class {
    lots = async () => ({ lots, more: false });
    look = async (auction: bigint) => ({ sale: sales[String(auction)], bid: undefined });
    bids = async () => [];
    secret = async () => undefined;
    balance = async () => (funded ? 100n * TOKEN : 0n);
    approved = async () => funded;
    isSeller = () => false;
    has = () => false;
    start = async () => { await arrival(); funded = true; };
    settle = arrival;
    bid = async (...args: unknown[]) => void bids.push(args);
  },
} });
mock.module("../../signin.ts", { namedExports: { startSignIn: () => ({ who: {}, wanted: () => undefined }), NotSignedIn: class extends Error {} } });
mock.module("../../join.ts", { namedExports: { join: async () => ({
  contracts: { app: "11111111111111111111111111111111" },
  flyby: {
    status: { operator: 1, feeds: [{ engine: "11111111111111111111111111111111" }] },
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
Object.assign(sales, { 11: open(), 12: open() });
Part.prototype.append = function (this: Part, ...inside: unknown[]) {
  if (typeof inside[0] === "string" && inside[0].startsWith("Lot")) this.textContent = inside[0];
} as never;
await import("./main.ts");
await settled();

test("a first bid goes to the lot it was pressed on, whichever is chosen while the money is on its way", async () => {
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
  assert.match(part("#notice").textContent, /bidding on Lot 1 has closed\. Nothing was bid/);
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
