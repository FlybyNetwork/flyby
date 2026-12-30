import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { Told } from "../../money.ts";
import { anything, Store } from "../../pretend.ts";
import type { Terms } from "../web/budgets.ts";

const [agent, shop, owner] = Array.from({ length: 3 }, () => Keypair.random().publicKey()) as [string, string, string];
const good = { agent, to: shop, amount: "5", limit: "1", days: "7" };

/** What is on Stellar, and what was sent there. */
let there: Record<string, object> = {};
let sent: unknown[] = [];
let fails: Error | undefined;
let has = 100n * TOKEN;
/** What Stellar doesn't answer about now: a budget, or which there are. */
let silent = new Set<string>();
let kept: string[] = [];
/** Hears that a budget is to be signed. */
let atOpen = () => {};
/** What the next question for budgets waits for before its answer, as it stood then, comes. */
let held: Promise<void> | undefined;
/** How many have their money kept at hand at this moment, and the most there were. */
let [keeping, mostKeeping] = [0, 0];
mock.module("../../trust.ts", { namedExports: { payable: async () => {}, heldThere: async () => has, tied: () => 0n, inTime: (answer: unknown) => answer } });
mock.module("../../passkey.ts", { namedExports: { ...(await import("../../passkey.ts")), fundedPayer: async (_: object, place?: string) => place ?? "the owner's payer" } });
mock.module("../web/budgets.ts", { namedExports: {
  MOST_SHOPS: 20,
  keepReady: async (_: object, payer: string, at: string) => {
    mostKeeping = Math.max(mostKeeping, ++keeping);
    await null;
    keeping--;
    kept.push(`${payer} ${at}`);
  },
  budgetsOf: async (_: object, by: string) => {
    if (silent.has("all")) throw new Error("Too many requests");
    const answer = { all: by === owner ? Object.keys(there) : [], next: Object.keys(there).length }, late = held;
    held = undefined;
    await late;
    return answer;
  },
  look: async (_: object, at: string) => {
    if (silent.has(at)) throw new Error("Too many requests");
    return there[at];
  },
  open: async (_: object, by: string, signer: unknown, n: number, terms: Terms) => {
    atOpen();
    sent.push(["open", by, signer, n, terms]);
    if (fails) throw fails;
    there[`C${n}`] = standing(terms.total);
    return `C${n}`;
  },
  close: async (_: object, signer: unknown, at: string) => {
    sent.push(["close", signer, at]);
    // Ending it early ends its time too.
    there[at] = standing(0n, 1n);
    return 3n * TOKEN;
  },
} });
const standing = (left: bigint, ends = 2_000_000_000n) => ({ left, total: 5n * TOKEN, spent: 5n * TOKEN - left, ends, agent });

type Part = { textContent: string; value: string; inert: boolean; type: string; children: Part[]; onclick?: () => Promise<void>; ariaDisabled: string };
const part = (value = ""): Part => {
  const children: Part[] = [];
  const all = (of: Part): Part[] => of.children.flatMap((one) => [one, ...all(one)]);
  const it: Part = anything({
    value, inert: false, textContent: "", type: "", hidden: false, ariaDisabled: "false", children, addEventListener() {},
    append: (...more: Part[]) => void children.push(...more), replaceChildren: (...more: Part[]) => void children.splice(0, Infinity, ...more),
    querySelectorAll: () => all(it).filter(({ type }) => type === "button"),
  });
  return it;
};
Object.assign(globalThis, { document: anything({ hidden: false, activeElement: null, createElement: () => part() }), sessionStorage: new Store() });
const { startWeb, termsOf, timeLeft } = await import("./web.ts");

/** The part of the page, for somebody who is signed in or signs in when they are asked. */
async function page({ isIn = true, how = "wallet", slow = 0, fields = good } = {}) {
  [sent, fails, silent, kept] = [[], undefined, new Set(), []];
  mock.method(console, "warn", () => {});
  let look = () => {};
  mock.method(globalThis, "setInterval", (work: () => void) => { look = work; });
  const parts: Record<string, Part> = { notice: part(), list: part(), open: part(), ...Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, part(value)])) };
  let late = 0;
  mock.method(performance, "now", () => late);
  const who = { address: owner, how, signer: async () => { late += slow; return "signer"; } };
  let change = () => {};
  const signIn = { get who() { return isIn ? who : undefined; }, need: async () => { isIn = true; return who; }, onChange: (tell: () => void) => { change = tell; } };
  startWeb(anything({ querySelector: (of: string) => parts[/"(.*)"/.exec(of)![1]!], addEventListener() {} }), { signIn: signIn as never, net: {} as never, token: "token", now: () => 1_900_000_000_000 });
  const settle = () => new Promise((done) => setImmediate(done));
  await settle();
  const rows = () => parts.list!.children;
  const buttonOf = (row: Part) => row.children.find(({ type }) => type === "button")!;
  return {
    rows, says: () => parts.notice!.textContent, open: () => parts.open!.onclick!(), end: (i: number) => buttonOf(rows()[i]!).onclick!(),
    locked: () => Object.keys(fields).filter((name) => parts[name]!.inert),
    faster: () => { slow = 0; }, changed: async () => { change(); await settle(); }, later: async () => { look(); await settle(); await settle(); }, text: (i: number) => rows()[i]!.children.map(({ textContent }) => textContent),
  };
}

test("an owner opens a budget with what the fields say, and sees it with its command", async () => {
  there = {};
  const web = await page({ isIn: false });
  await web.open();
  assert.deepEqual(sent, [["open", owner, "signer", 0, { agent, token: "token", to: [shop], total: 5n * TOKEN, perMinute: TOKEN, time: 7 * 86_400 }]]);
  assert.match(web.says(), /^It's open/);
  assert.match(web.text(0).join(), /5 XLM left, 0 of 5 spent, ends in 1157 days.*End it now.*buy\.ts C0/);
});

test("all their budgets are found from their address, and each can be ended", async () => {
  there = { C0: standing(0n, 1n), C1: standing(3n * TOKEN), C2: standing(TOKEN, 1n) };
  const web = await page();
  assert.equal(web.rows().length, 2);
  assert.match(web.text(1).join(), /its time is up,Take back what's left$/);
  await web.end(0);
  assert.deepEqual(sent, [["close", "signer", "C1"]]);
  assert.match(web.says(), /3 XLM is back/);
  assert.equal(web.rows().length, 1);
});

test("a browser that keeps nothing shows their budgets all the same, and ends them", async (t) => {
  const { sessionStorage } = globalThis;
  t.after(() => Object.assign(globalThis, { sessionStorage }));
  const blocked = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
  Object.assign(globalThis, { sessionStorage: { getItem: blocked, setItem: blocked } });
  there = { C0: standing(3n * TOKEN) };
  const web = await page();
  assert.equal(web.rows().length, 1);
  await web.end(0);
  assert.deepEqual(sent, [["close", "signer", "C0"]]);
});

test("a budget that is all spent stays on the page until its time is up, with nothing to end or to buy", async () => {
  there = { C0: standing(TOKEN) };
  const web = await page();
  there.C0 = standing(0n);
  await web.later();
  assert.deepEqual(web.text(0).slice(1), ["0 XLM left, 5 of 5 spent, ends in 1157 days"]);
  there.C0 = standing(0n, 1n);
  await web.later();
  assert.equal(web.rows().length, 0);
});

test("the form can't be changed from the press until that has ended, however it ends", async (t) => {
  t.after(() => { atOpen = () => {}; });
  const all = Object.keys(good);
  for (const [how, slow, failure] of [["wallet", 3000], ["passkey", 0], ["passkey", 3000], ["wallet", 0, new Error("They declined")]] as const) {
    there = {};
    const web = await page({ how, slow });
    fails = failure;
    let atSigning = all;
    atOpen = () => { atSigning = web.locked(); };
    assert.deepEqual(web.locked(), []);
    const opening = web.open();
    assert.deepEqual(web.locked(), all);
    await opening;
    assert.deepEqual([atSigning, web.locked()], [all, []], `${how} ${slow} ${failure}`);
  }
});

test("a device is asked for a passkey only right after a press", async () => {
  there = { C0: standing(TOKEN) };
  const web = await page({ how: "passkey", slow: 3000 });
  for (const press of [web.open, () => web.end(0)]) {
    await press();
    assert.match(web.says(), /^Ready\. Press/);
  }
  assert.deepEqual(sent, []);
  web.faster();
  await web.open();
  assert.equal(sent.length, 1);
});

test("a budget whose answer was lost is on the page, and the next one has another number", async () => {
  there = {};
  const web = await page();
  fails = new Error("No answer");
  mock.method(console, "warn", () => {});
  const opening = web.open();
  there.C0 = standing(5n * TOKEN);
  await opening;
  await web.changed();
  assert.match(web.says(), /Look at your budgets below/);
  assert.equal(web.rows().length, 1);
  fails = undefined;
  await web.open();
  assert.deepEqual(sent.map((one) => (one as unknown[])[3]), [0, 1]);
});

test("a first budget whose opening had no answer shows by itself once it lands", async () => {
  there = {};
  const web = await page({ slow: 1 });
  fails = new Error("No answer");
  await web.open();
  await web.later();
  assert.equal(web.rows().length, 0);
  there.C0 = standing(5n * TOKEN);
  await web.later();
  assert.equal(web.rows().length, 1);
});

test("an older look that ends after a newer one changes nothing", async () => {
  there = {};
  const web = await page();
  let answer = () => {};
  held = new Promise((done) => { answer = done; });
  await web.changed();
  await web.open();
  assert.equal(web.rows().length, 1);
  answer();
  await new Promise((done) => setImmediate(done));
  assert.equal(web.rows().length, 1);
  await web.open();
  assert.deepEqual(sent.map((one) => (one as unknown[])[3]), [0, 1]);
});

test("one budget that Stellar doesn't answer about hides none of the others, and the page asks again by itself", async () => {
  there = { C0: standing(3n * TOKEN), C1: standing(TOKEN) };
  const web = await page();
  silent.add("C0");
  await web.changed();
  // What was known of it stays.
  assert.deepEqual([0, 1].map((i) => web.text(i)[1]!.slice(0, 10)), ["3 XLM left", "1 XLM left"]);
  there.C2 = standing(2n * TOKEN);
  silent.add("C2");
  await web.later();
  assert.match(web.text(2).join(), /doesn't say yet what's in it/);
  silent.clear();
  there.C0 = standing(2n * TOKEN);
  await web.later();
  assert.deepEqual([0, 1, 2].map((i) => web.text(i)[1]!.slice(0, 10)), ["2 XLM left", "1 XLM left", "2 XLM left"]);
  // A button stays the same one while nothing changes.
  const before = web.rows()[0];
  await web.later();
  assert.equal(web.rows()[0], before);
});

test("when Stellar doesn't say which budgets there are, the page says so and opens none", async () => {
  there = { C0: standing(TOKEN) };
  const web = await page({ isIn: false });
  silent.add("all");
  await web.open();
  assert.match(web.rows()[0]!.textContent, /can't see on Stellar right now/);
  assert.match(web.says(), /none was opened/);
  assert.deepEqual(sent, []);
  silent.clear();
  await web.later();
  assert.equal(web.rows().length, 1);
  await web.open();
  assert.deepEqual(sent.map((one) => (one as unknown[])[3]), [1]);
});

test("a budget that ended is reported as ended, also if Stellar then doesn't say how they stand", async () => {
  there = { C0: standing(3n * TOKEN) };
  const web = await page();
  const ending = web.end(0);
  silent.add("C0");
  await ending;
  assert.match(web.says(), /3 XLM is back/);
});

test("the money of each open budget is kept at hand for shops, once", async () => {
  there = { C0: standing(TOKEN), C1: standing(0n), C2: standing(TOKEN, 1n), C3: standing(TOKEN) };
  const web = await page();
  await web.later();
  await web.later();
  // Not by the account that sends what the owner does, whose turn it would take, and one after the other.
  assert.deepEqual([kept, mostKeeping], [["budget-keeper C0", "budget-keeper C3"], 1]);
});

test("nothing is opened with more than they have", async () => {
  [there, has] = [{}, TOKEN];
  const web = await page();
  await web.open();
  assert.match(web.says(), /has 1 XLM/);
  assert.deepEqual(sent, []);
  has = 100n * TOKEN;
});

test("the fields are read as they're meant", () => {
  assert.deepEqual(termsOf({ ...good, to: ` ${shop},\n${owner} `, limit: "9" }, "token"), { agent, token: "token", to: [shop, owner], total: 5n * TOKEN, perMinute: 5n * TOKEN, time: 604_800 });
  const shops = Array.from({ length: 21 }, () => Keypair.random().publicKey());
  assert.throws(() => termsOf({ ...good, to: shops.join(" ") }, "token"), (e: Error) => e instanceof Told && /20 shops at most, and these are 21/.test(e.message));
  assert.equal(termsOf({ ...good, to: shops.slice(1).join(" ") }, "token").to.length, 20);
  for (const bad of [{ agent: "" }, { agent: shop.slice(1) }, { to: "" }, { to: `${shop} x` }, { to: agent }, { amount: "0" }, { amount: "x" }, { limit: "-1" }]) {
    assert.throws(() => termsOf({ ...good, ...bad }, "token"), Told, JSON.stringify(bad));
  }
  assert.deepEqual([-1, 0, 59, 60, 7300, 86_400, 200_000].map(timeLeft), [
    "its time is up", "its time is up", "ends in a minute", "ends in 1 minute", "ends in 2 hours", "ends in 1 day", "ends in 2 days",
  ]);
});
