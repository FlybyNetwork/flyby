// The pages of Budget and Stream while no session answers: whoever opened one gets its record back with Stellar alone.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Asset, Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { document, Element, page as pretended } from "./pretend.page.ts";
import { signer } from "./pretend.ts";
import { buttonsOf } from "./pretend.buttons.ts";

// Only Vite fills in `import.meta.env`.
registerHooks({ load(url, context, next) {
  const file = next(url, context);
  return /\/(join|budget\/src\/main)\.ts/.test(url) ? { ...file, source: Buffer.from(file.source as Uint8Array).toString().replace("import.meta.env", "({})") } : file;
} });

/** Time runs a hundred times as fast here. A page looks for a new session for ever, which must not keep the test from ending. */
const { setTimeout: wait } = globalThis;
const now = performance.now.bind(performance);
const waits: number[] = [];
Object.assign(globalThis, { setTimeout: (then: () => void, ms = 0) => (waits.push(ms), wait(then, ms / 100).unref()), setInterval: () => 0 });
performance.now = () => now() * 100;

let app: "budget" | "stream" = "budget";
let parts = new Map<string, Element>();
const part = (id: string) => {
  if (!parts.has(id)) parts.set(id, Object.assign(new Element(), { id, value: "", hidden: ["ask", "take"].includes(id), checkVisibility: () => true }));
  return parts.get(id)!;
};
Object.assign(document, { getElementById: part, querySelector: part, querySelectorAll: (of: string) => (of.startsWith("button[id]") ? buttonsOf(app).map(part) : []) });

const contracts = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test", friendbot: "" }, hub: "HUB", operator: 3, tokens: [{ stellar: Asset.native().contractId("Test") }, { stellar: "DOLLAR" }], home: "HOME", app: "APP" };
globalThis.fetch = async () => Response.json(contracts);
const [me, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()];

/** What Stellar has: its newest ledger, how many each has had, and those that are lent. */
let sequence = 100;
const WAIT = 720;
let had: Record<string, number> = {};
let lent = new Map<string, { delegation: bigint; operator: number; rollback_from?: number }>();
let tries = 0;
const calls: string[] = [];
/** Whether they don't agree to the next call, Stellar takes it and it fails there, its answer is lost, or Stellar's server is behind and doesn't show it. */
let goes: "well" | "refused" | "wrong" | "lost" | "behind" = "well";
type Its = { owner?: string; payer?: string; id: bigint };
const call = (name: string, then: (at: string) => void) => async ({ owner, payer, id }: Its) => ({
  send: async (from: { address: string }) => {
    const at = `${owner ?? payer} ${id}`;
    assert.equal(from.address, owner ?? payer, "whoever has the record signs");
    if (goes === "refused") throw new sdk.NotTaken("You did not confirm it, so nothing was signed");
    if (goes === "wrong") throw new Error("Transaction failed!");
    assert(lent.has(at), "NotLent");
    if (goes !== "behind") then(at);
    calls.push(`${name} ${at}`);
    if (goes === "lost") throw new sdk.NoAnswer("Stellar may have taken the call");
    return { unwrap() {} };
  },
});
const Client = class {
  budgets = async ({ owner }: { owner: string }) => ({ result: BigInt(had[owner] ?? 0) });
  streams = async ({ payer }: { payer: string }) => ({ result: BigInt(had[payer] ?? 0) });
  end = call("end", (at) => { lent.get(at)!.rollback_from ??= sequence + WAIT; });
  rollback = call("rollback", (at) => {
    assert(lent.get(at)!.rollback_from! <= sequence, "TooEarly");
    taken?.add(lent.get(at)!.delegation);
    lent.delete(at);
  });
};
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
let answers = false;
/** What the session says instead of letting the page in. */
let word: Error | undefined;
const CROWDED = new sdk.NotTaken("Too many calls from your network. Wait a few seconds and try again");
/** What Stellar took back without the session, and whether the hub can say so. */
let taken: Set<bigint> | undefined = new Set();
/** What a look at Stellar waits for. */
let slow: Promise<void> | undefined;
/** The records that Stellar was asked for. */
const asked: string[] = [];
/** The record that Stellar tells of after all others. */
let last = "";
/** Set to have a page that is done wait for ever, so that it doesn't write into the next one. */
let isDone: (() => void) | undefined;
const leaves = () => new Promise<void>((done) => { isDone = done; }).then(() => { isDone = undefined; });
modules.module("@flyby/sdk", { namedExports: {
  ...sdk,
  openFlyby: async () => {
    if (isDone) await new Promise(() => isDone!());
    tries++;
    if (word) throw word;
    if (!answers) throw new Error("fetch failed");
    return { status: contracts, onCrowded() {}, url: "http://127.0.0.1:1" };
  },
  openHub: () => ({ record: async ({ app, key }: { app: string; key: Uint8Array }) => {
    assert.equal(app, "HOME");
    const at = (scValToNative(xdr.ScVal.fromXdr(key)) as unknown[]).join(" ");
    asked.push(at);
    if (at === last) await new Promise((done) => wait(done, 5));
    const held = slow, was = lent.get((scValToNative(xdr.ScVal.fromXdr(key)) as unknown[]).join(" "));
    if (held) return held.then(() => ({ result: was }));
    return { result: lent.get((scValToNative(xdr.ScVal.fromXdr(key)) as unknown[]).join(" ")) };
  }, taken_back: async ({ operator, delegation }: { operator: number; delegation: bigint }) => {
    if (!taken) throw new Error("MissingValue");
    return { result: [3, 4].includes(operator) && taken.has(delegation) };
  } }),
  openRpc: () => ({ getLatestLedger: async () => ({ sequence }) }),
} });
for (const name of ["budget", "stream"]) modules.module(`@flyby/sdk/bindings/stellar/${name}/index.js`, { namedExports: { Client } });
modules.module("./closing.ts", { namedExports: { ...await import("./closing.ts"), whenClosing() {} } });
/** For which hubs, sessions and apps the page gave its file, and how many tokens that names. */
const files: string[] = [];
const noted = (kind: string) => ({ status, partial }: { status: typeof contracts; partial?: true }, name: string, more = "") => files.push(`${kind} ${name}${more} ${status.hub} ${status.operator} ${status.tokens.length}${partial ? " partial" : ""}`);
modules.module("./wayout.ts", { namedExports: { ...await import("./wayout.ts"), saveWayOut: noted("saved"), noteSaved: noted("noted") } });
// With no third argument a call may move no money.
modules.module("./agree.ts", { namedExports: { sendAs: async (...given: [{ send: (from: object) => unknown }, object]) => (assert.equal(given.length, 2), given[0].send(given[1])) } });
modules.module("./budget/src/web.ts", { namedExports: { startWeb() {} } });
let who: { address: string; how: "wallet"; signer: (asks?: () => void) => Promise<object> } | undefined;
const logIn = (address: string) => { who = { address, how: "wallet", signer: async (asks) => {
  // Without it a passkey that has to prove itself first never gets to.
  assert.equal(typeof asks, "function");
  return signer(address);
} }; };
let arrival: (() => Promise<unknown>) | undefined;
modules.module("./signin.ts", { namedExports: {
  ...await import("./signin.ts"),
  startSignIn: (given: { arrival?: typeof arrival; network: () => Promise<object> }) => {
    arrival = given.arrival;
    void given.network().then((net) => { assert.deepEqual(net, contracts.network); networks++; });
    return { get who() { return who; }, onChange() {}, wanted: () => undefined };
  },
} });
let networks = 0;

const says = () => part("notice").textContent;
const SECRET = " If the session stays away, the file gets you your money from Stellar, about a day after you ask. Keep it to yourself: whoever has it can use your money here.";
const until = async (met: () => boolean, what: string) => {
  for (let i = 0; !met(); i++) {
    assert(i < 300, `${what}: ${says()}`);
    await new Promise((done) => wait(done, 10));
  }
};
const some = () => new Promise((done) => wait(done, 150));
const can = (id: string) => part(id).ariaDisabled === "false" && !part(id).hidden;
const offered = () => (part("said").children as Element[]).filter(({ type }) => type === "button");
const file = () => offered().at(-1);
/** Where the page that takes the file is, if a link beside it says so. */
const leads = () => (part("said").children as Element[]).filter(({ href, hidden }) => href && !hidden).map(({ href }) => href);
const LEAVE = "https://flyby.network/leave/";
const press = (id: string) => part(id).dispatchEvent(new Event("click", { cancelable: true }));

for (const name of ["budget", "stream"] as const) {
  test(`${name}: its owner gets the record back with Stellar alone, once, and hears when that isn't open yet`, async () => {
    [app, parts, who, networks, sequence, goes] = [name, new Map(), undefined, 0, 100, "well"];
    calls.length = 0;
    // More than are looked at in one go, and the one that is still lent is the oldest.
    had = { [me]: 12, [other]: 1 };
    lent = new Map([[`${me} 0`, { operator: 3, delegation: 7n }], [`${other} 0`, { operator: 3, delegation: 8n, rollback_from: 1 }]]);
    // Somebody who logs in isn't kept waiting for money that can't come, also while the session only turns the network away.
    word = CROWDED;
    void import(`./${name}/src/main.ts`);
    await until(() => says().startsWith("Too many calls"), "it's turned away");
    await assert.rejects(arrival!, /doesn't answer/);
    word = undefined;
    await until(() => (name === "budget" ? /You can still log in/ : /log in to end it/).test(says()), "it says what works");
    assert.deepEqual([can("ask"), can("take"), networks], [false, false, 1]);
    await assert.rejects(arrival!, /doesn't answer/);

    const before = tries;
    await until(() => tries > before + 4, "it's away");
    assert.equal(file(), undefined);
    logIn(me);
    await until(() => can("ask") && /End your (budget|stream) here, and take its record back in about an hour\. Its money comes separately/.test(says()), "it can be asked for");
    assert.equal(can("take"), false);
    // Its program was buying when the session went away.
    sessionStorage.setItem("budget-running-APP", "7");
    goes = "refused";
    press("ask");
    assert.match(says(), /Confirm it in your wallet or with your passkey\. If your wallet shows nothing, reload this page\.$/);
    await until(() => /You didn't approve it/.test(says()) && can("ask"), "a no is told, and it can be tried again");
    assert.equal(sessionStorage.getItem("budget-running-APP"), "7");
    goes = "wrong";
    press("ask");
    await until(() => /it failed, so nothing changed/.test(says()) && can("ask"), "so is a failure");
    assert.equal(sessionStorage.getItem("budget-running-APP"), "7");
    assert.deepEqual(calls, []);
    goes = "lost";
    press("ask");
    await until(() => /^Can't reach.* Stellar has your request\. If the session is still away in about 60 min, a button here takes back/.test(says()), "it says how long");
    assert.deepEqual([calls, can("ask"), can("take")], [[`end ${me} 0`], false, false]);
    assert.equal(sessionStorage.getItem("budget-running-APP"), name === "budget" ? null : "7", "it doesn't go on when the session is back");
    sessionStorage.removeItem("budget-running-APP");

    goes = "well";
    sequence = 100 + WAIT - 1;
    await until(() => /in about 1 min/.test(says()), "it counts down");
    assert.equal(can("take"), false);
    press("take");
    await some();
    assert.equal(calls.length, 1, "too early for it");
    sequence++;
    await until(() => can("take") && /^Can't reach the session\. Trying again\. You can take back your (budget|stream)'s record/.test(says()), "it can be taken back");
    assert.equal(can("ask"), false);
    // Also in a browser that has no keys of theirs.
    assert.equal(localStorage.getItem(`${name}-keys-${me}`), null);
    assert(file()?.hidden === false && says().endsWith(SECRET), "the file can be saved");
    file()!.press();
    assert.deepEqual(files.splice(0), [`saved ${name} HUB 3 2`, `noted ${name} HUB 3 2`]);
    // Set by another tab that was still open, or ended elsewhere.
    sessionStorage.setItem("budget-running-APP", "7");
    press("take");
    press("take");
    await until(() => /record is back on Stellar\. Its money comes when the session pays it out\. If the session stays away, the file/.test(says()), "it is back, and the money isn't");
    assert.equal(sessionStorage.getItem("budget-running-APP"), name === "budget" ? null : "7");
    sessionStorage.removeItem("budget-running-APP");
    press("take");
    await some();
    assert.deepEqual([calls, [...lent.keys()], can("ask"), can("take")], [[`end ${me} 0`, `rollback ${me} 0`], [`${other} 0`], false, false]);
    await leaves();
  });
}

for (const [of, label, saved] of [["3-0-HOME", "Save the file for your money", "stream HUB 3 2"], ["2-0-HOME", "Save the file of session 2", "stream-2 HUB 2 1 partial"]] as const) {
  test(`a page that a link to ${of} opens has the file of that session for whoever is logged in, and no buttons for a record`, async () => {
    [app, parts, who, tries, answers, word] = ["stream", new Map(), undefined, 0, false, undefined];
    [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
    Object.assign(location, { search: `?stream=${of}` });
    const page = `./stream/src/main.ts?${of}`;
    void import(page);
    await until(() => says() === "Can't reach the session. Trying again. If this stream pays you, log in to save the file for your money.", "it says what a log-in is for");
    logIn(me);
    await until(() => file()?.hidden === false, "the file can be saved");
    await some();
    assert.deepEqual([says(), can("ask"), can("take")], [`Can't reach the session. Trying again.${SECRET}`, false, false]);
    assert.deepEqual(offered().map(({ textContent }) => textContent), [label]);
    assert.deepEqual([leads(), part("said").lastElementChild!.href], [[LEAVE], LEAVE], "it stands behind the file");
    file()!.press();
    assert.deepEqual(files.splice(0), [`saved ${saved}`, `noted ${saved.replace("-2", "")}`]);
    Object.assign(location, { search: "" });
    await leaves();
  });
}

for (const link of ["3-0-BEFORE", "2-0-BEFORE", "2-0"]) test(`a page that a link to ${link} opens, which is of another contract, has no file of a hub that may be another, and says what to do`, async () => {
  [app, parts, who, tries, answers, word] = ["stream", new Map(), undefined, 0, false, undefined];
  [had, lent] = [{}, new Map()];
  Object.assign(location, { search: `?stream=${link}` });
  void import(`./stream/src/main.ts?${link}`);
  const text = "Can't reach the session. Trying again. This link is from an earlier version of this page, so if its pay doesn't come by itself, use the file that you saved back then, or ask whoever sent you the link.";
  await until(() => says() === text && leads().length === 1, "it says so");
  logIn(me);
  const before = tries;
  // A link that is put in anew at each try loses the press on it.
  let moves = 0;
  part("said").lastElementChild!.remove = () => void moves++;
  await until(() => tries > before + 2, "it goes on");
  assert.equal(moves, 0, "the link stays where it is");
  assert.deepEqual([says(), file(), leads(), files.splice(0)], [text, undefined, [LEAVE], []]);
  Object.assign(location, { search: "" });
  await leaves();
});

test("one that can be taken back comes first, then one that nobody asked for, however many there were", async () => {
  const { lentBy } = await import("./out.ts"), { budgets } = await import("./budget/src/out.ts");
  sequence = 1000;
  had = { [me]: 12 };
  lent = new Map([[`${me} 0`, { operator: 3, delegation: 1n }], [`${me} 5`, { operator: 3, delegation: 2n, rollback_from: 1000 }], [`${me} 11`, { operator: 3, delegation: 3n, rollback_from: 1500 }], [`${me} 2`, { operator: 3, delegation: 4n, rollback_from: 1400 }]]);
  calls.length = 0;
  logIn(me);
  taken = new Set();
  const loan = lentBy("budget", () => who as never, contracts, budgets(contracts));
  const first = await loan.loan();
  assert.equal(first.late, true);
  await loan.takeBack(first);
  assert.equal((await lentBy("budget", () => who as never, contracts, budgets(contracts)).loan()).asked, false);
  const next = await loan.loan();
  assert.deepEqual([next.away, next.asked], [true, false]);
  await loan.ask(next);
  const soonest = await loan.loan();
  assert.deepEqual([soonest.asked, soonest.id, soonest.wait, calls], [true, 2n, 2000, [`rollback ${me} 5`, `end ${me} 0`]]);
  sequence = 1400;
  await loan.takeBack(soonest);
  // The session itself gives this one back, and an older hub can't tell.
  await loan.loan();
  lent.clear();
  assert.deepEqual((await loan.loan()).taken, [[11n, false], [5n, true], [2n, true], [0n, false]].map(([id, taken]) => ({ id, taken })));
  taken = undefined;
  assert.deepEqual((await loan.loan()).taken!.map(({ taken }) => taken), [undefined, undefined, undefined, undefined]);
  localStorage.removeItem(`budget-lent-HOME-${me}`);
  // Whichever of those that nobody asked for Stellar tells of first.
  lent = new Map([8, 10].map((id) => [`${me} ${id}`, { operator: 3, delegation: BigInt(id) }]));
  for (last of [`${me} 8`, `${me} 10`]) assert.equal((await lentBy("budget", () => who as never, contracts, budgets(contracts)).loan()).id, 10n);
  last = "";
  who = undefined;
  assert.equal((await loan.loan()).away, false);
});

/** Opens the page anew, and says how to see that it goes on. */
async function opened(says?: Error) {
  const { joinOrLeave } = await import("./out.ts"), { budgets } = await import("./budget/src/out.ts");
  [app, parts, sequence, goes, slow, tries] = ["budget", new Map(), 100, "well", undefined, 0];
  [answers, word] = [false, says];
  calls.length = 0;
  taken = new Set();
  let isIn = false;
  const ended: string[] = [];
  const { joined, network } = joinOrLeave({ name: "budget", who: () => who as never, records: budgets, what: "your record", lent: "It's there.", ask: "ask", take: "take", idle: (isAway) => (isAway ? "Nothing is lent." : ""), ended: ({ app }) => ended.push(app) });
  void joined.then(() => { isIn = true; });
  return { isIn: () => isIn, network, ended, async close() {
    [answers, word] = [true, undefined];
    await until(() => isIn, "it ends");
  } };
}

for (const [what, error, said] of [
  ["turns this network away", CROWDED, "Too many calls from your network"],
  ["is another one than the page is for", new Error("http://here is operator 4 of the hub HUB on \"Test\", and not the session that was expected, or has other tokens"), "Can't reach the session"],
  ["has just started", new Error("Another session has just started at http://here. Open it again"), "Can't reach the session"],
] as const) test(`a session that ${what} is there, unless that's another one for a minute, and one failed try doesn't mean that none is`, async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const page = await opened(error);
  // What is on Stellar alone works from the first try on.
  assert.deepEqual(await page.network, contracts.network);
  await until(() => tries > 6, "it tries again and again");
  assert.deepEqual([says(), can("ask"), file()], [`${said}. Trying again.`, false, undefined]);
  // From a server in front of it.
  word = new Error("No Flyby gateway at http://here: 502");
  tries = 0;
  await until(() => tries > 0, "it tries");
  while (tries < 3) {
    assert.equal(can("ask"), false);
    await new Promise((done) => wait(done, 5));
  }
  await until(() => can("ask") && says() === `Can't reach the session. Trying again. It's there.${SECRET}`, "now it's away");
  word = error;
  await until(() => !can("ask") && part("ask").hidden === true, "the button goes");
  assert.deepEqual([file()!.hidden, leads()], [true, []]);
  assert.equal(says(), `${said}. Trying again.`);
  // Not while it's about to start, but for good.
  if (error === CROWDED) {
    await until(() => tries > 30, "it goes on");
    assert.equal(can("ask"), false);
  } else {
    await until(() => can("ask"), "its own won't come back there");
    assert(tries > 15);
    assert.equal(says(), `${said}. Trying again. It's there.${SECRET}`);
  }
  await page.close();
  assert.deepEqual([file(), leads()], [undefined, []]);
});

test("the page says that a press worked, also while another record is lent", async () => {
  had = { [me]: 2 };
  lent = new Map([[`${me} 0`, { operator: 3, delegation: 1n }], [`${me} 1`, { operator: 3, delegation: 2n }]]);
  logIn(me);
  const page = await opened();
  await until(() => can("ask") && /It's there/.test(says()), "it can be asked for");
  press("ask");
  await until(() => can("ask") && says().endsWith(`Trying again. Stellar has your request. There's one more. It's there.${SECRET}`), "one is asked for");
  assert.deepEqual(JSON.parse(localStorage.getItem(`budget-lent-HOME-${me}`)!), [["1", 3, "2"]]);
  press("ask");
  await until(() => says().endsWith(`Trying again. Stellar has your request. If the session is still away in about 60 min, a button here takes back your record.${SECRET}`), "both are");
  sequence += WAIT;
  await until(() => can("take") && says().endsWith(`Trying again. You can take back your record, as it last reached Stellar.${SECRET}`), "one can be taken back");
  press("take");
  await until(() => can("take") && says().endsWith(`Trying again. Your record is back on Stellar, and its money comes separately. There's one more. You can take back your record, as it last reached Stellar.${SECRET}`), "one is back");
  assert.deepEqual([calls, page.ended], [[`end ${me} 1`, `end ${me} 0`, `rollback ${me} 1`], ["APP", "APP", "APP"]]);
  // The session itself gives the other back.
  lent.clear();
  await until(() => says().includes("Your record is back on Stellar. You had several. Number 0: The session ended it and pays out what's left. Number 1: Its money comes when the session pays it out. If the session stays away, the file"), "what became of each");
  await page.close();
});

for (const [who, operator, ends, money] of [
  ["the session", 3, false, "The session ended it and pays out what's left."],
  ["Stellar", 3, true, "Its money comes when the session pays it out."],
  // That one doesn't come back.
  ["Stellar, from a session before", 4, true, "Its money comes separately."],
] as const) test(`the page says where the money is after ${who} gave the record back, and its file is of that session`, async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator, delegation: 1n }]])];
  logIn(me);
  const page = await opened();
  await until(() => can("ask"), "it can be asked for");
  if (ends) taken!.add(1n);
  lent.clear();
  await until(() => says().includes(`Your record is back on Stellar. ${money}${SECRET}`), "it's told");
  // This page's own first, and one more for the session that had the record.
  const buttons = offered().filter(({ hidden }) => !hidden);
  assert.deepEqual(buttons.map(({ textContent }) => textContent), ["Save the file for your money", ...(operator === 4 ? ["Save the file of session 4"] : [])]);
  for (const button of buttons) button.press();
  assert.deepEqual(files.splice(0), ["saved budget HUB 3 2", "noted budget HUB 3 2", ...(operator === 4 ? ["saved budget-4 HUB 4 1 partial", "noted budget HUB 4 1 partial"] : [])]);
  await page.close();
});

test("a file is offered for this page's session and for each other that has a record, whatever was pressed", async () => {
  [had, lent] = [{ [me]: 2 }, new Map([[`${me} 0`, { operator: 2, delegation: 1n }], [`${me} 1`, { operator: 3, delegation: 2n }]])];
  logIn(me);
  const page = await opened(), names = () => offered().filter(({ hidden }) => !hidden).map(({ textContent }) => textContent);
  await until(() => can("ask"), "it can be asked for");
  await until(() => names().length === 2, "both are there");
  press("ask");
  await until(() => can("ask") && /There's one more/.test(says()), "one is asked for");
  assert.deepEqual(names(), ["Save the file for your money", "Save the file of session 2"]);
  await page.close();
  assert.deepEqual(names(), []);
});

test("after a reload the page still tells what became of a record that was asked for, until the session is back", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const place = `budget-lent-HOME-${me}`;
  await opened();
  await until(() => can("ask"), "it can be asked for");
  assert.equal(localStorage.getItem(place), null);
  press("ask");
  await until(() => localStorage.getItem(place) !== null, "it's noted");
  await leaves();
  lent.clear();
  await opened();
  taken!.add(1n);
  await until(() => says().includes(`Your record is back on Stellar. Its money comes when the session pays it out.${SECRET}`), "it tells");
  await leaves();
  // It's back at once, before the page has looked at Stellar.
  await (await opened()).close();
  assert.equal(localStorage.getItem(place), null);
  const next = await opened();
  await until(() => /Nothing is lent/.test(says()), "that's over");
  await some();
  assert.match(says(), /Nothing is lent/);
  await next.close();
});

test("a record that came home as usual between two times that the session was away is no news", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const page = await opened();
  await until(() => can("ask"), "it can be asked for");
  // A look that is still under way when the session is back.
  lent.get(`${me} 0`)!.rollback_from = 1000;
  let look = () => {};
  slow = new Promise((done) => { look = done; });
  await some();
  await page.close();
  const kept = Object.keys(localStorage);
  look();
  await some();
  assert.deepEqual(Object.keys(localStorage), kept);
  lent.clear();
  const next = await opened();
  await until(() => /Nothing is lent/.test(says()), "it says the plain line");
  await some();
  assert.match(says(), /Nothing is lent/);
  await next.close();
});

test("a browser that keeps nothing still shows the way out", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const { getItem, setItem } = Object.getPrototypeOf(localStorage);
  const blocked = (place: string) => { if (place.includes("-lent-")) throw new Error("blocked"); };
  Object.assign(localStorage, {
    getItem(place: string) { blocked(place); return getItem.call(localStorage, place); },
    setItem(place: string, text: string) { blocked(place); setItem.call(localStorage, place, text); },
  });
  const page = await opened();
  await until(() => can("ask"), "it can be asked for");
  lent.clear();
  await until(() => /The session ended it/.test(says()), "it tells");
  for (const own of ["getItem", "setItem"]) delete localStorage[own];
  await page.close();
});

test("the way out comes also if the app's own server goes away before the third try", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const page = await opened(), { fetch } = globalThis;
  await until(() => tries > 0, "it tries");
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  try {
    await until(() => can("ask"), "it can be asked for");
  } finally {
    globalThis.fetch = fetch;
  }
  await page.close();
});

for (const [what, said] of [["the app's own server doesn't answer", /Can't reach the session/], ["the browser has no room for a key", /storage is full/]] as const) {
  test(`a try that never came to the session as ${what} doesn't make it count as away`, async () => {
    [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
    logIn(me);
    for (const place of Object.keys(localStorage)) localStorage.removeItem(place);
    const { fetch } = globalThis, isFull = said.test("storage is full");
    let asked = 0;
    globalThis.fetch = async (...given) => {
      asked++;
      if (!isFull) throw new TypeError("Failed to fetch");
      return fetch(...given);
    };
    if (isFull) Object.assign(localStorage, { setItem() { throw new DOMException("", "QuotaExceededError"); } });
    const page = await opened();
    try {
      await until(() => asked > 5, "it tries again and again");
      assert.match(says(), said);
      assert.deepEqual([can("ask"), tries], [false, 0]);
    } finally {
      globalThis.fetch = fetch;
      delete localStorage["setItem" as string];
    }
    await until(() => can("ask"), "now it's away");
    assert(tries >= 3);
    await page.close();
  });
}

test("a record that a server of Stellar's doesn't know of yet is looked for again", async () => {
  const { lentBy } = await import("./out.ts"), { budgets } = await import("./budget/src/out.ts");
  [had, lent] = [{ [me]: 1 }, new Map()];
  logIn(me);
  const loan = lentBy("budget", () => who as never, contracts, budgets(contracts));
  for (let looks = 0; looks < 5; looks++) assert.equal((await loan.loan()).away, false);
  lent.set(`${me} 0`, { operator: 3, delegation: 1n });
  assert.equal((await loan.loan()).away, true);
  // Only the newest can be one that it doesn't know of yet. The others would be a call each at every look.
  [had, lent] = [{ [me]: 3 }, new Map()];
  for (let looks = 0; looks < 2; looks++) await loan.loan();
  asked.length = 0;
  await loan.loan();
  assert.deepEqual(asked, [`${me} 2`]);
});

test("the page keeps the keys that it plays with when it starts over for a new session", async () => {
  who = undefined;
  const page = await opened(), { keys } = await import("./account.ts");
  const engine = [...keys("budget-test-keys").engine];
  for (const place of Object.keys(localStorage)) localStorage.removeItem(place);
  await page.close();
  contracts.app = "NEXT";
  // The browser says that it's full, which must not keep the page from starting over.
  const { setItem } = Object.getPrototypeOf(localStorage);
  Object.assign(localStorage, { setItem(place: string, text: string) {
    setItem.call(localStorage, place, text);
    throw new DOMException("", "QuotaExceededError");
  } });
  await until(() => pretended.reloads > 0, "it starts over");
  delete localStorage["setItem" as string];
  contracts.app = "APP";
  assert(Object.values(localStorage).some((text) => JSON.stringify(JSON.parse(text as string).engine) === JSON.stringify(engine)));
  pretended.reloads = 0;
});

test("while Stellar's server is behind, the page doesn't take the record for another one", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const page = await opened();
  await until(() => can("ask"), "it can be asked for");
  goes = "behind";
  press("ask");
  await until(() => calls.length === 1 && can("ask"), "it's asked for");
  await some();
  assert.equal(says(), `Can't reach the session. Trying again. It's there.${SECRET}`);
  await page.close();
});

test("a look at Stellar that took longer than the next one shows nothing", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  logIn(me);
  const page = await opened();
  await until(() => can("ask"), "it can be asked for");
  let look = () => {};
  slow = new Promise((done) => { look = done; });
  await some();
  slow = undefined;
  press("ask");
  await until(() => /Stellar has your request/.test(says()), "it's asked for");
  lent.clear();
  await until(() => /is back on Stellar/.test(says()), "it's back");
  sequence = 1;
  let isOld = false;
  const watch = (async () => { for (let i = 0; i < 30; i++, await new Promise((done) => wait(done, 2))) isOld ||= can("ask") || !/is back on Stellar/.test(says()); })();
  look();
  await watch;
  assert.equal(isOld, false);
  await page.close();
});

test("once the session answers, a wallet that never does holds up the page for a moment only", async () => {
  [had, lent] = [{ [me]: 1 }, new Map([[`${me} 0`, { operator: 3, delegation: 1n }]])];
  let sign!: (from: object) => void;
  who = { address: me, how: "wallet", signer: () => new Promise((then) => { sign = then; }) };
  const page = await opened();
  await until(() => can("ask"), "it can be asked for");
  press("ask");
  waits.length = 0;
  answers = true;
  await until(() => /^The session is back\. .* If your wallet or passkey still asks, you can say no/.test(says()), "it says so");
  assert.equal(page.isIn(), false);
  assert.deepEqual([(await import("./out.ts")).WALLET_MS, Math.max(...waits)], [10_000, 10_000]);
  await until(page.isIn, "the page goes on");
  assert.deepEqual([part("ask").hidden, calls], [true, []]);
  part("notice").textContent = "Opening your budget";
  part("end").ariaDisabled = "false";
  goes = "refused";
  sign(signer(me));
  await some();
  assert.deepEqual([says(), part("end").ariaDisabled, part("ask").hidden], ["Opening your budget", "false", true]);
});

for (const [which, done] of [["no press", []], ["a press that they confirm", [`end ${me} 0`]], ["a press that they decline", []]] as const) {
  test(`once the session answers, the page goes on without these buttons, after ${which}`, async () => {
    const { joinOrLeave } = await import("./out.ts"), { budgets } = await import("./budget/src/out.ts");
    const waits = which !== "no press";
    [app, parts, sequence, goes, answers] = ["budget", new Map(), 100, which.endsWith("decline") ? "refused" : "well", false];
    had = { [me]: 1 };
    lent = new Map([[`${me} 0`, { operator: 3, delegation: 1n }]]);
    calls.length = 0;
    let sign!: (from: object) => void, isIn = false;
    who = { address: me, how: "wallet", signer: () => new Promise((then) => { sign = then; }) };
    void joinOrLeave({ name: "budget", who: () => who as never, records: budgets, what: "your record", lent: "It's there.", ask: "ask", take: "take", idle: () => "" }).joined.then(() => { isIn = true; });
    await until(() => can("ask"), "it can be asked for");
    let look = () => {};
    if (waits) press("ask");
    else slow = new Promise((then) => { look = then; });
    await some();
    answers = true;
    await until(() => (waits ? /^The session is back/.test(says()) : isIn), "it's back");
    assert.equal(isIn, !waits, "it waits for the press");
    sign?.(signer(me));
    await until(() => isIn, "the page goes on");
    assert.equal(part("ask").hidden, true);
    part("end").ariaDisabled = "false";
    look();
    await some();
    assert.equal(part("end").ariaDisabled, "false", "the page's own buttons are left alone");
    assert.deepEqual([calls, part("ask").hidden, part("take").hidden, pretended.reloads], [done, true, true, 0]);
  });
}
