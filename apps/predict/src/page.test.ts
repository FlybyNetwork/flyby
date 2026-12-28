import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { register } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, anything, localStorage, session, Store } from "../../pretend.ts";
import { Player } from "./player.ts";

const { TOKEN } = sdk;
const app = toBase58(address(1));
type Element = { textContent: string; click: () => Promise<void>; value: string };
let elements = new Map<string, Element>();
/** Remembers its text, and calls what was given for a click. */
function element(): Element {
  let clicked = async (_: object) => {};
  const it = anything({
    textContent: "", value: "5", ariaDisabled: "false", checkVisibility: () => true, dataset: {}, style: anything(),
    addEventListener: (kind: string, pressed: typeof clicked) => { if (kind === "click") clicked = pressed; },
    click: () => clicked({ preventDefault() {} }),
  });
  return it;
}
let seen = () => {};
const page = anything({
  addEventListener: (kind: string, does: () => void) => { if (kind === "visibilitychange") seen = does; },
  hidden: false, cookie: "", activeElement: null, fonts: { load: async () => [], ready: Promise.resolve() },
  getElementById: (id: string) => elements.get(id) ?? (elements.set(id, element()), elements.get(id)),
}) as { hidden: boolean };
Object.assign(globalThis, {
  document: page, sessionStorage: new Store(), HTMLElement: class {}, HTMLInputElement: class {}, window: globalThis,
  location: { hostname: "localhost", hash: "", search: "", reload() {} }, history: { replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: () => 0, getComputedStyle: () => anything(), setInterval: () => 0,
  addEventListener() {}, fetch: async () => ({ json: async () => ({ app }) }),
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
const open = BigInt(Math.floor(Date.now() / 30_000));
let visits = 0;

/** Opens the page as somebody who has signed in, with bets of 5 XLM on these rounds. Each is over or not, and paid so much. */
async function visit(rounds: Record<string, number | "runs">) {
  elements = new Map();
  const made = session();
  flyby = made.flyby;
  Object.assign(flyby.status, { feeds: [{ symbol: "BTC/USD", engine: app }] });
  const at = { fails: false, open, rounds };
  let again = async () => {};
  Object.assign(flyby, {
    watch: ({ read, show }: Watch) => ({ again: (again = async () => show(await read())) }), follow() {},
  });
  const has = (method: keyof Player, does: unknown) => mock.method(Player.prototype, method, does as never);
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
  has("stake", async () => {});
  has("claim", async ({ round }: { round: bigint; app: ContractAddress }) => void delete at.rounds[String(round - open)]);
  const place = `predict-rounds-${app}-${toBase58(address(2))}`;
  localStorage.setItem(place, JSON.stringify(Object.keys(rounds).map((round) => String(open + BigInt(round)))));
  await import(`./main.ts?visit=${++visits}`);
  await wait(20);
  return { at, again: () => again(), notice: () => elements.get("notice")!.textContent, ended: () => elements.get("ended")?.textContent ?? "" };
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

test("one that ended while they watched and one from before are one message, and nothing is told twice", async () => {
  const { at, again, ended } = await visit({ "-1": "runs" });
  await again();
  at.open = open + 2n;
  Object.assign(at.rounds, { "-1": 10, "-7": 0 });
  localStorage.setItem(`predict-rounds-${app}-${toBase58(address(2))}`, JSON.stringify([-1n, -7n].map((n) => String(open + n))));
  await again();
  assert.equal(ended(), "While you were away, 2 rounds with your bets ended. In all, you got back what you bet");
  elements.get("ended")!.textContent = "";
  await again();
  assert.equal(ended(), "");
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
  mock.method(Date, "now", () => Number(open) * 30_000 + 1000);
  await elements.get("stakeup")!.click();
  mock.restoreAll();
  assert.match(ended(), /^You lost 5 XLM on /);
  assert.match(notice(), /^That didn't work/);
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
  const round = Math.floor(Date.now() / 30_000), text = (id: string) => elements.get(id)!.textContent;
  mock.method(Date, "now", () => round * 30_000 + 28_000);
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

test("what they are told on coming back stays beside what comes of the side they had pressed", async () => {
  // Late in a round its bets have closed.
  wanted = JSON.stringify({ up: true, round: String(Math.floor(Date.now() / 30_000)), amount: "5" });
  const { notice, ended } = await visit({ "-5": 0 });
  wanted = undefined;
  await wait(50);
  assert.match(ended(), /^While you were away, you lost 5 XLM on /);
  assert.match(notice(), /^(Bets on .* have closed|5 XLM is on up)/);
});
