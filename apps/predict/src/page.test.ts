import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, anything, localStorage, session, Store } from "../../pretend.ts";
import { Player } from "./player.ts";
import { ANSWER_MS, CLOSED_MS, ROUND_MS } from "./seat.ts";

const { TOKEN } = sdk;
const app = toBase58(address(1));
type Element = { textContent: string; click: () => Promise<void>; value: string; children: Element[] };
let elements = new Map<string, Element>();
/** Remembers its text, and calls what was given for a click. */
function element(): Element {
  let clicked = async (_: object) => {};
  const children: Element[] = [];
  const it = anything({
    textContent: "", value: "5", ariaDisabled: "false", checkVisibility: () => true, dataset: {}, style: anything(),
    addEventListener: (kind: string, pressed: typeof clicked) => { if (kind === "click") clicked = pressed; },
    click: () => clicked({ preventDefault() {} }),
    children, replaceChildren: (...all: Element[]) => void children.splice(0, children.length, ...all), append: (one: Element) => void children.push(Object.assign(one, { remove: () => children.splice(children.indexOf(one), 1) })),
  });
  return it;
}
let listens: (() => void)[] = [];
const seen = () => { for (const does of listens) does(); };
/** What the page does again and again. */
let ticks: (() => void)[] = [];
/** What the server has of our computer's program. */
let house: object = {};
const found = async (): Promise<object> => ({ ok: true, status: 200, json: async () => house });
let look = found;
const page = anything({
  addEventListener: (kind: string, does: () => void) => { if (kind === "visibilitychange") listens.push(does); },
  createElement: element,
  hidden: false, cookie: "", activeElement: null, fonts: { load: async () => [], ready: Promise.resolve() },
  getElementById: (id: string) => elements.get(id) ?? (elements.set(id, element()), elements.get(id)),
}) as { hidden: boolean };
Object.assign(globalThis, {
  document: page, sessionStorage: new Store(), HTMLElement: class {}, HTMLInputElement: class {}, window: globalThis,
  location: { hostname: "localhost", hash: "", search: "", reload() {} }, history: { replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: () => 0, getComputedStyle: () => anything(), setInterval: (does: () => void) => ticks.push(does),
  addEventListener() {}, fetch: () => look(),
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
modules.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
modules.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app, home: "home" } }) } });

/** What Stellar has of the market. */
let onStellar: { market?: object; commit?: object } = {};
modules.module("./kept.ts", { namedExports: { ...await import("./kept.ts"), readKept: async () => onStellar, ledgerSeconds: async () => undefined } });
modules.module("../../trust.ts", { namedExports: { payable: async () => {} } });
modules.module("../../lately.ts", { namedExports: { lately: async () => [] } });
/** What was pressed before the page started over. */
let wanted: string | undefined;
let stays: () => string | undefined;
let moneyAgain = async () => {};
const who = { address: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7", how: "wallet" };
modules.module("../../signin.ts", { namedExports: { NotSignedIn: class extends Error {}, startSignIn: (given: { stays: typeof stays }) => {
  ({ stays } = given);
  // "Log out" can be pressed before the session has answered.
  assert.equal(stays(), undefined);
  return { who, need: async () => who, money: async () => {}, moneyAgain: () => moneyAgain(), wanted: () => wanted, onChange() {} };
} } });

type Watch = { read: () => Promise<unknown>; show: (all: unknown) => void };
const open = BigInt(Math.floor(Date.now() / ROUND_MS));
let visits = 0;

/** Opens the page as somebody who has signed in, with bets of 5 XLM on these rounds. Each is over or not, and paid so much. */
async function visit(rounds: Record<string, number | "runs">) {
  elements = new Map();
  [listens, ticks] = [[], []];
  const made = session();
  flyby = made.flyby;
  Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
  const at = { fails: false, open, rounds };
  let again = async () => {};
  Object.assign(flyby, {
    watch: ({ read, show }: Watch) => ({ again: (again = async () => show(await read())) }), follow() {},
  });
  const has = (method: keyof Player, does: unknown) => mock.method(Player.prototype, method, does as never);
  const place = `predict-rounds-${app}-${toBase58(address(2))}`;
  const bet = (round: bigint) => at.rounds[String(round - open)];
  has("market", async () => ({ id: 1n, open: at.open, start: 1n }));
  has("approved", async () => true);
  has("balance", async () => { if (at.fails) throw new Error("No answer"); return 100n * TOKEN; });
  has("stakes", async (round: bigint) => ({ pots: [bet(round) === "runs" ? 5n * TOKEN : 0n, 0n], mine: [bet(round) === undefined ? 0n : 5n * TOKEN, 0n] }));
  // Up won what it matched, or down did.
  has("result", async (round: bigint) => {
    const paid = bet(round);
    return typeof paid === "number" ? { outcome: paid ? 0n : 1n, start: 1n, end: 2n, up: 5n * TOKEN, down: 5n * TOKEN } : undefined;
  });
  has("stake", async (round: bigint) => {
    at.rounds[String(round - open)] = "runs";
    localStorage.setItem(place, JSON.stringify([...new Set([...JSON.parse(localStorage.getItem(place) ?? "[]"), String(round)])]));
  });
  has("claim", async ({ round }: { round: bigint; app: ContractAddress }) => void delete at.rounds[String(round - open)]);
  localStorage.setItem(place, JSON.stringify(Object.keys(rounds).map((round) => String(open + BigInt(round)))));
  await import(`./main.ts?visit=${++visits}`);
  await wait(20);
  return { at, again: () => again(), notice: () => elements.get("notice")!.textContent, ended: () => (elements.get("ended")?.children ?? []).map((one) => one.textContent).join("\n") };
}

test("bets that ended while nobody looked are told in one sum, also when the first read around them fails", async () => {
  const { at, again, ended } = await visit({});
  at.fails = true;
  // They ended elsewhere: one won 5, one lost 5, one lost 5.
  Object.assign(at.rounds, { "-5": 10, "-4": 0, "-3": 0 });
  localStorage.setItem(`predict-rounds-${app}-${toBase58(address(2))}`, JSON.stringify([-5n, -4n, -3n].map((n) => String(open + n))));
  await assert.rejects(again(), /No answer/);
  assert.equal(ended(), "");
  at.fails = false;
  await again();
  assert.equal(ended(), "While you were away, 3 rounds with your bets ended. In all, you lost 5 XLM");
});

test("a bet from a replaced contract is told without a time, as its rounds may have had another length", async () => {
  const { at, again, ended } = await visit({}), before = toBase58(address(9));
  // Rounds took 30 seconds there, and this one ran two minutes ago. Counted in rounds of 12, that would be in 1992.
  const round = BigInt(Math.floor(Date.now() / 30_000) - 4);
  for (const [paid, says] of [[10, "While you were away, you won 5 XLM"], [0, "While you were away, you lost 5 XLM"]] as const) {
    at.rounds[String(round - open)] = paid;
    localStorage.setItem(`predict-rounds-${before}-${toBase58(address(2))}`, JSON.stringify([String(round)]));
    localStorage.removeItem(`predict-ended-${toBase58(address(2))}`);
    await again();
    assert.equal(ended().split("\n").at(-1), says);
  }
});

test("one that ended while they watched and one from before are one message, and nothing is told twice", async () => {
  const { at, again, ended } = await visit({ "-1": "runs" });
  await again();
  at.open = open + 2n;
  Object.assign(at.rounds, { "-1": 10, "-7": 0 });
  localStorage.setItem(`predict-rounds-${app}-${toBase58(address(2))}`, JSON.stringify([-1n, -7n].map((n) => String(open + n))));
  await again();
  assert.equal(ended(), "While you were away, 2 rounds with your bets ended. In all, you got back what you bet");
  await again();
  assert.equal(elements.get("ended")!.children.length, 1);
});

test("whoever watched a bet, on the round that ran or on the next, was not away when both end at once", async () => {
  const { at, again, ended } = await visit({ "-1": "runs", 0: "runs" });
  await again();
  at.open = open + 3n;
  Object.assign(at.rounds, { "-1": 10, 0: 10 });
  await again();
  assert.equal(ended(), "2 rounds with your bets ended. In all, you won 10 XLM");
});

test("how a bet ended while the page is hidden is told once they look at it again, also if they had watched it", async () => {
  for (const [round, does, says] of [["-5", 0, /^While you were away, you lost 5 XLM on /], ["-1", "runs", /^You won 5 XLM on /]] as const) {
    const { at, again, ended } = await visit(does === "runs" ? { [round]: does } : {});
    await again();
    at.open = open + 2n;
    at.rounds[round] = does === "runs" ? 10 : does;
    localStorage.setItem(`predict-rounds-${app}-${toBase58(address(2))}`, JSON.stringify([String(open + BigInt(round))]));
    page.hidden = true;
    await again();
    seen();
    await wait(5);
    assert.equal(ended(), "");
    // Another tab, or this one opened anew, still has it to tell.
    assert.ok(localStorage.getItem(`predict-ended-${toBase58(address(2))}`)?.includes(String(open + BigInt(round))));
    page.hidden = false;
    seen();
    await wait(5);
    assert.match(ended(), says);
  }
});

test("how a bet ended stays in sight, whatever a button says after it", async () => {
  const { at, again, notice, ended } = await visit({ "-1": "runs" });
  mock.method(Player.prototype, "approved", async () => false);
  await again();
  // It ends while money is asked for, which then doesn't come.
  at.open = open + 2n;
  at.rounds["-1"] = 0;
  moneyAgain = async () => { await again(); throw new Error("Refused"); };
  mock.method(Date, "now", () => Number(open) * ROUND_MS + 1000);
  await elements.get("stakeup")!.click();
  mock.restoreAll();
  assert.match(ended(), /^You lost 5 XLM on /);
  assert.match(notice(), /^That didn't work/);
});

test("news stays, with what follows it, until the next bet, which leaves the newest", async () => {
  mock.method(Date, "now", () => Number(open) * ROUND_MS + 1000);
  const { at, again, ended } = await visit({ "-1": "runs" });
  await again();
  at.rounds["-5"] = 0;
  localStorage.setItem(`predict-rounds-${app}-${toBase58(address(2))}`, JSON.stringify([-1n, -5n].map((n) => String(open + n))));
  await again();
  at.rounds["-1"] = 10;
  await again();
  assert.match(ended(), /^While you were away, you lost 5 XLM on .*\nYou won 5 XLM on [^\n]*$/);
  await elements.get("stakeup")!.click();
  assert.match(ended(), /^You won 5 XLM on [^\n]*$/);
});

test("a bet on a round that is over but undecided counts, and nobody gets money for the next one meanwhile", async () => {
  mock.method(Date, "now", () => Number(open) * ROUND_MS + 1000);
  const { at, again, notice } = await visit({ "-2": "runs" });
  mock.method(Player.prototype, "balance", async () => 0n);
  mock.method(Player.prototype, "approved", async () => false);
  let asked = 0;
  moneyAgain = async () => void asked++;
  await again();
  assert.equal(stays(), "5 XLM in bets");
  assert.match(elements.get("tip")!.textContent, /^Press Up or Down/);
  await elements.get("stakeup")!.click();
  assert.equal(notice(), "Your XLM is in bets. Bet again once they're decided.");
  at.rounds["-2"] = 0;
  await again();
  assert.equal(stays(), undefined);
  assert.match(elements.get("tip")!.textContent, /^You have no test XLM/);
  await elements.get("stakeup")!.click();
  assert.equal(asked, 1);
});

test("whoever comes back after a while isn't told that our bot is gone before the page has looked", async () => {
  let now = Number(open) * ROUND_MS + 1000;
  mock.method(Date, "now", () => now);
  mock.method(Player.prototype, "house", async () => ({ stake: [0n, 0n], has: 100n * TOKEN }));
  const offered = () => elements.get("ifup")!.textContent;
  house = { app, bot: toBase58(address(6)), at: now };
  const { at, again } = await visit({});
  await again();
  assert.equal(offered(), "5 gets 10 if it rises");
  page.hidden = true;
  now += 60_000;
  at.open += BigInt(60_000 / ROUND_MS);
  for (const does of ticks) does();
  await wait(5);
  house = { ...house, at: now };
  page.hidden = false;
  seen();
  assert.equal(offered(), "Checking what this pays");
  await wait(20);
  assert.equal(offered(), "5 gets 10 if it rises");
  // Its program stopped while they were gone.
  page.hidden = true;
  now += 60_000;
  at.open += BigInt(60_000 / ROUND_MS);
  page.hidden = false;
  seen();
  await wait(20);
  assert.equal(offered(), "5 comes back unless somebody bets on down");
  house = {};
});

test("only an answer says that our bot is gone, and a look that failed or is from before the page rested is none", async () => {
  let now = Number(open) * ROUND_MS + 1000;
  mock.method(Date, "now", () => now);
  mock.method(Player.prototype, "house", async () => ({ stake: [0n, 0n], has: 100n * TOKEN }));
  const offered = () => elements.get("ifup")!.textContent;
  const until = async (text: string) => { for (let i = 0; i < 400 && (ticks[0]!(), offered()) !== text; i++) await wait(5); assert.equal(offered(), text); };
  const [checking, covered, alone] = ["Checking what this pays", "5 gets 10 if it rises", "5 comes back unless somebody bets on down"];
  house = { app, bot: toBase58(address(6)), at: now };
  const { at, again } = await visit({});
  await again();
  assert.equal(offered(), covered);
  const rest = (ms: number) => {
    page.hidden = true;
    seen();
    now += ms;
    at.open += BigInt(ms / ROUND_MS);
    page.hidden = false;
    seen();
  };
  for (const fails of [async () => { throw new TypeError("Failed to fetch"); }, async () => ({ ok: false, status: 502 })]) {
    look = fails;
    rest(60_000);
    await wait(20);
    assert.equal(offered(), checking);
    [house, look] = [{ ...house, at: now }, found];
    await until(covered);
  }
  // This one is on its way while the page rests, and brings what was so before.
  let bring = (_: object) => {};
  look = () => new Promise<object>((done) => { bring = done; });
  for (const does of ticks) does();
  const old = { ...house };
  rest(60_000);
  look = async () => { throw new TypeError("Failed to fetch"); };
  bring({ ok: true, status: 200, json: async () => old });
  await wait(20);
  assert.equal(offered(), checking);
  // The server has no such file, or gives a page for it.
  for (const none of [{ ok: false, status: 404 }, { ok: true, status: 200, json: async () => JSON.parse("<!doctype html>") }]) {
    look = async () => none;
    await until(alone);
    look = async () => { throw new TypeError("Failed to fetch"); };
    rest(60_000);
    await wait(20);
    assert.equal(offered(), checking);
  }
  [house, look] = [{}, found];
});

test("the page counts on our bot for 45 seconds after its last sign of life, and until a second before bets have to be in", async () => {
  const from = Number(open) * ROUND_MS;
  let now = from + 1000;
  mock.method(Date, "now", () => now);
  mock.method(Player.prototype, "house", async () => ({ stake: [0n, 0n], has: 100n * TOKEN }));
  house = { app, bot: toBase58(address(6)), at: from };
  const { at, again } = await visit({});
  await again();
  const offered = (ms: number) => {
    now = from + ms;
    ticks[0]!();
    return elements.get("ifup")!.textContent;
  };
  const [covered, alone] = ["5 gets 10 if it rises", "5 comes back unless somebody bets on down"];
  assert.deepEqual([-100, 100].map((ms) => offered(ROUND_MS - CLOSED_MS - ANSWER_MS + ms)), [covered, alone]);
  // The round has closed, and it has all of the next one to answer.
  assert.equal(offered(ROUND_MS - CLOSED_MS + 100), covered);
  assert.match(elements.get("tip")!.textContent, /^The next round to bet on is /);
  const later = Math.floor(45_000 / ROUND_MS);
  at.open += BigInt(later);
  now = from + later * ROUND_MS + 1000;
  await again();
  assert.deepEqual([44_900, 45_100].map(offered), [covered, alone]);
  house = {};
});

test("the link to a commit goes once Stellar has a newer record and its commit isn't found", async () => {
  const market = { played: 1n, ups: 1n, downs: 0n, held: 0n, owed: 0n, rounds: [] };
  onStellar = { market, commit: { tx: "aa", at: new Date() } };
  await visit({});
  const saved = async () => {
    for (const does of ticks) does();
    await wait(5);
    return (elements.get("saved")!.children as unknown as (string | { href: string })[]).map((one) => (typeof one === "string" ? one.trim().replace(/\d+ s/, "0 s") : one.href));
  };
  assert.deepEqual(await saved(), ["https://testnet.steexp.com/tx/aa", "0 s ago"]);
  onStellar = { market };
  assert.deepEqual(await saved(), ["https://testnet.steexp.com/tx/aa", "0 s ago"]);
  onStellar = { market: { ...market, played: 2n } };
  assert.deepEqual(await saved(), ["Saved"]);
  onStellar = {};
});

test("a cash-out that can't collect one bet leaves in sight how another ended", async () => {
  const { at, notice, ended } = await visit({});
  Object.assign(at.rounds, { "-5": 10, "-4": 0 });
  localStorage.setItem(`predict-rounds-${app}-${toBase58(address(2))}`, JSON.stringify([-5n, -4n].map((n) => String(open + n))));
  mock.method(Player.prototype, "claim", async () => { throw new Error("Refused"); });
  mock.method(Player.prototype, "balance", async () => 0n);
  await elements.get("out")!.click();
  assert.equal(ended(), "While you were away, 2 rounds with your bets ended. In all, you got back what you bet");
  assert.match(notice(), /^Nothing was sent\. 10 XLM couldn't be collected/);
});

test("once the market went home, a bet that came back counts once for whoever logs out", async () => {
  const { again } = await visit({ 0: "runs" });
  await again();
  assert.equal(stays(), "100 XLM and 5 XLM in bets");
  mock.method(Player.prototype, "market", async () => undefined);
  await again();
  assert.equal(stays(), "100 XLM");
});

test("once a round's bets have closed, the buttons are for the next, but for a bet of theirs", async () => {
  const round = Math.floor(Date.now() / ROUND_MS), text = (id: string) => elements.get(id)!.textContent;
  mock.method(Date, "now", () => round * ROUND_MS + ROUND_MS - 2000);
  try {
    const { at, again } = await visit({});
    at.open = BigInt(round);
    mock.method(Player.prototype, "stakes", async () => ({ pots: [40n * TOKEN, 10n * TOKEN], mine: [0n, 0n] }));
    await again();
    assert.deepEqual([text("up"), text("down"), text("ifup")], ["0", "0", "5 comes back unless somebody bets on down"]);
    mock.method(Player.prototype, "stakes", async () => ({ pots: [40n * TOKEN, 10n * TOKEN], mine: [5n * TOKEN, 0n] }));
    await again();
    assert.deepEqual([text("up"), text("ifdown")], ["40", "Bets have closed"]);
    assert.match(text("ifup"), /5/);
  } finally {
    mock.restoreAll();
  }
});

test("a bet that landed is told before the market is read again, and no longer once its round is over", async () => {
  let now = Number(open) * ROUND_MS + 1000;
  mock.method(Date, "now", () => now);
  const { at, again, notice, ended } = await visit({});
  await again();
  let answer = () => {};
  const landed = Player.prototype.stake as unknown as (round: bigint) => Promise<void>;
  mock.method(Player.prototype, "stake", async (round: bigint) => {
    await landed(round);
    mock.method(Player.prototype, "market", () => new Promise((done) => { answer = () => done({ id: 1n, open: at.open, start: 1n }); }));
  });
  await elements.get("stakeup")!.click();
  await wait(5);
  assert.match(notice(), /^5 XLM is on up for .* You were in after \d+ ms\.$/);
  answer();
  await wait(5);
  mock.method(Player.prototype, "market", async () => ({ id: 1n, open: at.open, start: 1n }));
  now += ROUND_MS;
  at.open += 1n;
  await again();
  assert.match(notice(), /^5 XLM is on up for /, "it runs");
  now += ROUND_MS;
  at.open += 1n;
  at.rounds["0"] = 0;
  await again();
  assert.match(ended(), /^You lost 5 XLM on /);
  assert.equal(notice(), "");
});

test("a bet that landed isn't said to have failed when the market can't be read after it", async () => {
  mock.method(Date, "now", () => Number(open) * ROUND_MS + 1000);
  const { at, again, notice } = await visit({});
  await again();
  mock.method(Player.prototype, "stake", async () => { at.fails = true; });
  await elements.get("stakeup")!.click();
  await wait(5);
  assert.match(notice(), /^5 XLM is on up for /);
  mock.method(Player.prototype, "stake", async () => { throw new sdk.NoAnswer("lost"); });
  await elements.get("stakeup")!.click();
  await wait(5);
  assert.match(notice(), /^No answer yet/);
});

test("the open round's bets are asked for with the market, and again if it has another round open", async () => {
  mock.method(Date, "now", () => Number(open) * ROUND_MS + 1000);
  const { at, again } = await visit({});
  await again();
  const asked: bigint[] = [];
  let answer = () => {};
  mock.method(Player.prototype, "stakes", async (round: bigint) => { asked.push(round); return { pots: [round * TOKEN, 0n], mine: [0n, 0n] }; });
  mock.method(Player.prototype, "market", () => new Promise((done) => { answer = () => done({ id: 1n, open: at.open, start: 1n }); }));
  at.open = open - 1n;
  const read = again();
  await wait(5);
  assert.ok(asked.includes(open) && !asked.includes(open - 9n));
  asked.splice(0);
  answer();
  await read;
  assert.ok(asked.includes(open - 1n) && asked.includes(open - 2n), "the session is a little behind");
});

test("an amount that can't be read says so on the button, and a decimal comma doesn't make it larger", async () => {
  mock.method(Date, "now", () => Number(open) * ROUND_MS + 1000);
  const { again } = await visit({});
  await again();
  const says = async (text: string) => { elements.get("amount")!.value = text; await again(); return elements.get("ifup")!.textContent; };
  assert.equal(await says("1,5"), "1.5 comes back unless somebody bets on down");
  assert.equal(await says("5.123456789"), "Use at most seven decimal places");
  assert.equal(await says("0.05"), "Bet at least 0.1 XLM");
  assert.equal(await says("101"), "You have 100 XLM");
});

test("the command to read the market from Stellar has all that the tool asks for", async () => {
  await visit({});
  const [, options] = /^stellar contract invoke (.*) -- market$/.exec(elements.get("ask")!.textContent)!;
  assert.deepEqual(options!.split(" ").filter((_, i) => i % 2 === 0).sort(), ["--id", "--network", "--source-account"]);
  assert.ok(StrKey.isValidEd25519PublicKey(/--source-account (\S+)/.exec(options!)![1]!));
});

test("what they are told on coming back stays beside what comes of the side they had pressed", async () => {
  // Late in a round its bets have closed.
  wanted = JSON.stringify({ up: true, round: String(Math.floor(Date.now() / ROUND_MS)), amount: "5" });
  const { notice, ended } = await visit({ "-5": 0 });
  wanted = undefined;
  await wait(50);
  assert.match(ended(), /^While you were away, you lost 5 XLM on /);
  assert.match(notice(), /^(Bets on .* have closed|5 XLM is on up)/);
});
