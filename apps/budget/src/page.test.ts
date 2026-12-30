import assert from "node:assert/strict";
import { Told } from "../../money.ts";
import { after, mock, test } from "node:test";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { setImmediate as turn, setTimeout as wait } from "node:timers/promises";
import { NoAnswer, NotTaken, toEngine, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { address, anything, session, Store } from "../../pretend.ts";
import { budget } from "./budget.ts";
import { Program } from "./program.ts";
import { PRICE } from "./shop.ts";

/** The buttons that the page has from the start, without the one that logs in, which isn't its own. */
const BUTTONS = [...readFileSync(new URL("../index.html", import.meta.url), "utf8").matchAll(/<button\b[^>]*\bid="(\w+)"/g)].map(([, id]) => id!).filter((id) => id !== "account");
/** Those that the page let them press at some time in these tests, and those that it has drawn. */
const offered = new Set<string>(), drawn = new WeakSet<Element>();
type Element = { id: string; textContent: string; value: string; hidden: boolean; inert: boolean; ariaDisabled: string; className: string; children: Element[]; own: Element[]; into: (all: Element[]) => void; onclick: () => void; click: () => Promise<void> };
let elements = new Map<string, Element>();
/** Remembers its text and what is put into it, and calls what was given for a click. */
function element(id = ""): Element {
  const clicked: ((e: object) => unknown)[] = [], children: Element[] = [];
  let within: Element[] = [];
  return anything({
    id, textContent: "", value: "", hidden: false, inert: false, ariaDisabled: "false", childElementCount: 0, children, dataset: {}, style: anything(), checkVisibility: () => true,
    append: (...all: Element[]) => { for (const one of all) children.push(one), one.into(children); },
    into: (all: Element[]) => { within = all; },
    remove: () => { within.splice(within.indexOf(within.find(({ own }) => own === children)!), 1); }, own: children,
    get lastElementChild() { return children.at(-1) ?? anything(); }, set lastElementChild(_: Element) {},
    addEventListener: (kind: string, pressed: (e: object) => unknown) => { if (kind === "click") clicked.push(pressed); },
    click: async () => { for (const pressed of clicked) await pressed({ preventDefault() {}, isTrusted: true }); },
  });
}
const part = (id: string) => elements.get(id) ?? elements.set(id, element(id)).get(id)!;
const text = (id: string) => part(id).textContent;
/** The programs that they fill in, each with its most at once, its address and what takes it out. */
const rows = () => part("programs").children.map(({ children: [, limit, agent, away] }) => ({ limit: limit!, agent: agent!, away: away! }));
/** Has only one program, or has all of them run elsewhere. */
const only = (limit: string) => { while (rows().length > 1) rows().at(-1)!.away.onclick(); rows()[0]!.limit.value = limit; };
const outside = () => rows().forEach(({ agent }, i) => { agent.value = toBase58(address(20 + i)); });
const works = (id: string) => !part(id).hidden && part(id).ariaDisabled !== "true";
/** The tabs of this browser that spend. */
const held = new Set<string>();
Object.assign(globalThis, {
  document: anything({
    hidden: false, activeElement: null, getElementById: part, createElement: () => element(),
    querySelectorAll: (of: string) => {
      if (of.startsWith(".")) return [part(of)];
      return BUTTONS.map((id) => {
        const button = part(id);
        // As the last drawing left it.
        if (drawn.has(button) && works(id)) offered.add(id);
        drawn.add(button);
        return button;
      });
    },
  }),
  location: { origin: "https://budget.test" }, sessionStorage: new Store(), setInterval: () => 0, matchMedia: () => ({ matches: true }), requestAnimationFrame: () => 0,
});
/** What the page does four times a second. */
let beats = () => {};
globalThis.setInterval = ((beat: () => void, ms: number) => { if (ms === 250) beats = beat; return 0; }) as never;
/** Whether a price has told the page's clock the time, and the budgets that it closed. */
let isTold = false;
const closes: bigint[] = [];
Object.defineProperty(globalThis, "navigator", { value: { locks: {
  query: async () => ({ held: [...held].map((name) => ({ name })) }),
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

/** What passed since the start. The clocks stand still otherwise, so a slow machine is no later. */
let passed = 0;
const [today, timer] = [Date.now(), performance.now()];
Object.assign(Date, { now: () => today });
performance.now = () => timer + passed;
/** Hears what a budget is opened with. */
type Terms = { total: bigint; programs: { perMinute: bigint; agent?: Uint8Array; to: Uint8Array }[] };
let opens: ((terms: Terms) => void) | undefined;
/** How far the clock is ahead until a price tells the time. */
let ahead = 0;
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.method(console, "warn", () => {});
const { flyby } = session();
const app = toBase58(address(1)), [shop, here] = [flyby.wallet(new Uint8Array(32)).account.address, address(9)];
type Watch = { read: () => Promise<unknown>; show: (all: unknown) => void; take: (events: object[]) => boolean };
let watch!: Watch;
Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
Object.assign(flyby, { watch: (given: Watch) => ((watch = given), { again: async () => given.show(await given.read()) }) });
/** Tells the page that something about the sign-in changed. */
let changed = () => {};
/** What they pressed before the page started over for their sign-in. */
let wanted: string | undefined;
class NotSignedIn extends Error {}
/** Whether they are signed in, and what the dialog does. */
let isIn = true;
let signsIn = async () => {};
/** What they hold. */
let has = 100n * TOKEN;
const who = { address: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7", how: "wallet" };
modules.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app, home: "home" } }) } });
modules.module("../../trust.ts", { namedExports: { CONFIRM: "Confirm it", payable: async () => {}, tied: () => 0n, inTime: (answer: unknown) => answer } });
// It has tests of its own.
modules.module("./web.ts", { namedExports: { startWeb() {} } });
modules.module("../../signin.ts", { namedExports: { NotSignedIn, startSignIn: () => ({ get who() { return isIn ? who : undefined; }, need: async () => { if (!isIn) await signsIn(); return who; }, moneyAgain: async () => {}, wanted: () => wanted, onChange: (told: () => void) => { changed = told; } }) } });
/** What the money panel says on the page. */
let sayOfMoney = (_text: string) => {};
modules.module("../../panel.ts", { namedExports: { startMoney: (given: { say: typeof sayOfMoney }) => ((sayOfMoney = given.say), { open: async () => {} }) } });
modules.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: () => Date.now() + ahead, heard() {}, get isTold() { return isTold; }, told: async () => { ahead = 0; } }) } });
const { FundEvent, PayEvent } = budget.v0_1;
modules.method(PayEvent, "decode", ((e: { to?: Uint8Array }) => e.to && { topics: { to: e.to, budget: e.to === shop ? 7n : 8n }, fields: { order: 1n, amount: 1n } }) as never);
modules.method(FundEvent, "decode", ((e: { funded?: bigint }) => e.funded && { topics: { budget: e.funded } }) as never);
modules.method(flyby_engine.v0_1.PriceEvent, "decode", () => undefined);
/** The files of the shop: its sign of life, and what each budget has got. */
let sign: (() => object) | undefined;
let sold: Record<string, object> = {};
let asked: string[] = [];
modules.method(globalThis, "fetch", async (url: string) => {
  asked.push(url);
  const file = url === "/shop.json" ? sign?.() : sold[url];
  // As a server that gives its page for what it doesn't have.
  return new Response(file ? JSON.stringify(file) : "<!doctype html>");
});

const at = (seconds: number) => BigInt(Date.now() + seconds * 1000) * 1_000_000n;
const one = (more: { agent?: Uint8Array; to?: Uint8Array; per_minute?: bigint; full_at?: bigint; spent?: bigint } = {}) => ({ agent: address(1), to: shop, per_minute: TOKEN, full_at: at(0), spent: 0n, order: 0n, ...more });
const running = () => ({ owner: toEngine(who.address), from: here, programs: [one()], ends: at(200), left: 5n * TOKEN, spent: 0n, total: 5n * TOKEN, over: false, returned: 0n, over_in: 0n });
const waiting = () => ({ ...running(), left: 0n, ends: at(599) });
const over = () => ({ ...running(), over: true, returned: 4n * TOKEN, left: 0n, spent: TOKEN, over_in: 9n });
type Place = { id: bigint; session: bigint; keys?: Uint8Array[] };
/** What the session has, and what this browser kept. */
let now: ReturnType<typeof running> | undefined;
let place: Place | undefined;
let does: Record<"open" | "find" | "end", () => Promise<void>> & { stop?: () => Promise<{ isNew?: boolean; how?: "refused" } | void>; fund: (amount?: bigint) => Promise<void> };
/** Budgets of other browsers and people, by their number, and what the page asked for. */
let others: Record<string, typeof now> = {};
let programs: bigint[] = [];
let ended: bigint[] = [];
const mine = { id: 0n, session: 7n, keys: [new Uint8Array(32)] };
const { isWaiting } = await import("./owner.ts");
modules.module("./owner.ts", { namedExports: { START: 100, isWaiting, Owner: class {
  address = here;
  get place() { return place; }
  programs = async (id: bigint) => (programs.push(id), (place?.keys ?? mine.keys).map(() => new Program(flyby, address(1), address(3))));
  changed() {}
  balance = async () => has;
  approved = async () => true;
  prepare = async () => {};
  look = async (id: bigint) => (String(id) in others ? others[String(id)] : now);
  open = async (_who: unknown, terms: Terms) => (opens?.(terms), await does.open(), place ?? mine);
  check = async ({ session }: Place) => { checks.push(session); if (isOfAnother) throw new Told("Stellar gave your budget to another session"); };
  fund = (id: bigint, amount: bigint) => (funds.push([id, amount]), does.fund(amount));
  find = async () => {
    await does.find();
    return !!place && !(await this.look(place.session))?.over;
  };
  end = async (_: object, { session }: Place) => {
    ended.push(session);
    await does.end();
  };
  stop = async (_: object, { session }: Place, agent: Uint8Array) => {
    stops.push([session, agent]);
    const { isNew = true, how } = (await does.stop?.()) ?? {};
    fate = how;
    return { arrival: 1n, isNew };
  };
  stopped = async (id: bigint, agent: Uint8Array) => {
    waited = text("notice");
    return fate ?? ((await this.look(id))?.programs.some((one) => !one.per_minute && String(one.agent) === String(agent)) ? "stopped" : undefined);
  };
  close = async (id: bigint) => {
    closes.push(id);
    if (refuses) throw new Error(refuses);
    now = over();
  };
  returned = async () => isSeen;
  broke = async ({ session }: Place) => (compared.push(session), isBroken);
} } });
/** What the session did with the stop, if it didn't do it, and what the page said while it waited for that. */
let fate: "refused" | undefined;
let waited = "";
/** Whether the page can see what Stellar pays back. */
let isSeen: boolean | "too old" = true;
/** Whether Stellar gave the budget to another session. */
let isOfAnother = false;
/** Whether Stellar says that more was spent than was signed. */
let isBroken = false;
/** The budgets that it was asked to put money into, and how much, and those whose session was looked at before that. */
const funds: [bigint, bigint][] = [], checks: bigint[] = [];
/** The budgets that it was asked about. */
const compared: bigint[] = [];
/** The programs that it was asked to stop, and those that the contract refuses since, by their place in the budget. */
const stops: unknown[] = [];
let refused: number[] = [];
let spending = 0;
/** Whether the program that started last may pay now. */
let mayPay = async () => false;
/** Tells the page what became of its program's payment. */
let sent: (id: bigint, order: bigint, isPaid: boolean | undefined) => void;
/** Counts those that started since the page came. */
let nth = 0;
/** What the contract says once the budget is done. */
let refuses = "";
modules.method(Program.prototype, "spend", async (_id: bigint, _amount: bigint, { isOn, may, told }: { isOn: () => boolean; may: typeof mayPay; told: { sent: typeof sent } }) => {
  spending++;
  [mayPay, sent] = [may, told.sent];
  const which = nth++ % (now?.programs.length ?? 1);
  while (isOn() && !refuses && !refused.includes(which)) await wait(2);
  spending--;
  if (refuses || refused.includes(which)) throw new Error(refuses || "Stopped");
});

// The last page stops asking the shop too, or the process never ends.
after(() => { passed += 11_000; });
let visits = 0;
const again = async () => watch.show(await watch.read());
const GOES_ON = `budget-running-${app}`;
const OPENING = `budget-opening-${app}`;
/** Opens the page with this budget on the session, kept in this browser or not. In a new tab, or in the one that already spent this. */
async function visit(budget: typeof now, kept?: Place, more: Partial<typeof does> = {}, goesOn?: string | null) {
  // The page before this one stops asking the shop, or the process never ends.
  passed += 11_000;
  if (goesOn) sessionStorage.setItem(GOES_ON, goesOn);
  else sessionStorage.removeItem(GOES_ON);
  [refused, nth] = [[], 0];
  [now, place, refuses, elements, others, programs, ended, sold] = [budget, kept, "", new Map(), {}, [], [], {}];
  sign = () => ({ app, address: toBase58(shop), at: Date.now() + ahead });
  const nothing = async () => {};
  does = { open: nothing, fund: nothing, find: nothing, end: nothing, ...more };
  Object.assign(part("amount"), { value: "5" });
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
  assert.equal(text("add"), "Add the 5 XLM you signed for");
  assert.equal(text("none"), "Nothing bought yet.");
});

test("a budget without money that another browser opened can only be ended here", async () => {
  await visit({ ...waiting(), from: address(5) }, { id: 0n, session: 7n });
  assert.match(text("state"), /^You opened this budget in another browser, and only that one can add its first money\./);
  assert.deepEqual([part("add").hidden, part("there").hidden, works("end"), text("pace")], [true, true, true, ""]);
});

test("only the browser that opened a budget offers to add what is missing", async () => {
  await visit({ ...running(), total: 9n * TOKEN }, mine);
  assert.deepEqual([part("add").hidden, works("add")], [false, true]);
  await visit({ ...running(), total: 9n * TOKEN, from: address(5) }, mine);
  assert.deepEqual([part("add").hidden, works("add")], [true, false]);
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
  outside();
  does.open = async () => { [now, place] = [running(), { id: 0n, session: 7n }]; };
  await part("open").click();
  assert.deepEqual([text("notice"), text("pace")], ["", "Waiting for your program to pay."]);
  now = over();
  await again();
  assert.equal(text("notice"), "");
  await again();
  assert.equal(text("state"), "The last budget shown here is over. It spent 1 XLM. The other 4 XLM has arrived in your Stellar account.");
});

test("what was said of a withdrawal stays when the budget is over", async () => {
  await visit(running());
  sayOfMoney("20 XLM has arrived at your account.");
  now = over();
  await again();
  assert.equal(text("notice"), "20 XLM has arrived at your account.");
});

test("an outside program that pays nothing has spent it all, is at the limit, or is waited for", async () => {
  const outside = { id: 0n, session: 7n };
  await visit(running(), outside);
  assert.equal(text("pace"), "Waiting for your program to pay.");
  now = { ...running(), programs: [one({ full_at: at(60) })] };
  await again();
  assert.equal(text("pace"), "Your program is at the limit, which refills over a minute.");
  now = { ...running(), left: 0n, spent: 5n * TOKEN };
  await again();
  assert.equal(text("pace"), "Your program has spent the budget.");
  now = { ...running(), left: TOKEN / 200n };
  await again();
  assert.equal(text("pace"), "Less is left than the 0.01 XLM that a purchase costs, so your program can't buy anything more.");
  // All of it can be spent now, and no less is shown than was signed.
  now = { ...running(), left: 150_000n, programs: [one({ per_minute: 150_000n })] };
  await again();
  assert.deepEqual([text("left"), text("can"), text("now")], ["0.015", "0.015", "of 0.015 XLM it can spend now"]);
  now = { ...running(), programs: [one({ per_minute: 199_000n, full_at: at(1) })] };
  await again();
  assert.equal(text("can"), "0.01");
  // Its timer was late.
  now = { ...running(), ends: at(-10) };
  await again();
  assert.deepEqual([text("pace"), part("close").hidden], ["The budget's time is up.", false]);
});

test("one tab spends at a time, and one that was stopped can start again", async () => {
  await visit(running(), mine);
  held.add(`budget-${app}-7`);
  // Before this tab has seen that.
  await part("run").click();
  await until(() => text("pace") !== "" && part("run").hidden);
  assert.equal(spending, 0);
  assert.deepEqual([text("pace"), part("run").hidden], ["The program runs in another tab of yours.", true]);
  held.clear();
  await again();
  assert.deepEqual([text("pace"), part("run").hidden], ["", false]);
  await part("run").click();
  await part("run").click();
  await part("run").click();
  await until(() => spending > 0);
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
  await until(() => spending === 0);
  assert.match(text("state"), /^The last budget shown here is over\./);
});

test("a budget takes no more than was signed, and what is missing of that can be added", async () => {
  await visit(running(), mine);
  assert.deepEqual([part("add").hidden, works("add"), part(".plan").hidden], [true, false, true]);
  // Also once some of it is spent.
  now = { ...running(), left: 2n * TOKEN, spent: 3n * TOKEN };
  await again();
  assert.deepEqual([part("add").hidden, works("add")], [true, false]);
  now = { ...running(), left: TOKEN, spent: 3n * TOKEN };
  await again();
  assert.deepEqual([text("add"), works("add")], ["Add the 1 XLM you signed for", true]);
  // Whatever stands in the field.
  part("amount").value = "3";
  const added: bigint[] = [];
  does.fund = async (amount?: bigint) => { added.push(amount!); };
  isOfAnother = true;
  await part("add").click();
  assert.deepEqual([added, text("notice")], [[], "Stellar gave your budget to another session"]);
  isOfAnother = false;
  const seenLately = async (asks: () => void) => {
    asks();
    asked = text("notice");
    throw new Told("Somebody else may be able to spend from it.");
  };
  let asked = "";
  Object.assign(who, { seenLately });
  await part("add").click();
  assert.deepEqual([added, asked, text("notice")], [[], "Confirm it.", "Somebody else may be able to spend from it."]);
  Object.assign(who, { seenLately: undefined });
  await part("add").click();
  assert.deepEqual(added, [TOKEN]);
  part("amount").value = "5";
});

test("a session that spent more than was signed is named, once Stellar says so", async () => {
  isBroken = true;
  await visit(over(), mine);
  await until(() => /refuses/.test(text("state")));
  assert.match(text("state"), /The session says that it spent more than the limits you signed allow, and Stellar refuses that\.$/);
  isBroken = false;
});

test("Stellar is asked about the budget that was read, also if another tab opens one meanwhile", async () => {
  await visit(running(), mine);
  now = over();
  const read = await watch.read();
  [now, place, compared.length] = [running(), { ...mine, session: 8n }, 0];
  watch.show(read);
  assert.deepEqual(compared, [7n]);
  now = over();
  await again();
  assert.deepEqual(compared, [7n, 8n]);
});

test("money that is added takes away that the budget is spent", async () => {
  await visit({ ...running(), left: TOKEN }, mine);
  await part("run").click();
  refuses = "NotEnough";
  await until(() => /Less is left than a purchase costs/.test(text("pace")));
  await part("add").click();
  assert.deepEqual([text("pace"), text("notice")], ["", "The money is in. Start the program to go on."]);
});

const until = async (is: () => boolean) => { while (!is()) await wait(5); };

test("what comes back is shown in full, also if it is less than a hundredth", async () => {
  await visit({ ...over(), spent: 5n * TOKEN - 50_000n, returned: 50_000n }, { id: 0n, session: 7n });
  assert.match(text("state"), /It spent 4\.995 XLM\. The other 0\.005 XLM /);
});

test("money from another tab or device takes away that too little is left", async () => {
  await visit({ ...running(), left: TOKEN }, mine);
  await part("run").click();
  refuses = "NotEnough";
  await until(() => /Less is left/.test(text("pace")));
  now = { ...running(), left: 9n * TOKEN };
  await again();
  assert.equal(text("pace"), "");
});

test("why the program stopped is said only of the budget that it spent", async () => {
  await visit(running(), mine);
  await part("run").click();
  refuses = "TooLate";
  await until(() => !!text("pace").match(/time is up/));
  now = over();
  await again();
  assert.match(text("pace"), /^The program stopped\. The budget's time is up\./);
  await until(() => works("open"));
  does.open = async () => { [now, place] = [waiting(), { ...mine, session: 8n }]; };
  does.fund = async () => { throw new NotTaken("Nothing was sent: the session did not answer"); };
  await part("open").click();
  assert.deepEqual([part(".live").hidden, text("pace")], [false, ""]);
});

test("a budget whose answer was lost is found, and no second one is offered meanwhile", async () => {
  await visit(undefined);
  let opened = 0, asked = 0;
  does.open = async () => {
    opened++;
    throw new NoAnswer("Stellar may have taken the call");
  };
  // The first is the look before it is signed.
  does.find = async () => { if (++asked === 3) [now, place] = [waiting(), mine]; };
  const pressed = part("open").click();
  await until(() => asked === 2);
  assert.ok(!works("open"));
  assert.equal(text("notice"), "No answer yet. Looking if your budget is open");
  await pressed;
  assert.deepEqual([opened, text("notice"), part("open").hidden, works("add")], [1, "Your budget is open.", true, true]);
});

test("one that Stellar has and the session not yet is waited for", async () => {
  let isHere = false;
  await visit(undefined, undefined, { find: async () => { [now, place] = [isHere ? running() : undefined, mine]; isHere = true; } });
  await until(() => !!text("state"));
  assert.deepEqual([text("state"), works("open")], ["Your budget is on its way from Stellar to the session.", false]);
  await until(() => !text("state"));
  assert.deepEqual([part("open").hidden, works("end")], [true, true]);
});

test("a budget that they open in another browser shows here once it gets money, and that of somebody else is left alone", async () => {
  await visit(undefined);
  let looks = 0;
  does.find = async () => { looks++; place = { id: 3n, session: 9n }; };
  others = { 8: { ...running(), owner: toEngine("GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H") }, 9: running() };
  watch.take([{ funded: 8n }]);
  await wait(20);
  assert.deepEqual([looks, works("open")], [0, true]);
  watch.take([{ funded: 9n }, { funded: 9n }]);
  await until(() => works("end"));
  assert.deepEqual([looks, part("open").hidden], [1, true]);
});

test("money that comes while Stellar is asked for budgets shows at once", async () => {
  has = 0n;
  let answer = () => {};
  await visit(undefined, undefined, { find: () => new Promise((done) => { answer = done; }) });
  await until(() => text("has") === "0");
  has = 100n * TOKEN;
  changed();
  await until(() => text("has") === "100");
  assert.ok(works("out") && !works("open"));
  answer();
  // It looks once more, as that may have come after Stellar was asked.
  await wait(10);
  assert.ok(!works("open"));
  answer();
  await until(() => works("open"));
});

test("a budget that Stellar is late to tell of is looked for again once something happens to it", async () => {
  await visit(undefined);
  others = { 9: running() };
  let looks = 0;
  does.find = async () => { if (++looks === 2) place = { id: 3n, session: 9n }; };
  watch.take([{ funded: 9n }]);
  await until(() => looks === 1 && works("open"));
  await wait(5);
  watch.take([{ funded: 9n }]);
  await until(() => works("end"));
  assert.equal(looks, 2);
});

test("what was pressed before the sign-in is pressed again, also if the look takes a while and something happens meanwhile", async () => {
  wanted = JSON.stringify({ amount: "3", time: "60", programs: [["2", ""]] });
  let opened = 0, looks = 0;
  void visit(undefined, undefined, { find: async () => { looks++; await wait(100); }, open: async () => { opened++; } });
  for (const at of [1, 2]) {
    await until(() => looks === at);
    changed();
  }
  await until(() => opened === 1 && spending === 1);
  wanted = undefined;
  refuses = "NotHere";
  await until(() => spending === 0);
});

test("a comma in the amount or in the limit is a decimal comma or refused, and never left out", async () => {
  const opened: Terms[] = [];
  const press = async (amount: string, limit: string) => {
    await visit(undefined, undefined, { open: async () => { throw new Error("far enough"); } });
    Object.assign(part("amount"), { value: amount });
    only(limit);
    await part("open").click();
    await wait(100);
    return text("notice");
  };
  opens = (terms) => opened.push(terms);
  await press("1,5", "0,5");
  assert.deepEqual(opened.map(({ total, programs }) => [total, programs]), [[TOKEN * 3n / 2n, [{ perMinute: TOKEN / 2n, agent: undefined, to: shop }]]]);
  assert.match(await press("1,500", "1"), /without a comma/);
  assert.match(await press("5", "1,000"), /without a comma/);
  assert.equal(opened.length, 1);
  opens = undefined;
});

test("what an older page kept of the fields is filled in, and the others stay as they are", async () => {
  wanted = JSON.stringify(["3", "2", "60"]);
  let opened = 0;
  await visit(undefined, undefined, { open: async () => { opened++; } });
  wanted = undefined;
  assert.deepEqual([part("amount").value, part("time").value, rows().map(({ limit, agent }) => [limit.value, agent.value])], ["3", "60", [["2", ""]]]);
  await until(() => opened === 1 && spending === 1);
  refuses = "NotHere";
  await until(() => spending === 0);
});

test("a budget that a reload finds just after its money starts its program, and one without money waits", async () => {
  await visit(undefined);
  does.open = async () => { [now, place] = [waiting(), mine]; };
  // The page is gone before it hears of the answer.
  does.fund = () => new Promise(() => {});
  void part("open").click();
  await until(() => !!sessionStorage.getItem(GOES_ON));
  const kept = sessionStorage.getItem(GOES_ON);
  await visit(waiting(), mine, {}, kept);
  await wait(20);
  assert.deepEqual([spending, text("pace")], [0, ""]);
  // It lands after all.
  now = running();
  await again();
  await until(() => spending === 1);
  await part("run").click();
  await until(() => spending === 0);
  await visit(running(), mine, {}, kept);
  await until(() => spending === 1);
  await again();
  await part("run").click();
  await until(() => spending === 0);
});

test("a budget that it hears of while it looks is not missed", async () => {
  let [looks, answer] = [0, () => {}];
  await visit(undefined, undefined, { find: async () => {
    if (++looks === 1) return new Promise((done) => { answer = done; });
    place = { id: 3n, session: 9n };
  } });
  await until(() => looks === 1);
  others = { 9: running() };
  watch.take([{ funded: 9n }]);
  await wait(10);
  answer();
  await until(() => works("end"));
  assert.deepEqual([looks, part("open").hidden], [2, true]);
});

test("right before a budget is signed it looks for one that was opened elsewhere", async () => {
  await visit(undefined);
  let opened = 0;
  does.open = async () => { opened++; };
  does.find = async () => { [now, place] = [waiting(), { id: 3n, session: 9n }]; };
  await part("open").click();
  assert.deepEqual([opened, text("notice"), part("open").hidden], [0, "You already have an open budget.", true]);
});

test("while a tab's program spends a budget the tab shows, stops and ends that one, also if another tab opens one meanwhile", async () => {
  await visit(undefined);
  does.open = async () => { [now, place] = [waiting(), mine]; };
  does.fund = async () => {
    others = { 7: running(), 8: waiting() };
    place = { ...mine, session: 8n };
  };
  await part("open").click();
  await until(() => spending === 1);
  await again();
  assert.deepEqual([programs, text("run"), text("pace")], [[7n], "Stop the program", "It runs while this page is open."]);
  does.end = async () => { others[7] = over(); };
  await part("end").click();
  await until(() => spending === 0);
  assert.deepEqual(ended, [7n]);
  // Then the newest of this browser.
  await until(() => text("until") === "Closes in");
  assert.deepEqual([text("run"), text("pace"), works("end")], ["Start the program", "", true]);
});

test("each press goes to the budget on the page with its own terms, also if another tab opened one since", async () => {
  const shown = { ...running(), total: 9n * TOKEN, programs: [one(), one({ agent: address(2) })] };
  /** Shows the one, has another tab open the other, and presses before the page has read that. */
  const press = async (id: string, budget = shown) => {
    await visit(budget, mine);
    others = { 7: budget, 8: { ...running(), total: 6n * TOKEN, programs: [one({ agent: address(2) })] } };
    place = { ...mine, id: 1n, session: 8n, keys: [new Uint8Array(32).fill(1)] };
    does.end = async () => { others[7] = over(); };
    for (const all of [funds, checks, ended, closes, stops]) all.length = 0;
    await part(id).click();
  };
  await press("add");
  assert.deepEqual([funds, checks], [[[7n, 4n * TOKEN]], [7n]]);
  await press("end");
  assert.deepEqual(ended, [7n]);
  await press("stop1");
  assert.deepEqual(stops, [[7n, address(1)]]);
  await press("close", { ...shown, ends: at(-60) });
  assert.deepEqual(closes, [7n]);
  await press("run");
  await until(() => spending === 1);
  assert.deepEqual(programs, [7n]);
  await part("run").click();
  await until(() => spending === 0);
});

test("a program that starts is not held up by a later budget that the page was just reading", async () => {
  await visit(running(), mine);
  others = { 7: running(), 8: { ...running(), left: 3n * TOKEN } };
  place = { ...mine, id: 1n, session: 8n };
  const late = await watch.read();
  await part("run").click();
  await until(() => spending === 1);
  watch.show(late);
  assert.equal(await mayPay(), true);
  await part("run").click();
  await until(() => spending === 0);
});

test("a budget that they open starts its program, also if the page shows another tab's later one by then", async () => {
  await visit(undefined);
  only("1");
  does.open = async () => { [now, place] = [waiting(), mine]; };
  does.fund = async () => {
    others = { 7: running(), 8: { ...running(), left: 3n * TOKEN } };
    place = { ...mine, id: 1n, session: 8n };
  };
  await part("open").click();
  await until(() => spending === 1);
  await wait(20);
  assert.equal(await mayPay(), true);
  await part("run").click();
  await until(() => spending === 0);
});

test("money that is added is said to be in the budget it went to, also if the page shows a later one since", async () => {
  await visit(waiting(), mine, { fund: async () => {
    others = { 7: running(), 8: running() };
    place = { ...mine, id: 1n, session: 8n, keys: [new Uint8Array(32).fill(1)] };
    await again();
  } });
  await part("add").click();
  assert.equal(text("notice"), "About your budget of 5 XLM, which isn't the one on this page now: The money is in.");
});

test("whatever comes of a press names the budget it was for while the page shows another, and says it plainly once that one is back", async () => {
  const both = { ...running(), programs: [one(), one({ agent: address(2) })] };
  /** Another tab opens the next one while Stellar and the session act on this. */
  const opens = (since: Partial<typeof both>) => async () => {
    others = { 7: { ...both, ...since }, 8: both };
    place = { ...mine, id: 1n, session: 8n };
  };
  await visit(both, mine, { stop: opens({ programs: [one({ per_minute: 0n }), both.programs[1]!] }) });
  await part("stop1").click();
  const about = "About your budget of 5 XLM, which isn't the one on this page now: ";
  assert.equal(text("notice"), `${about}Program 1 is stopped for good.`);
  await visit(both, mine, { end: opens({ over: true, left: 0n }) });
  await part("end").click();
  assert.equal(text("notice"), `${about}It's over.`);

  // Sent back, still waited for, or refused by Stellar: Stop is for the other budget by then.
  const back = "This page shows it again once the one shown now is over.";
  const still = "Program 1 can go on within its limit. Stop on this page is now for another budget.";
  for (const [how, there, here] of [
    ["refused", `Program 1 isn't stopped: the session sent your request back, as it does when it's full. ${still} ${back}`, /it's full\. Press Stop again in a minute\. Until this page shows/],
    [undefined, `Stellar has your request, but the session hasn't acted on it, and may still send it back. ${still} ${back}`, /^Stellar has your request, .* send it back\. Until this page shows/],
  ] as const) {
    await visit(both, mine, { stop: async () => { await opens({})(); return { how }; } });
    await part("stop1").click();
    assert.match(text("notice"), here);
    // The page hears of the other one only now.
    await again();
    assert.equal(text("notice"), about + there);
    // The later one is over, and the page finds this one again.
    [others, place] = [{ 7: both, 8: { ...both, over: true } }, mine];
    await again();
    assert.match(text("notice"), here);
  }
  await visit(both, mine, { end: async () => {
    await opens({})();
    throw new NotTaken("Nothing was sent: the session did not answer");
  } });
  await part("end").click();
  await again();
  assert.match(text("notice"), /^About your budget of 5 XLM, .* nothing was sent.* once the one shown now is over\.$/i);

  // Another browser's older one comes on show only after the press is through.
  await visit(both, mine, { end: async () => { now = over(); } });
  await part("end").click();
  assert.equal(text("notice"), "");
  others = { 8: both };
  place = { id: 1n, session: 8n };
  await again();
  assert.equal(text("notice"), `${about}It's over.`);
});

test("after a reload the program goes on, also if the clock here is fast", async () => {
  ahead = 300_000;
  await visit(running(), mine, {}, "7");
  await until(() => spending === 1);
  await again();
  await part("run").click();
  await until(() => spending === 0);
});

const second = (order: number, at: number) => ({ by: toBase58(address(1)), order: String(order), second: at, low: at, high: at + 0.5 });
const got = (count: number, paid = count) => ({ first: 60, last: 59 + count, low: 60, high: 60 + count, count, paid: String(BigInt(paid) * PRICE), block: String(count), bought: Array.from({ length: count }, (_, i) => second(i, 60 + i)) });

test("the page shows what the shop has answered, each purchase once, and asks until it has all", async (t) => {
  // Pages of the tests before still ask for theirs.
  await visit(undefined);
  const rows: string[] = [];
  Object.assign(part("orders"), { prepend: (row: { cells: string[] }) => rows.push(row.cells.join(" ")) });
  const { createElement } = document;
  t.after(() => Object.assign(document, { createElement }));
  Object.assign(document, { createElement: () => {
    const cells: string[] = [];
    return Object.assign(element(), { cells, append: (...all: { textContent: string }[]) => cells.push(...all.map(({ textContent }) => textContent)) });
  } });
  [now, place, asked] = [{ ...running(), spent: 2n * PRICE }, { ...mine, session: 70n }, []];
  await again();
  await until(() => asked.some((url) => url.endsWith("/70.json")));
  assert.deepEqual([asked.filter((url) => url.endsWith("/70.json")), rows, text("none"), part("none").hidden], [[`/shop/${app}/70.json`], [], "The shop's answers aren't here yet.", false]);
  sold[`/shop/${app}/70.json`] = got(1);
  await until(() => rows.length === 1);
  assert.deepEqual([rows, part("none").hidden, text("got")], [["00:01:00 $60.00 to $60.50"], true, "This budget has bought 1 second, 00:01:00 UTC, $60.00 to $61.00."]);
  sold[`/shop/${app}/70.json`] = got(2);
  await until(() => rows.length === 2);
  assert.equal(rows[1], "00:01:01 $61.00 to $61.50");
  // It has all that was paid for, and asks for no more until there is more.
  const count = () => asked.filter((url) => url.endsWith("/70.json")).length, before = count();
  await wait(600);
  await again();
  assert.equal(count(), before);
  now = { ...running(), spent: 12n * PRICE };
  sold[`/shop/${app}/70.json`] = got(12);
  await again();
  await until(() => rows.length === 10);
  assert.equal(rows[2], "00:01:04 $64.00 to $64.50", "only the newest eight");
  // The next budget begins with none of it.
  [now, place] = [{ ...running(), spent: 0n }, { ...mine, session: 8n }];
  await again();
  assert.deepEqual([text("got"), text("none")], ["", "Nothing bought yet."]);
});

test("the page's program stops for want of answers also if the session's events don't come", async () => {
  await visit({ ...running(), left: 4n * TOKEN }, mine, {}, "7");
  await until(() => spending === 1);
  // It reads again after a second at the earliest, and then sees what was paid.
  for (let i = 0; i < 9; i++) sent(7n, 1n, true);
  sent(7n, 1n, false);
  assert.equal(await mayPay(), true);
  sent(7n, 1n, undefined);
  assert.equal(await mayPay(), false, "one without an answer may be paid");
  now = { ...running(), left: 4n * TOKEN, spent: 9n * PRICE };
  passed += 1100;
  await until(() => text("spent") === "0.09" || (void mayPay(), false));
  assert.equal(await mayPay(), true);
  now = { ...now, spent: 10n * PRICE };
  sent(7n, 1n, true);
  passed += 1100;
  await until(() => text("spent") === "0.1" || (void mayPay(), false));
  assert.equal(await mayPay(), false);
  await part("run").click();
  await until(() => spending === 0);
});

test("a shop whose clock is off is open from its second sign of life on, and closed once no more come", async () => {
  await visit({ ...running(), left: 4n * TOKEN }, mine, {}, "7");
  await until(() => spending === 1);
  const signed = (at: number) => { sign = () => ({ app, address: toBase58(shop), at }); };
  const later = (ms: number) => { [ahead, passed] = [ahead + ms, passed + ms]; };
  // An hour behind.
  signed(Date.now() - 3_600_000);
  later(60_000);
  assert.equal(await mayPay(), true);
  later(60_000);
  assert.equal(await mayPay(), false, "the same one again says nothing");
  signed(0);
  later(6000);
  assert.equal(await mayPay(), false, "one that only starts is not open yet");
  signed(Date.now() - 3_500_000);
  later(6000);
  assert.equal(await mayPay(), true);
  await part("run").click();
  await until(() => spending === 0);
  ahead = 0;
});

test("a budget that pays another shop is not spent, also after a reload, and says so", async () => {
  await visit({ ...over(), programs: [one({ to: address(5) })] }, mine);
  await until(() => !part("there").hidden);
  asked = [];
  await again();
  assert.deepEqual([part("none").hidden, asked, text("there")], [true, [], "This budget paid a shop that isn't there any more. What it bought doesn't show here."]);
  await visit({ ...running(), programs: [one(), one({ agent: address(2), to: address(5) })] }, mine, {}, "7");
  await until(() => !part("there").hidden);
  await wait(20);
  assert.deepEqual([spending, works("run"), works("add"), works("end")], [0, false, false, true]);
  assert.equal(text("there"), "This budget pays a shop that isn't there any more. End it to get the rest back.");
});

test("the page's program pays only while the shop is open and has answered all but a few, and then goes on", async () => {
  // Some of the total is still missing.
  await visit({ ...running(), left: 4n * TOKEN }, mine);
  await until(() => works("run") && works("add"));
  await part("run").click();
  await until(() => spending === 1);
  assert.equal(await mayPay(), true);
  now = { ...running(), left: 4n * TOKEN, spent: 10n * PRICE };
  await again();
  assert.equal(await mayPay(), false);
  passed += 4000;
  await again();
  assert.equal(text("pace"), "The program waits until the shop has answered its last 10 payments.");
  passed += 60_000;
  await again();
  assert.match(text("pace"), /10 payments\. If that takes too long, end the budget to get the rest back\.$/);
  // The shop can't answer them any more, and says so.
  const paid = now!.spent;
  sold[`/shop/${app}/7.json`] = { ...got(0), missed: String(paid) } as never;
  while (!(await mayPay())) await again().then(() => wait(5));
  assert.equal(text("got"), "10 payments were missed while the shop was away, and aren't paid back.");
  assert.equal(part("none").hidden, true);
  sold[`/shop/${app}/7.json`] = got(1);
  // After a while it asks only now and then.
  while (!(await mayPay())) await again().then(() => wait(5));
  // It gives no more signs of life.
  const last = sign!();
  sign = () => last;
  // It asks for the shop itself, as a hidden tab's timers are late.
  [ahead, passed] = [ahead + 60_000, passed + 6000];
  assert.equal(await mayPay(), false);
  await again();
  assert.deepEqual([text("pace"), works("add"), works("run")], ["The program pays nothing until the shop is back.", false, true]);
  await part("run").click();
  await until(() => spending === 0);
  assert.equal(works("run"), false);
  ahead = 0;
});

test("answers that never come are given up a minute after the budget is over", async () => {
  for (const [has, said] of [
    [undefined, "The shop has no answers for this budget. It keeps them for four days."],
    [got(2), "The shop didn't answer 1 payment of this budget. They aren't paid back."],
  ] as const) {
    await visit({ ...over(), spent: 3n * PRICE }, mine);
    if (has) sold[`/shop/${app}/7.json`] = has;
    await until(() => text("none") === "The shop's answers aren't here yet." && (!has || text("got") !== ""));
    passed += 61_000;
    for (; text("none") !== said; await wait(5)) await again();
    assert.equal(part("none").hidden, false);
    // Pages of the tests before ask a last time.
    await wait(600);
    asked = [];
    await wait(600);
    await again();
    assert.deepEqual(asked, []);
  }
});

test("no budget is opened while the shop is closed, and it is looked for once more first", async () => {
  await visit(undefined);
  outside();
  let opened = 0;
  does.open = async () => { opened++; [now, place] = [waiting(), mine]; };
  // The last sign that it gave.
  const last = sign!();
  for (const its of [undefined, () => last, () => ({ app: "another", address: toBase58(shop), at: Date.now() })]) {
    sign = its;
    await part("open").click();
    // What it heard before still counts for a while.
    if (its === undefined) assert.equal(opened, 1);
    else assert.match(text("notice"), /^The shop is closed right now/);
    [now, place] = [undefined, undefined];
    ahead += 60_000;
    await again();
  }
  assert.equal(opened, 1);
  assert.equal(text("none"), "The shop is closed right now. This page keeps looking.");
  ahead = 0;
});

test("if the page can't see the rest arrive, it says where to look", async () => {
  isSeen = false;
  await visit(running(), { id: 0n, session: 7n });
  now = over();
  for (await again(); !/can't see/.test(text("state")); await again()) await wait(5);
  assert.match(text("state"), /The other 4 XLM goes back to your Stellar account\. This page can't see if it's there yet, so look at your account\.$/);
  isSeen = "too old";
  await visit(over(), { id: 0n, session: 7n });
  for (await again(); !/longer ago/.test(text("state")); await again()) await wait(5);
  assert.match(text("state"), /The other 4 XLM goes back to your Stellar account\. That was longer ago than this session keeps, so look at your account to see it there\.$/);
  isSeen = true;
});

test("the form can't be changed from the press until that has ended, however it ends", async (t) => {
  t.after(() => { [isIn, opens] = [true, undefined]; });
  let locks: boolean[] = [];
  const isLocked = () => part(".plan").inert;
  for (const [why, open] of [
    ["opened", async () => { [now, place] = [running(), { id: 0n, session: 7n }]; }],
    ["declined", async () => { throw new NotTaken("You did not confirm it, so nothing was signed"); }],
    ["failed", async () => { throw new Error("Stellar is busy"); }],
  ] as const) {
    await visit(undefined);
    does.find = async () => { locks.push(isLocked()); };
    does.open = async () => { locks.push(isLocked()); await open(); };
    locks = [isLocked()];
    outside();
    await part("open").click();
    assert.deepEqual([locks[0], locks.slice(1).every(Boolean), locks.length > 2, isLocked()], [false, true, true, false], why);
  }
  isIn = false;
  await visit(undefined);
  signsIn = async () => { locks = [isLocked()]; throw new NotSignedIn("The dialog was closed"); };
  await part("open").click();
  assert.deepEqual([locks, isLocked()], [[true], false], "nobody signed in");
});

test("on a slow link a passkey is asked for on the second press, also if a look failed", async () => {
  who.how = "passkey";
  for (const fails of [false, true]) {
    await visit(undefined);
    let [opened, asked] = [0, 0];
    does.open = async () => {
      opened++;
      [now, place] = [running(), { id: 0n, session: 7n }];
    };
    does.find = async () => {
      if (asked++ === 0 && fails) throw new Error("Stellar is busy");
      // The look itself, or the pause after the one that failed.
      passed += 2100;
    };
    outside();
    await part("open").click();
    assert.deepEqual([opened, text("notice")], [0, "Ready. Press Approve, and your device asks for your passkey."]);
    const before = asked;
    // The button names what they are about to sign, to the last digit.
    only("0.0190001");
    Object.assign(part("time"), { selectedOptions: [{ text: "5 minutes" }] });
    await again();
    assert.equal(text("open"), "Approve 5 XLM in all, 0.0190001 at once, for 5 minutes");
    await part("open").click();
    assert.deepEqual([opened, asked, text("notice")], [1, before, ""]);
  }
  who.how = "wallet";
});

test("whoever makes a passkey and closes the view of their money goes on, also after two reloads", async (t) => {
  const READY = "Ready. Press Approve, and your device asks for your passkey.";
  t.after(() => { [isIn, who.how] = [true, "wallet"]; sessionStorage.removeItem(OPENING); });
  let opened = 0;
  const slow = { find: async () => { passed += 2100; }, open: async () => { opened++; [now, place] = [running(), { id: 0n, session: 7n }]; } };
  [isIn, who.how] = [false, "passkey"];
  await visit(undefined);
  Object.assign(does, slow);
  signsIn = async () => { isIn = true; throw new NotSignedIn("The dialog was closed"); };
  Object.assign(part("amount"), { value: "3" });
  outside();
  await part("open").click();
  assert.deepEqual([opened, text("notice")], [0, READY]);
  for (const _ of [1, 2]) {
    await visit(undefined, undefined, slow);
    await until(() => text("notice") === READY);
    assert.deepEqual([opened, part("amount").value, rows()[0]!.agent.value], [0, "3", toBase58(address(20))]);
  }
  await part("open").click();
  assert.deepEqual([opened, sessionStorage.getItem(OPENING)], [1, null]);
});

test("an open that was refused is not pressed again by a reload", async (t) => {
  t.after(() => { [isIn, who.how, ahead] = [true, "wallet", 0]; sessionStorage.removeItem(OPENING); });
  [isIn, who.how] = [false, "passkey"];
  await visit(undefined);
  const last = sign!();
  [sign, ahead] = [() => last, ahead + 60_000];
  signsIn = async () => { isIn = true; };
  await part("open").click();
  assert.match(text("notice"), /^The shop is closed right now/);
  assert.equal(sessionStorage.getItem(OPENING), null);
});

test("a reload opens nothing for whoever didn't sign in, has a wallet, or has a budget since", async (t) => {
  t.after(() => { [isIn, who.how] = [true, "wallet"]; sessionStorage.removeItem(OPENING); });
  let opened = 0;
  const open = async () => { opened++; };
  const kept = () => sessionStorage.getItem(OPENING);
  for (const how of ["nobody", "wallet"]) {
    isIn = false;
    await visit(undefined, undefined, { open });
    signsIn = async () => { isIn = how === "wallet"; throw new NotSignedIn("The dialog was closed"); };
    await part("open").click();
    assert.deepEqual([kept(), text("notice")], [null, ""], how);
    sessionStorage.setItem(OPENING, JSON.stringify({ amount: "3", time: "60", programs: [["2", ""]] }));
    await visit(undefined, undefined, { open });
    assert.deepEqual([kept(), part("amount").value], [null, "5"], how);
  }
  [isIn, who.how] = [true, "passkey"];
  sessionStorage.setItem(OPENING, JSON.stringify({ amount: "3", time: "60", programs: [["2", ""]] }));
  await visit(running(), { id: 0n, session: 7n }, { open });
  assert.deepEqual([kept(), text("notice"), opened], [null, "You already have an open budget.", 0]);
});

test("after a budget that wasn't signed, or for somebody else, it looks again", async () => {
  who.how = "passkey";
  await visit(undefined);
  let asked = 0;
  does.open = async () => { throw new NotTaken("You did not confirm it, so nothing was signed"); };
  does.find = async () => { if (!asked++) passed += 2100; };
  await part("open").click();
  await part("open").click();
  assert.equal(asked, 1);
  await part("open").click();
  assert.equal(asked, 2);
  does.find = async () => {
    asked++;
    passed += 2100;
  };
  await part("open").click();
  const { address: mine } = who;
  who.address = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
  await part("open").click();
  assert.equal(asked, 4);
  // Something happened that it may have missed.
  changed();
  await until(() => asked === 5 && works("open"));
  await part("open").click();
  assert.equal(asked, 6);
  Object.assign(who, { address: mine, how: "wallet" });
});

test("a budget that they opened elsewhere meanwhile ends the one that waits for the second press", async (t) => {
  t.after(() => { who.how = "wallet"; });
  sessionStorage.removeItem(OPENING);
  who.how = "passkey";
  await visit(undefined);
  does.find = async () => { passed += 2100; };
  await part("open").click();
  assert.ok(sessionStorage.getItem(OPENING));
  passed += 31_000;
  does.find = async () => { [now, place] = [running(), { id: 3n, session: 9n }]; };
  await part("open").click();
  assert.deepEqual([text("notice"), sessionStorage.getItem(OPENING)], ["You already have an open budget.", null]);
  now = over();
  await again();
  assert.match(text("state"), /^The last budget shown here is over\. It spent 1 XLM\./);
});

test("money added beside a program in another tab doesn't tell them to start one", async () => {
  sessionStorage.removeItem(GOES_ON);
  held.add(`budget-${app}-7`);
  await visit({ ...running(), left: TOKEN }, mine);
  assert.equal(text("pace"), "The program runs in another tab of yours.");
  await part("add").click();
  assert.deepEqual([spending, text("notice")], [0, "The program has more to spend now."]);
  held.clear();
});

test("amounts that can buy nothing, or that the contract refuses, are told before anything is signed", async () => {
  await visit(undefined);
  let opened = 0;
  does.open = async () => { opened++; };
  for (const [amount, limit, said] of [
    ["0.005", "1", "One purchase costs 0.01 XLM. Put in that or more."],
    ["5", "200000000", "Set \"Most at once\" to 112,589,990.68 XLM or less."],
  ] as const) {
    Object.assign(part("amount"), { value: amount });
    only(limit);
    await part("open").click();
    assert.equal(text("notice"), said);
  }
  assert.equal(opened, 0);
});

test("a budget can be ended until the contract says it's over, whatever the clock here says", async () => {
  await visit({ ...running(), ends: at(-360) }, mine);
  assert.deepEqual([works("end"), works("close")], [true, true]);
  now = over();
  await again();
  assert.deepEqual([works("end"), works("close")], [false, false]);
});

test("a budget whose timer never comes is closed by the page, once it knows the time", async () => {
  const beat = async () => { beats(); await wait(5); };
  await visit({ ...running(), ends: at(-4) }, mine);
  isTold = true;
  await beat();
  assert.deepEqual(closes, [], "its timer may still come");
  isTold = false;
  await visit({ ...running(), ends: at(-10) }, mine);
  await beat();
  assert.deepEqual(closes, [], "the clock here may be wrong");
  isTold = true;
  await beat();
  await beat();
  assert.deepEqual([closes, works("close")], [[7n], false]);
  await visit({ ...running(), ends: at(-10) }, mine);
  refuses = "NotOver";
  await beat();
  await beat();
  assert.deepEqual([closes, works("close"), text("notice")], [[7n, 7n], true, ""], "then it also takes a press");
  refuses = "";
  passed += 5000;
  await beat();
  assert.deepEqual([closes, works("close")], [[7n, 7n, 7n], false], "and is tried again");
  [isTold, refuses] = [false, ""];
});

test("who waits half a minute before the second press has it look again for a budget opened elsewhere", async () => {
  who.how = "passkey";
  await visit(undefined);
  let [asked, opened] = [0, 0];
  does.open = async () => { opened++; };
  does.find = async () => {
    asked++;
    passed += 2100;
  };
  await part("open").click();
  passed += 31_000;
  await part("open").click();
  assert.deepEqual([asked, opened, text("notice")], [2, 0, "Ready. Press Approve, and your device asks for your passkey."]);
  passed += 31_000;
  does.find = async () => { [now, place] = [running(), { id: 3n, session: 9n }]; };
  await part("open").click();
  assert.deepEqual([opened, text("notice")], [0, "You already have an open budget."]);
  who.how = "wallet";
});

test("if a budget whose answer was lost never shows, no money is sent and it says so", async (t) => {
  await visit(undefined);
  let [asked, funded] = [0, 0];
  does.open = async () => { throw new NoAnswer("Stellar may have taken the call"); };
  does.fund = async () => { funded++; };
  does.find = async () => { asked++; };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let isDone = false;
  const pressed = part("open").click().then(() => { isDone = true; });
  for (; !isDone; await turn()) t.mock.timers.tick(100);
  await pressed;
  assert.ok(asked > 2, String(asked));
  assert.deepEqual([funded, spending, text("notice")], [0, 0, "No answer yet. It may still have gone through, so wait a few seconds and look before you try again."]);
  assert.ok(works("open"));
});

test("one budget is signed for several programs, each with its own limit, and those without an address run here", async () => {
  await visit(undefined);
  assert.deepEqual(rows().map(({ limit }) => limit.value), ["1", "0.5", "0.25"]);
  const opened: Terms[] = [];
  opens = (terms) => opened.push(terms);
  rows()[1]!.agent.value = toBase58(address(21));
  Object.assign(part("time"), { selectedOptions: [{ text: "5 minutes" }] });
  await part("open").click();
  assert.deepEqual(opened.map(({ total, programs }) => [total, programs]), [[5n * TOKEN, [
    { perMinute: TOKEN, agent: undefined, to: shop }, { perMinute: TOKEN / 2n, agent: address(21), to: shop }, { perMinute: TOKEN / 4n, agent: undefined, to: shop },
  ]]]);
  opens = undefined;
  await until(() => spending > 0);
  refuses = "NotHere";
  await until(() => spending === 0);
});

test("programs can be added up to eight and taken out down to one, and no two have one address", async () => {
  await visit(undefined);
  assert.ok(works("another"));
  for (let i = 0; i < 6; i++) part("another").onclick();
  await again();
  assert.deepEqual([rows().length, part("another").hidden], [8, true]);
  rows()[1]!.away.onclick();
  await again();
  assert.deepEqual([rows().map(({ limit }) => limit.value), part("another").hidden], [["1", "0.25", "0.25", "0.25", "0.25", "0.25", "0.25"], false]);
  let opened = 0;
  does.open = async () => { opened++; };
  for (const { agent } of rows().slice(2, 4)) agent.value = toBase58(address(21));
  await part("open").click();
  assert.deepEqual([opened, text("notice")], [0, "Two of the programs have the same address. Give each its own."]);
  only("1");
  assert.equal(rows()[0]!.away.hidden, true);
});

/** Three programs that have spent 3 XLM of 5 together, the second of them at its limit. */
const three = () => ({ ...running(), left: 2n * TOKEN, spent: 3n * TOKEN, programs: [
  one({ spent: 2n * TOKEN }), one({ agent: address(2), per_minute: TOKEN / 2n, spent: TOKEN / 2n, full_at: at(60) }), one({ agent: address(3), per_minute: 3n * TOKEN, spent: TOKEN / 2n }),
] });

test("the page shows what each program of a budget spent and can spend, and never more than is left for all", async () => {
  await visit(three(), { ...mine, keys: [1, 2, 3].map(address) });
  await again();
  const each = () => part("each").children.map(({ children }) => children.slice(1).map(({ textContent }) => textContent));
  assert.deepEqual([part("each").hidden, each()], [false, [["Program 1", "2", "1.00 now", "Stop"], ["Program 2", "0.5", "0.00 now", "Stop"], ["Program 3", "0.5", "2.00 now", "Stop"]]]);
  assert.deepEqual([text("left"), text("can"), text("now")], ["2", "2.00", "of 4.5 XLM they can spend now"]);
  now = running();
  await again();
  assert.equal(part("each").hidden, true, "with one program the figures above say it");
});

test("all programs of a budget that run here start and stop together, also once one of them is refused", async () => {
  await visit(three(), { ...mine, keys: [1, 2, 3].map(address) });
  await part("run").click();
  await until(() => spending === 3);
  await again();
  assert.deepEqual([text("run"), text("pace")], ["Stop the programs", "They run while this page is open."]);
  await part("run").click();
  await until(() => spending === 0);
  await again();
  await part("run").click();
  await until(() => spending === 3);
  refuses = "NotEnough";
  await until(() => spending === 0);
  assert.match(text("pace"), /^The programs stopped\. Less is left than a purchase costs/);
});

test("an owner stops one program for good, and the others go on with what's left", async () => {
  const stopped = () => ({ ...three(), programs: three().programs.map((one, i) => (i === 1 ? { ...one, per_minute: 0n } : one)) });
  await visit(three(), { ...mine, keys: [1, 2, 3].map(address) });
  await part("run").click();
  await until(() => spending === 3);
  let asked = "";
  does.stop = async () => {
    asked = text("notice");
    now = stopped();
    refused = [1];
  };
  stops.length = 0;
  await part("stop2").click();
  assert.deepEqual([asked, stops], ["Stopping program 2 on Stellar: approve it in your wallet.", [[7n, address(2)]]]);
  assert.equal(text("notice"), "Program 2 is stopped for good. What's left is for the others.");
  await until(() => spending === 2);
  await again();
  const each = part("each").children.map(({ children }) => [children[3]!.textContent, children[4]!.hidden]);
  assert.deepEqual(each, [["1.00 now", false], ["stopped", true], ["2.00 now", false]]);
  assert.deepEqual([text("run"), text("can"), text("now")], ["Stop the programs", "2.00", "of 4 XLM they can spend now"]);
  // It's not asked of them again, and once none is left nothing runs.
  now = { ...three(), programs: three().programs.map((one) => ({ ...one, per_minute: 0n })) };
  refused = [0, 1, 2];
  await until(() => spending === 0);
  await again();
  assert.equal(text("run"), "Start the programs");
  assert.match(text("pace"), /^You stopped them all\. End the budget/);
  assert.ok(!works("run"));
});

test("a stop that the session didn't act on leaves the program running, and the page says so", async () => {
  await visit(three(), { ...mine, keys: [1, 2, 3].map(address) });
  does.stop = async () => ({ how: "refused" });
  await part("stop2").click();
  assert.match(waited, /^Stellar has your request\. Waiting/);
  assert.match(text("notice"), /^Program 2 isn't stopped: .* Press Stop again in a minute\. .* program 2 can go on within its limit/);
  assert.ok(!part("each").children[1]!.children[4]!.hidden);
  // It may also be on its way still.
  does.stop = async () => ({ isNew: false });
  await part("stop2").click();
  assert.match(waited, /^Your first request is still on its way\. Waiting/);
  assert.match(text("notice"), /hasn't acted on it, and may still send it back\. .* program 2 can go on within its limit/);
});

test("a program that nobody confirmed the stop of goes on, and the page says so", async () => {
  await visit(three(), { ...mine, keys: [1, 2, 3].map(address) }, { stop: async () => { throw new NotTaken("You did not confirm it, so nothing was signed"); } });
  await part("stop1").click();
  assert.match(text("notice"), /^You didn't approve it, so nothing was sent/);
  assert.ok(!part("each").children[0]!.children[4]!.hidden);
});

test("the page lets them press each of its buttons at some time", () => {
  assert.deepEqual(BUTTONS.filter((id) => !offered.has(id)), []);
  assert.ok(BUTTONS.length >= 7, "they are read from the page");
});
