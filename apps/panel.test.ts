// What must hold in "Your money": nothing moves without a press on the button, only what was shown moves, and only to the player's own
// account or to an address they saw in full and confirmed.

import assert from "node:assert/strict";
import { after, afterEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Asset, Keypair, rpc } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { address, localStorage, replaced, session, showTheirs } from "./pretend.ts";
import { body, dialog, document, type Element, leave, press, says, tell, turns } from "./pretend.page.ts";
import { Told } from "./money.ts";
import { WalletError } from "./wallet.ts";
import { know, refuse, type Who } from "./who.ts";

const { TOKEN } = sdk;
const [me, friend, other] = [1, 2, 3].map(() => Keypair.random().publicKey()) as [string, string, string];
/** Stellar: whether it answers, what the player has there, what the hub has paid, and what it says of other accounts. */
const fresh = () => ({ isDown: false as boolean | "but for locks and memos", lacks: "", there: 70n * TOKEN, paid: 0n, has: true, isFrozen: false, room: 1000n * TOKEN as bigint | "frozen" | undefined, memo: false, canLeave: false, due: 0n, dues: {} as Record<string, bigint>, asked: [] as string[], ready: undefined as undefined | (() => Promise<void>) });
let stellar = fresh();
const answer = <T>(give: () => T) => async () => {
  if (stellar.isDown) throw new Error("429");
  return give();
};
const openHub = () => ({ paid: answer(() => ({ result: stellar.paid })), standing: answer(() => ({ simulation: stellar.canLeave ? {} : { error: "HostError: Error(WasmVm, MissingValue)" }, result: { closed: false } })),
  account: async ({ player }: { player: Uint8Array }) => answer(() => ({ result: { deposited: stellar.dues[Buffer.from(player).toString("hex")] ?? stellar.due, result: 0n, paid: 0n } }))() });
/** What leaving counts, over the same hub. */
mock.module("../sdk/src/stellar.ts", { namedExports: { ...await import("../sdk/src/stellar.ts"), openHub } });
const { dueTo } = await import(`../sdk/src/leave.ts${"?here"}`) as typeof sdk;
mock.module("@flyby/sdk", { namedExports: { ...sdk, lasting: async () => {}, needsMemo: async () => { if (stellar.isDown === true) throw new Error("429"); return stellar.memo; }, openHub, dueTo } });
const XLM = Asset.native().contractId("Test");
/** What asks of the account that signed in is the real one, over a Stellar that may not answer. */
const real = await import("./trust.ts");
const { FROZEN } = await import("./why.ts");
mock.module("./trust.ts", { namedExports: {
  isXlm: real.isXlm, inTime: real.inTime, NEEDED_MS: real.NEEDED_MS, CONFIRM: real.CONFIRM, tied: real.tied, checkFrozen: async () => { if (stellar.isFrozen) throw new Told(FROZEN); }, heldThere: answer(() => stellar.there), roomFor: (_net: unknown, to: string, token: string) => answer(() => stellar.asked.push(token) && (to === stellar.lacks ? undefined : stellar.room))(),
  payable: async (...how: Parameters<typeof real.payable>) => {
    stellar.asked.push(how[2]);
    await (stellar.ready ? stellar.ready() : real.payable(...how));
    return how[1].how === "wallet" && !real.isXlm(how[0], how[2]) ? answer(() => stellar.room)().catch(() => undefined) : undefined;
  },
  isTrusting: (_net: unknown, to: string, token: string, sum: bigint) => answer(() => stellar.asked.push(token) && to !== stellar.lacks && (token === XLM ? stellar.has : typeof stellar.room === "bigint" && stellar.room >= sum))(),
  entryOf: answer(() => (stellar.has ? { balance: stellar.there, numSubEntries: 0, thresholds: { toBytes: () => [1, 0, 0, 0] }, signers: [], ext: { type: "v0" } } : undefined)),
} });
const { notRefused, onlyTheirs } = await import("./passkey.ts");
const { startMoney } = await import("./panel.ts");
import type { Call } from "./account.ts";
import type { Out } from "./purse.ts";
const { Elsewhere, NoWord, Purse } = await import("./purse.ts");

/** Every panel that a test made. */
const tabs: ReturnType<typeof startMoney>[] = [];
const called: Call[] = [{ hash: "1".repeat(32), from: "1", until: "301" }];
let sessions = 0;
/** The page of somebody who has 100 of each coin in the app, with the panel open. */
async function open({ who = { address: me, how: "wallet" } as Partial<Who>, coins = ["XLM"], isNew = false, ...more }: { who?: object; isNew?: boolean; coins?: string[]; inPlay?: () => string; collect?: () => Promise<unknown>; changed?: () => void; comes?: () => bigint; sent?: () => void } = {}) {
  stellar = fresh();
  // In a browser of its own, or what an earlier test left would be an earlier session's.
  for (const key of Object.keys(localStorage)) if (/^app-(outs|in)-/.test(key)) localStorage.removeItem(key);
  // Most have had to do with this app before.
  if (!isNew) for (const account of [me, (who as Partial<Who>).address]) if (account) know("app", account);
  const { flyby } = session();
  // One of its own, as the pages of an earlier test still go on asking.
  flyby.status.operator = ++sessions;
  flyby.status.tokens[0]!.stellar = XLM;
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => (stellar.isDown === true ? Promise.reject(new Error("429")) : { entries: stellar.has ? [{ val: { value: { numSubEntries: 0, ext: { type: "v0" } } } }] : [] }));
  mock.method(rpc.Server.prototype, "getHealth", async () => ({ oldestLedger: 1, latestLedger: 2 }));
  mock.method(rpc.Server.prototype, "getEvents", async () => ({ events: [] }));
  mock.method(flyby_engine.v0_1.ExitEvent, "singleFromReceipt", ({ total }: { total: bigint }) => ({ fields: { total } }));
  const held = { XLM: 100n * TOKEN, TESTUSD: 0n }, went: { to: string; amount: bigint; symbol: string }[] = [], said: string[] = [];
  const totalTo = (to: string) => went.filter((one) => one.to === to).reduce((sum, one) => sum + one.amount, 0n);
  const symbolOf = (token: ContractAddress) => (token[0] === 8 ? "XLM" : "TESTUSD");
  const player = {
    address: address(2), changed() {}, isDeaf: false,
    get account() { return (signIn.who as Who | undefined)?.address ?? me; },
    async held(token: ContractAddress) {
      if (player.isDeaf) throw new Error("no answer");
      return held[symbolOf(token)];
    },
    async payOut(to: string, token: ContractAddress, amount: bigint, before: (sum: bigint, call: Call) => Promise<void>) {
      if (held[symbolOf(token)] < amount) throw new Told("You have less than that here by now, so nothing was sent.");
      onlyTheirs(to);
      await before(amount, called[0]!);
      went.push({ to, amount, symbol: symbolOf(token) });
      held[symbolOf(token)] -= amount;
      return { total: totalTo(to) };
    },
  };
  // What the session has of the last call: that it ran, once it has paid something out.
  Object.assign(flyby.client, { getTransactionReceipt: async () => (went.length ? { execution: { result: "return" }, total: totalTo(went.at(-1)!.to) } : null) });
  let change = (_?: object) => {};
  let stays = (): string | undefined => undefined, asks = async (): Promise<unknown> => undefined;
  const signIn = { who: who as object | undefined, need: async () => signIn.who, onChange: (then: typeof change) => void (change = then), alsoStays: (more: typeof stays, how: typeof asks) => void ([stays, asks] = [more, how]) };
  /** The same account's panel in one more tab. */
  const tab = () => tabs.at(tabs.push(startMoney({ flyby, me: player as never, signIn: signIn as never, name: "app", coins, say: (text) => said.push(text), ...more })) - 1)!;
  const money = tab();
  await money.open();
  await turns();
  const field = (id: string) => dialog()!.all.find((one) => one.id === id)!;
  const type = (id: string, value: string) => { field(id).value = value; (field(id).oninput as () => void)(); };
  return {
    money, tab, held, went, said, player, field, type, 
    /** What a log-out names. The sign-in waits longer for what has no answer. */
    stays: async () => { await Promise.race([asks(), turns()]); return stays(); },
    now: () => stays(),
    status: () => dialog()!.all.find((one) => one.className === "money-status")!.textContent,
    /** The button that is there to move money, or to look an address up. */
    go: () => shown().find((one) => one.className === "money-go")!,
    swap: (to?: object) => { signIn.who = to; change(to); },
  };
}
const dialogs = () => body.children.filter(({ tag }) => tag === "dialog");
/** What of the panel is to be seen. */
const shown = (of: Element = dialog()!): Element[] => of.children.flatMap((one) => (one.hidden ? [] : [one, ...shown(one)]));
/** As another tab would. */
const keep = (purse: InstanceType<typeof Purse>, out: Out) => localStorage.setItem(`${purse["place"]}-${out.id}`, JSON.stringify(out));
const go = async (page: Awaited<ReturnType<typeof open>>) => { page.go().press(); await turns(); };
const until = async (is: () => boolean) => {
  for (const end = Date.now() + 4000; !is(); await new Promise((done) => setTimeout(done, 20))) if (Date.now() > end) assert.fail("It takes too long");
};
afterEach(() => {
  // Also those that a test took off the page, or their looks at the session would keep this file from ending.
  for (const one of tabs.splice(0)) one.close();
  for (const one of dialogs()) one.close();
  leave();
});
after(() => { stellar.paid = 10n ** 18n; stellar.isDown = false; });

test("both sides are shown, and a withdrawal goes to the player's own account and is there once Stellar has paid it", async () => {
  const page = await open();
  assert.ok(says(/^In this app$/) && says(/^On Stellar$/) && says(/^100$/) && says(/^70$/));
  page.type("money-amount", "50");
  assert.equal(page.go().textContent, "Withdraw 50 XLM");
  await go(page);
  assert.deepEqual(page.went, [{ to: me, amount: 50n * TOKEN, symbol: "XLM" }]);
  assert.match(page.status(), /^50 XLM is on its way to your account\.$/);
  await new Promise((done) => setTimeout(done, 600));
  assert.ok(!says(/arrived/), "Stellar has not paid yet");
  stellar.paid = 50n * TOKEN;
  await until(() => /^50 XLM has arrived at your account\.$/.test(page.status()));
  assert.equal(page.went.length, 1);
});

test("an address is looked up and shown in full, and only the press after that sends, and only that amount", async () => {
  const page = await open();
  await press("Send to another address");
  page.type("money-amount", "5");
  page.type("money-address", ` ${friend} `);
  assert.equal(page.go().textContent, "Check the address");
  await go(page);
  assert.deepEqual(page.went, []);
  assert.ok(shown().some(({ textContent }) => textContent.replaceAll(" ", "") === friend && textContent !== friend));
  const warning = shown().findIndex(({ tag, textContent }) => tag === "p" && /can't be undone.*memo/.test(textContent));
  assert.ok(warning >= 0 && warning < shown().indexOf(page.go()), "nobody gets to the button without passing the warning");
  assert.equal(page.go().textContent, "Send 5 XLM to this address");
  await go(page);
  assert.deepEqual(page.went, [{ to: friend, amount: 5n * TOKEN, symbol: "XLM" }]);
});

test("whatever is typed after an address was confirmed has to be confirmed again", async () => {
  const page = await open();
  const check = async (to: string) => {
    page.type("money-amount", "5");
    page.type("money-address", to);
    await go(page);
  };
  await press("Send to another address");
  await check(friend);
  await press("Go back");
  await check(other);
  await go(page);
  assert.deepEqual(page.went.map(({ to }) => to), [other]);
  await check(friend);
  // A field that changes behind it, as a browser fills one in.
  page.type("money-address", other);
  assert.equal(page.go().textContent, "Check the address");
  await go(page);
  dialog()!.close();
  await page.money.open();
  assert.match(page.go().textContent, /^(Check the address|Withdraw)$/);
  assert.equal(page.went.length, 1);
});

test("an address that can't be paid by then, though it could when it was looked up, gets nothing", async () => {
  const page = await open();
  await press("Send to another address");
  page.type("money-amount", "5");
  page.type("money-address", friend);
  await go(page);
  stellar.memo = true;
  await go(page);
  assert.match(page.status(), /needs a note with each payment/);
  assert.deepEqual(page.went, []);
});

test("their own address in that field is their own account", async () => {
  const page = await open();
  await press("Send to another address");
  page.type("money-amount", "5");
  page.type("money-address", me);
  await go(page);
  assert.deepEqual(page.went.map(({ to }) => to), [me]);
  assert.match(page.status(), /to your account/);
});

test("so is a passkey's, which is a contract's address", async () => {
  const mine = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
  const page = await open({ who: { address: mine, how: "passkey", signer: async () => ({}) } });
  await press("Send to another address");
  page.type("money-amount", "5");
  page.type("money-address", ` ${mine} `);
  await go(page);
  assert.deepEqual(page.went, [], "nobody has looked whose it is");
  showTheirs(mine);
  await go(page);
  assert.deepEqual(page.went, [{ to: mine, amount: 5n * TOKEN, symbol: "XLM" }]);
});

test("Enter moves nothing", async () => {
  const page = await open();
  page.type("money-amount", "5");
  for (const id of ["money-amount", "money-address"]) {
    const e = Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter" });
    page.field(id).dispatchEvent(e);
    assert.equal(e.defaultPrevented, true);
  }
  await turns();
  assert.deepEqual(page.went, []);
  assert.ok(!dialog()!.all.some(({ tag }) => tag === "form"), "nor does a form send it");
});

test("only an amount that they have is sent", async () => {
  const page = await open();
  for (const [amount, says] of [["101", /To withdraw, you have 100 XLM/], ["", /./], ["0", /./], ["-5", /./], ["5e1", /./], ["abc", /./], ["1.123456789", /./]] as const) {
    page.type("money-amount", amount);
    await go(page);
    assert.match(page.status(), says, amount);
  }
  assert.deepEqual(page.went, []);
  await press("All");
  assert.equal(page.field("money-amount").value, "100");
  await go(page);
  assert.deepEqual(page.went.map(({ amount }) => amount), [100n * TOKEN]);
});

test("after a withdrawal that failed the page reads what there is now, as another tab may have taken it", async () => {
  let reads = 0;
  const page = await open({ changed: () => void reads++ });
  page.type("money-amount", "5");
  page.held.XLM = 0n;
  reads = 0;
  await go(page);
  assert.deepEqual([page.went, reads], [[], 1]);
});

test("two presses send it once", async () => {
  const page = await open();
  page.type("money-amount", "5");
  const button = page.go();
  button.press();
  button.press();
  await turns();
  button.press();
  await turns();
  assert.equal(page.went.length, 1);
});

test("nothing leaves if the panel was closed before the account was ready, or if they refused it", async () => {
  for (const ends of ["closed", "refused"]) {
    const page = await open();
    let ready = () => {}, refuse = (_: Error) => {};
    stellar.ready = () => new Promise((done, failed) => ([ready, refuse] = [done, failed]));
    page.type("money-amount", "5");
    await go(page);
    if (ends === "closed") (dialog()!.close(), ready());
    else refuse(new Told("You didn't approve it, so nothing was sent."));
    await turns();
    assert.match(page.status(), /nothing was sent/i);
    assert.deepEqual(page.went, []);
    dialog()!.close();
    leave();
  }
});

test("without an answer from Stellar nothing goes to any account, as it may be locked", async () => {
  const page = await open();
  stellar.isDown = true;
  await press("Send to another address");
  page.type("money-amount", "5");
  page.type("money-address", friend);
  await go(page);
  assert.match(page.status(), /Stellar didn't answer, so we couldn't check that address/);
  assert.deepEqual(page.went, []);
  await press("Send to my own account");
  await go(page);
  assert.deepEqual([page.went, page.status()], [[], "Stellar didn't answer, so nothing was sent. Try again in a moment."]);
  stellar.isDown = false;
  await go(page);
  assert.deepEqual(page.went.map(({ to }) => to), [me]);
});

test("dollars go to an account that isn't locked and needs no memo without any other answer from Stellar, and wait for what it lacks", async () => {
  const page = await open({ coins: ["TESTUSD"] });
  page.held.TESTUSD = 100n * TOKEN;
  dialog()!.close();
  await page.money.open();
  await until(() => page.go().ariaDisabled !== "true");
  stellar.isDown = "but for locks and memos";
  page.type("money-amount", "30");
  await go(page);
  assert.deepEqual([page.went, page.status()], [[{ to: me, amount: 30n * TOKEN, symbol: "TESTUSD" }], "$30.00 is on its way to your account."]);
});

test("a balance here that can't be read stops nobody", async () => {
  const page = await open();
  const { held } = page.player;
  page.player.held = async () => { throw new Error("no answer"); };
  page.swap({ address: me, how: "wallet" });
  page.type("money-amount", "5");
  await go(page);
  assert.equal(page.went.length, 1);
  page.player.held = held;
});

test("one whose passkey does not work any more can still send to another address", async () => {
  const page = await open({ who: { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", signer: async () => { throw new Told("That passkey is not theirs"); } } });
  stellar.ready = async () => { throw new Told("That passkey is not theirs"); };
  await press("Send to another address");
  page.type("money-amount", "5");
  page.type("money-address", friend);
  await go(page);
  await go(page);
  assert.deepEqual(page.went.map(({ to }) => to), [friend]);
});

test("a refused account can send what it has here to another address, which is asked for first, and nothing to itself", async () => {
  const mine = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
  refuse(mine);
  let asked = 0;
  const signer = async () => { asked++; notRefused(mine); };
  // As the page has it, and not this test's own.
  stellar.ready = signer;
  const page = await open({ who: { address: mine, how: "passkey", signer } });
  page.type("money-amount", "5");
  page.type("money-address", friend);
  await go(page);
  await go(page);
  assert.deepEqual([page.went.map(({ to }) => to), asked], [[friend], 0]);
  await press("Send to my own account");
  page.type("money-amount", "5");
  await go(page);
  assert.match(page.status(), /^Somebody else may be able to spend from your passkey's account/);
  assert.deepEqual([page.went.length, asked], [1, 1]);
  localStorage.removeItem("flyby-refused");
});

test("XLM in an app that plays with dollars shows while they have some here, and can leave, and dollars elsewhere do not", async () => {
  const page = await open({ coins: ["TESTUSD"] });
  assert.ok(says(/^Test XLM$/) && says(/^Test dollars$/));
  await press("Test XLM");
  page.type("money-amount", "100");
  await go(page);
  assert.deepEqual(page.went, [{ to: me, amount: 100n * TOKEN, symbol: "XLM" }]);
  await until(() => says(/^0$/));
  dialog()!.close();
  await page.money.open();
  await turns();
  assert.ok(!shown().some(({ textContent }) => textContent === "Test XLM"));
  dialog()!.close();
  leave();
  const plain = await open();
  plain.held.TESTUSD = 1000n * TOKEN;
  dialog()!.close();
  await plain.money.open();
  await turns();
  assert.ok(!shown().some(({ textContent }) => /TESTUSD|dollars/.test(textContent)));
});

test("what the app owes them is collected as it opens, and what can't leave yet is named", async () => {
  let collected = 0;
  await open({ collect: async () => void collected++, inPlay: () => "$20.00 is in open bets." });
  assert.equal(collected, 1);
  assert.ok(says(/\$20\.00 is in open bets\./));
});

test("money that comes is told step by step, and what went wrong with it too", async (t) => {
  const page = await open(), bring = t.mock.method(Purse.prototype, "bring", async (...[, , , steps]: Parameters<InstanceType<typeof Purse>["bring"]>) => {
    steps!.signed!();
    return 20n * TOKEN;
  });
  t.mock.method(Purse.prototype, "resume", async () => {});
  await press("← Add to this app");
  await turns();
  page.type("money-amount", "71");
  await go(page);
  assert.match(page.status(), /Your account on Stellar can send/);
  assert.equal(bring.mock.callCount(), 0);
  page.type("money-amount", "20");
  await go(page);
  assert.equal(page.status(), "20 XLM is here.");
  bring.mock.mockImplementation(async () => 50n * TOKEN);
  page.type("money-amount", "20");
  await go(page);
  assert.equal(page.status(), "50 XLM from before is here. Your 20 XLM wasn't sent, so press again to add that too.");
  assert.equal(page.field("money-amount").value, "20");
  bring.mock.mockImplementation(async () => 20n * TOKEN);
  await go(page);
  assert.equal(page.status(), "20 XLM from before is here. Your 20 XLM wasn't sent, so press again to add that too.", "another tab's, of the same amount");
  assert.equal(page.field("money-amount").value, "20");
  bring.mock.mockImplementation(async () => 0n);
  await go(page);
  assert.match(page.status(), /^Your other tab is done, so nothing was sent from this one\./);
  assert.equal(page.field("money-amount").value, "", "or the next press would add it twice");
  page.type("money-amount", "20");
  for (const [error, says] of [
    [new Told("Your account on Stellar has less than that to send, so nothing was sent."), /has less than that to send/],
    [new Error("The wallet did not sign this transaction for G on this network"), /another account or network/],
    [new WalletError("no"), /didn't approve it/],
    [new Error("the simulation failed"), /didn't go through, and nothing was sent/],
    [new Error("Stellar cannot say whether the transaction ab landed"), /don't know yet whether it went through/],
  ] as const) {
    bring.mock.mockImplementation(async () => { throw error; });
    await go(page);
    assert.match(page.status(), says);
  }
  bring.mock.mockImplementation(async () => { throw new NoWord("No answer yet for your 20 XLM. This page goes on asking while this session runs, also if you open it again later."); });
  await go(page);
  assert.match(page.status(), /^No answer yet for your 20 XLM\. This page goes on asking/);
});

test("nobody is asked to approve it once they have closed the panel", async (t) => {
  const page = await open();
  let ready = () => {}, approved = 0;
  t.mock.method(Purse.prototype, "bring", async (_who: object, _coin: object, _sum: bigint, { asks }: { asks: () => void }) => {
    await new Promise<void>((done) => (ready = done));
    asks();
    approved++;
    return true;
  });
  await press("← Add to this app");
  page.type("money-amount", "20");
  await go(page);
  dialog()!.close();
  ready();
  await turns();
  assert.equal(approved, 0);
  assert.match(page.status(), /Nothing was sent, as you closed this/);
  // Nor if they have opened it again by then.
  await page.money.open();
  await press("← Add to this app");
  page.type("money-amount", "20");
  await go(page);
  dialog()!.close();
  await page.money.open();
  ready();
  await turns();
  assert.equal(approved, 0);
  assert.match(page.status(), /Nothing was sent, as you closed this/);
});

test("a slow read of Stellar does not undo a newer one", async (t) => {
  const page = await open(), reads: ((sum: { all: bigint; free: bigint }) => void)[] = [];
  t.mock.method(Purse.prototype, "there", () => new Promise((done) => reads.push(done)));
  for (let i = 0; i < 2; i++) (dialog()!.close(), await page.money.open(), await turns());
  const both = [reads.slice(0, 2), reads.slice(2)] as const;
  assert.equal(reads.length, 4);
  both[1].forEach((done) => done({ all: 9n * TOKEN, free: 9n * TOKEN }));
  await turns();
  both[0].forEach((done) => done({ all: 8n * TOKEN, free: 8n * TOKEN }));
  await turns();
  assert.ok(says(/^9$/) && !says(/^8$/));
});

test("Stellar is asked again after a read that failed, one read at a time, and never by a closed panel", async (t) => {
  const page = await open(), { setTimeout: wait } = globalThis, asked: { done: (sum: { all: bigint; free: bigint }) => void; failed: (why: Error) => void }[] = [];
  dialog()!.close();
  t.mock.method(globalThis, "setTimeout", (work: () => void) => wait(work, 1));
  const some = () => new Promise((done) => wait(done, 30));
  await some();
  t.mock.method(Purse.prototype, "there", () => new Promise((done, failed) => asked.push({ done, failed })));
  await page.money.open();
  await until(() => asked.length === 2);
  await some();
  assert.equal(asked.length, 2, "a slow one is waited for");
  asked.splice(0).forEach(({ failed }) => failed(new Error("429")));
  await until(() => asked.length === 2);
  asked.splice(0).forEach(({ done }) => done({ all: 9n * TOKEN, free: 0n }));
  await until(() => says(/^9$/) && asked.length === 2);
  dialog()!.close();
  asked.splice(0).forEach(({ done }) => done({ all: 9n * TOKEN, free: 0n }));
  await some();
  assert.equal(asked.length, 0);
});

test("nothing of one account is shown to another, and signing out closes it", async () => {
  const page = await open();
  assert.ok(says(/^70$/));
  stellar.isDown = page.player.isDeaf = true;
  page.swap({ address: other, how: "wallet" });
  assert.ok(!says(/^(70|100)$/) && says(new RegExp(`^${other.slice(0, 4)}…`)));
  page.swap();
  assert.equal(dialog()!.open, false);
});

test("what arrives once the panel is closed is said on the page", async () => {
  const page = await open();
  page.type("money-amount", "5");
  await go(page);
  dialog()!.close();
  stellar.paid = 5n * TOKEN;
  await until(() => page.said.length > 0);
  assert.deepEqual(page.said, ["5 XLM has arrived at your account."]);
});

test("a withdrawal that failed says whether anything was sent", async () => {
  const page = await open(), { payOut } = page.player;
  const refused = Object.assign(new Error("Transaction failed (abort)"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  for (const [why, says] of [
    [new Told("There is nothing left to withdraw."), /^There is nothing left to withdraw\.$/],
    [refused, /^The session refused it, so nothing was sent\. Your money is still here\.$/],
    [new sdk.NotTaken("full"), /nothing was sent|wasn't sent|didn't take/],
  ] as const) {
    page.player.payOut = async (...[, , amount, before]) => {
      // What it finds out itself comes before the call is signed.
      if (!(why instanceof Told)) await before(amount, called[0]!);
      throw why;
    };
    page.type("money-amount", "5");
    await go(page);
    assert.match(page.status(), says, why.message);
  }
  page.player.payOut = payOut;
});

test("what fails once the panel is closed is said on the page, and once more as they open it again", async () => {
  const page = await open(), { payOut } = page.player;
  let refuse = (_: Error) => {};
  page.player.payOut = async (...[, , amount, before]) => {
    await before(amount, called[0]!);
    return new Promise((_, failed) => (refuse = failed));
  };
  page.type("money-amount", "5");
  await go(page);
  dialog()!.close();
  refuse(new sdk.NotTaken("Too many cash-outs"));
  await turns();
  const why = "Many people are withdrawing, so nothing was sent. Try again in half a minute.";
  assert.deepEqual(page.said, [why]);
  await page.money.open();
  await turns();
  assert.equal(page.status(), why);
  assert.ok(says(/^\d+ \w+, \d\d:\d\d 5 XLM to your account wasn't sent\./));
  dialog()!.close();
  await page.money.open();
  assert.equal(page.status(), "");
  page.player.payOut = payOut;
});

test("a record that is gone once the call was sent never has the page say that nothing was sent", async () => {
  for (const hasAnswer of [true, false]) {
    const page = await open(), { payOut } = page.player;
    page.player.payOut = async (to, token, amount, before) => {
      await before(amount, called[0]!);
      for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
      const receipt = await payOut(to, token, amount, async () => {});
      if (!hasAnswer) throw new sdk.NoAnswer("no answer");
      return receipt;
    };
    if (!hasAnswer) mock.method(Purse.prototype, "look" as never, async () => undefined);
    page.type("money-amount", "5");
    await go(page);
    const status = page.status();
    assert.doesNotMatch(status, /nothing was sent/);
    assert.match(status, hasAnswer ? /^5 XLM is on its way to your account\.$/ : /^No answer yet for your 5 XLM, so we can't tell whether it went out\. .*Look at your balance before you send it again\.$/);
    assert.deepEqual([page.went.length, page.money.purse.outs.length], [1, 1]);
    // Or it would be followed into the next test.
    page.money.purse["drop"](page.money.purse.outs[0]!.id);
    dialog()!.close();
    leave();
  }
});

test("what the app has on its way by itself is in the list too", async () => {
  let sum = 1000n * TOKEN;
  const page = await open({ comes: () => sum });
  assert.ok(says(/^You approved 1000 XLM from Stellar\. It isn't here yet\.$/));
  const bring = mock.method(Purse.prototype, "bring", async () => 20n * TOKEN);
  await press("← Add to this app");
  await turns();
  page.type("money-amount", "20");
  await go(page);
  assert.equal(page.status(), "Your 1000 XLM from before is still on its way. Add more once it's here.");
  assert.equal(bring.mock.callCount(), 0);
  bring.mock.restore();
  sum = 0n;
  tell("storage");
  assert.ok(!says(/You approved/));
  assert.equal(page.money.coming(), 0n);
});

test("a deposit on its way is in the list, also after the panel was opened anew, and gone once it is here", async (t) => {
  const page = await open(), { purse } = page.money;
  t.mock.method(Purse.prototype, "resume", async () => {});
  const place = purse["deposit"](purse.coins[0]!).place;
  assert.ok(!says(/You approved/));
  localStorage.setItem(place, `${20n * TOKEN} signed`);
  dialog()!.close();
  await page.money.open();
  await turns();
  assert.ok(says(/^You approved 20 XLM from Stellar\. It isn't here yet\.$/));
  localStorage.removeItem(place);
  tell("storage");
  assert.ok(!says(/You approved/));
});

test("what was said of one without an end gives way to its end, also if another tab found that", async (t) => {
  t.mock.method(Purse.prototype, "withdraw", async function (this: InstanceType<typeof Purse>) {
    this["keep"]({ id: "a", symbol: "XLM", to: me, amount: String(5n * TOKEN), calls: called, at: Date.now() });
    throw Object.assign(new NoWord("No answer yet for your 5 XLM. This page goes on asking while this session runs, also if you open it again later."), { out: this.outs[0] });
  });
  const page = await open(), { purse } = page.money;
  page.type("money-amount", "5");
  await go(page);
  assert.match(page.status(), /^No answer yet for your 5 XLM/);
  keep(purse, { ...purse.outs[0]!, total: String(5n * TOKEN), isPaid: true });
  tell("storage");
  assert.equal(page.status(), "The 5 XLM from before has arrived at your account.");
  assert.deepEqual(page.said, []);
});

test("nothing goes to an account that is refused after it was looked up, and before the money leaves", async () => {
  const mine = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
  const page = await open({ who: { address: mine, how: "passkey", signer: async () => {}, takesPayment: async () => {} } });
  const { payOut } = page.player;
  showTheirs(mine);
  page.player.payOut = async (...how) => (refuse(mine), payOut(...how));
  page.type("money-amount", "5");
  await go(page);
  localStorage.removeItem("flyby-refused");
  assert.deepEqual([page.went, page.money.purse.outs], [[], []]);
  assert.match(page.status(), /^Somebody else may be able to spend from your passkey's account/);
});

test("a passkey's account is made ready again while they type how much to add, once at a time, and only a press may ask for the passkey", async () => {
  let [asked, done] = [0, () => {}], isPress = false;
  const signer = (asks?: () => void) => {
    assert.equal(!!asks, isPress);
    asks?.();
    if (isPress) throw new Told("They said no");
    return (asked++, new Promise<void>((is) => (done = is)));
  };
  const page = await open({ who: { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", signer } });
  page.type("money-amount", "1");
  assert.equal(asked, 0, "a withdrawal signs nothing on Stellar");
  page.money.close();
  await page.money.open("Add money");
  for (const [typed, is] of [["1", 1], ["12", 1]] as const) {
    page.type("money-amount", typed);
    assert.equal(asked, is);
  }
  done();
  await turns();
  page.type("money-amount", "125");
  assert.equal(asked, 2);
  done();
  await turns();
  (page.go() as unknown as HTMLElement).onpointerenter!({} as never);
  assert.equal(asked, 3, "also right before they press");
  page.type("money-amount", "12");
  done();
  await turns();
  isPress = true;
  const told: string[] = [], status = dialog()!.all.find((one) => one.className === "money-status")!;
  let now = status.textContent;
  Object.defineProperty(status, "textContent", { get: () => now, set: (text: string) => void told.push(now = text) });
  await go(page);
  assert(told.some((text) => /^Confirm it with your passkey\. Each app now asks for that once/.test(text)), told.join());
  assert.equal(page.status(), "They said no");
});

test("a coin that its issuer has frozen isn't asked for, and the panel says who can change that", async () => {
  let signed = 0;
  const page = await open({ who: { address: me, how: "wallet", signer: async () => ({ address: me, signTransaction: async () => void signed++ }) }, coins: ["TESTUSD"] });
  page.money.close();
  await page.money.open("Add money");
  await turns();
  stellar.isFrozen = true;
  page.type("money-amount", "1");
  await go(page);
  assert.match(page.status(), /^The issuer of this coin has frozen it in your account/);
  assert.equal(signed, 0);
});

test("closing the panel stops a withdrawal also while an earlier one is looked up", async (t) => {
  const page = await open();
  let look = () => {};
  t.mock.method(Purse.prototype, "settle" as never, () => new Promise<void>((done) => (look = done)));
  keep(page.money.purse, { id: "a", symbol: "XLM", to: me, amount: String(TOKEN), calls: called, at: Date.now() });
  page.type("money-amount", "5");
  await go(page);
  assert.equal(page.status(), "One moment, looking up an earlier withdrawal");
  dialog()!.close();
  look();
  await turns();
  await turns();
  assert.deepEqual([page.went, page.said], [[], ["Nothing was sent, as you closed this before it was ready."]]);
});

test("a press ends with the opening it was made in, and nothing can be picked while it runs", async (t) => {
  const page = await open({ coins: ["XLM", "TESTUSD"] });
  const looks: ((went: boolean) => void)[] = [];
  t.mock.method(Purse.prototype, "settle" as never, () => new Promise<boolean>((done) => looks.push(done)));
  keep(page.money.purse, { id: "a", symbol: "XLM", to: me, amount: String(TOKEN), calls: called, at: Date.now() });
  page.type("money-amount", "5");
  await go(page);
  const pick = (name: string) => shown().find(({ textContent }) => textContent === name)!;
  for (const name of ["Withdraw to Stellar →", "← Add to this app", "Test XLM", "Test dollars"]) assert.equal(pick(name).ariaDisabled, "true", name);
  // One that has the keyboard still takes a press.
  pick("← Add to this app").press();
  pick("Test dollars").press();
  assert.equal(page.go().textContent, "Withdraw 5 XLM");
  dialog()!.close();
  await page.money.open();
  for (const look of looks) look(false);
  await turns();
  await turns();
  assert.deepEqual([page.went, page.status()], [[], "Nothing was sent, as you closed this before it was ready."]);
  assert.equal(pick("← Add to this app").ariaDisabled, "false");
});

test("what was said of one without an answer is not said again once it has arrived, but its arrival is until it was seen", async () => {
  const page = await open(), { payOut } = page.player;
  let lose = () => {};
  page.player.payOut = async (...how) => {
    await payOut(...how);
    return new Promise((_, failed) => (lose = () => failed(new sdk.NoAnswer("no answer"))));
  };
  const look = mock.method(Purse.prototype, "look" as never, async () => undefined);
  page.type("money-amount", "5");
  await go(page);
  dialog()!.close();
  lose();
  await turns();
  assert.match(page.said.join(), /^No answer yet for your 5 XLM/);
  look.mock.restore();
  const { purse } = page.money;
  purse["keep"]({ ...purse.outs[0]!, total: String(5n * TOKEN), isPaid: true });
  const arrival = "The 5 XLM from before has arrived at your account.";
  assert.equal(page.said.at(-1), arrival);
  for (const says of [arrival, ""]) {
    await page.money.open();
    assert.equal(page.status(), says);
    dialog()!.close();
  }
});

test("what was done, and what arrived meanwhile, is said on the page if the panel is closed by then", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money, { payOut } = page.player;
  page.type("money-amount", "5");
  await go(page);
  let answer = () => {};
  page.player.payOut = async (...how) => {
    const receipt = await payOut(...how);
    await new Promise<void>((done) => (answer = done));
    return receipt;
  };
  page.type("money-amount", "20");
  await go(page);
  purse["keep"]({ ...purse.outs.find(({ amount }) => amount === String(5n * TOKEN))!, isPaid: true });
  dialog()!.close();
  answer();
  await turns();
  assert.deepEqual(page.said, ["The 5 XLM from before has arrived at your account. 20 XLM is on its way to your account."]);
});

test("with nothing left to withdraw the button is off, and the panel says where new test money comes from", async () => {
  const page = await open();
  page.type("money-amount", "100");
  await go(page);
  await until(() => page.go().ariaDisabled === "true");
  assert.equal(page.go().textContent, "Withdraw");
  assert.equal(page.status(), "100 XLM is on its way to your account.");
  page.type("money-amount", "1");
  await go(page);
  assert.deepEqual([page.status(), says(/^Nothing to withdraw right now\. The app gives you new test money when you go on\.$/)], ["", true]);
});

test("what is on its way to an account takes room there too", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open({ coins: ["TESTUSD"] }), { purse } = page.money;
  for (const to of [me, friend]) keep(purse, lost({ id: to, symbol: "TESTUSD", to, total: "1", isUntold: false, amount: String(10n * TOKEN) }));
  page.held.TESTUSD = 100n * TOKEN;
  dialog()!.close();
  await page.money.open();
  await until(() => page.go().ariaDisabled !== "true");
  stellar.ready = async () => {};
  stellar.room = 15n * TOKEN;
  page.type("money-amount", "10");
  await go(page);
  assert.match(page.status(), /with room for \$5\.00 more\./);
  await press("Send to another address");
  page.type("money-address", friend);
  await go(page);
  assert.equal(page.status(), "That account can't take that much TESTUSD with what's on its way there already.");
  assert.deepEqual(page.went, []);
});

test("an app that gives no new test money doesn't promise any", async () => {
  const page = await open({ coins: ["XLM", "TESTUSD"] });
  await press("Test dollars");
  dialog()!.close();
  await page.money.open();
  await until(() => page.go().ariaDisabled === "true");
  assert.deepEqual([says(/^Nothing to withdraw right now\.$/), says(/new test money/)], [true, false]);
});

test("one's own account is asked for room too, and without an answer the money can leave", async () => {
  const page = await open({ coins: ["TESTUSD"] });
  page.held.TESTUSD = 100n * TOKEN;
  dialog()!.close();
  await page.money.open();
  await until(() => page.go().ariaDisabled !== "true");
  stellar.ready = async () => {};
  stellar.room = 10n * TOKEN;
  page.type("money-amount", "50");
  await go(page);
  assert.equal(page.status(), "Your account on Stellar has a limit for this coin, with room for $10.00 more. Withdraw less, or raise the limit in your wallet.");
  assert.deepEqual(page.went, []);
  page.type("money-amount", "10");
  await go(page);
  stellar.room = undefined;
  page.type("money-amount", "20");
  await go(page);
  stellar.isDown = true;
  page.type("money-amount", "30");
  await go(page);
  assert.deepEqual(page.went.map(({ amount }) => amount), [10n * TOKEN, 20n * TOKEN, 30n * TOKEN]);
});

test("what an account can't take yet is said to wait, with a way to let it in", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** Until the account on Stellar is read again. */
  const later = async () => {
    await turns();
    t.mock.timers.tick(5000);
    await turns();
  };
  const page = await open({ coins: ["TESTUSD"] });
  page.held.TESTUSD = 100n * TOKEN;
  dialog()!.close();
  await page.money.open();
  await later();
  // Stellar didn't say it before the money left.
  let asked = 0;
  stellar.ready = async () => {};
  stellar.room = undefined;
  page.type("money-amount", "50");
  await go(page);
  await later();
  const WAITS = "is waiting, as your account on Stellar can't take it yet.";
  assert.equal(page.status(), `$50.00 ${WAITS}`);
  assert.ok(!says(/on its way/));
  // The $50 has left, so whatever goes wrong now, nothing says that it hasn't.
  for (const [e, says] of [
    [new WalletError("no"), "You didn't approve it."],
    [new Error("503"), "That didn't go through. Try again."],
    [new Error("The transaction did not land in time"), "Stellar is busy and didn't take it in time. Try again."],
    [new Error("The wallet did not sign this transaction for G on this network"), "Your wallet signed for another account or network. Set it to testnet and the account you logged in with."],
    [new Error("Too many requests"), "Too many calls from your network. Wait a few seconds and try again."],
    [new Told(FROZEN), FROZEN],
  ] as const) {
    stellar.ready = async () => { asked++; throw e; };
    await press("Let my account take it");
    await turns();
    assert.equal(page.status(), says);
  }
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  stellar.ready = async () => { asked++; throw new Error("fetch failed"); };
  await press("Let my account take it");
  await turns();
  assert.equal(page.status(), "You're offline. Connect and try again.");
  Reflect.deleteProperty(navigator, "onLine");
  assert.equal(asked, 7);
  assert.ok(says(/^.*\$50\.00 is waiting, as your account on Stellar can't take it yet\. .*$/));
  // They approved it, and whoever issues the coin hasn't let the account have it.
  stellar.ready = async () => {};
  await press("Let my account take it");
  await turns();
  assert.match(page.status(), /^Stellar doesn't show yet that your account can take it\. If that stays so, whoever issues this coin has to allow your account first\.$/);
  // Nothing they could approve ends a freeze.
  stellar.room = "frozen";
  stellar.asked.length = 0;
  await later();
  assert.equal(stellar.asked.length, 1, "Stellar is asked once for all of it");
  assert.ok(says(/\$50\.00 is waiting for your account, as the issuer of this coin has frozen it there or doesn't let that account hold it\. Only the issuer can change that\./));
  assert.ok(!says(/Let my account take it/));
  stellar.room = undefined;
  await later();
  stellar.ready = async () => { stellar.room = 1000n * TOKEN; };
  await press("Let my account take it");
  await turns();
  assert.equal(page.status(), "Your account can take it now. What waits arrives within ten minutes.");
  assert.ok(says(/\$50\.00 is on its way to your account/));
  assert.ok(!says(/is waiting/));
  assert.equal(page.went.length, 1);
  // Without an answer it says what it knows.
  stellar.isDown = true;
  await later();
  assert.ok(says(/\$50\.00 is on its way to your account/));
});

test("what the panel says of a withdrawal is not said again in the list, and is once something else is typed", async () => {
  const page = await open({ coins: ["TESTUSD"] });
  page.held.TESTUSD = 1000n * TOKEN;
  await until(() => says(/^\$1,000\.00$/));
  await press("Send to another address");
  page.type("money-amount", "978.5");
  page.type("money-address", friend);
  await go(page);
  assert.equal(page.go().textContent, "Send $978.50 to this address");
  await go(page);
  const to = `${friend.slice(0, 4)}…${friend.slice(-4)}`, row = () => dialog()!.all.find(({ tag, textContent }) => tag === "li" && textContent.includes("$978.50"))!.textContent;
  assert.equal(page.status(), `$978.50 is on its way to ${to}.`);
  assert.match(row(), /^\d+ \w+, \d\d:\d\d \$978\.50 to \w{4}…\w{4}\. /);
  assert.deepEqual([page.field("money-amount").value, page.field("money-address").value], ["", ""]);
  page.type("money-amount", "1");
  assert.equal(page.status(), "");
  assert.match(row(), /\$978\.50 is on its way to/);
});

test("a tab whose other one is withdrawing says that only until there is news", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money;
  page.type("money-amount", "5");
  await go(page);
  const refuse = t.mock.method(Purse.prototype, "withdraw", async () => { throw new Elsewhere("Your other tab is withdrawing right now, so nothing was sent from this one."); });
  page.type("money-amount", "25");
  await go(page);
  assert.equal(page.status(), "Your other tab is withdrawing right now, so nothing was sent from this one.");
  purse["keep"]({ ...purse.outs[0]!, isPaid: true });
  assert.equal(page.status(), "The 5 XLM from before has arrived at your account.");
  assert.equal(refuse.mock.callCount(), 1);
  // Nor is it said if that news came while the press waited for the other tab.
  refuse.mock.mockImplementation(async () => {
    purse["keep"]({ ...purse.outs[0]!, id: "later", isPaid: true, isUntold: false });
    throw new Elsewhere("Your other tab is withdrawing right now, so nothing was sent from this one.");
  });
  page.type("money-amount", "25");
  await go(page);
  assert.equal(page.status(), "The 5 XLM from before has arrived at your account.");
  // Also of one that they knew had left.
  purse["keep"]({ ...purse.outs[0]!, id: "known", isPaid: false, amount: String(7n * TOKEN), total: "1", isUntold: false });
  purse.saw(purse.untold);
  refuse.mock.mockImplementation(async () => {
    purse["note"](purse.outs.find(({ id }) => id === "known")!, { isPaid: true });
    throw new Elsewhere("Your other tab is withdrawing right now, so nothing was sent from this one.");
  });
  page.type("money-amount", "25");
  await go(page);
  assert.equal(page.status(), "The 7 XLM from before has arrived at your account.");
});

test("a press that began in the box, as text is selected, closes nothing", async () => {
  await open();
  const box = dialog()!, press = (from: unknown, to: unknown) => {
    (box as unknown as { onpointerdown(e: object): void }).onpointerdown({ target: from });
    (box.onclick as (e: object) => void)({ target: to });
  };
  press(box.children[0], box);
  assert.equal(box.open, true);
  press(box, box);
  assert.equal(box.open, false);
});

test("one that nobody can tell the end of stays until the player removes it, and is called so only once it was looked for", async (t) => {
  let look = (_?: undefined) => {};
  t.mock.method(Purse.prototype, "look" as never, () => new Promise<undefined>((done) => (look = done)));
  const page = await open(), { purse } = page.money;
  const old = { id: "a", symbol: "XLM", to: friend, amount: String(5n * TOKEN), calls: called, at: Date.now() - 11 * 60_000 };
  keep(purse, old);
  dialog()!.close();
  await page.money.open();
  await turns();
  assert.deepEqual([says(/looking up whether it went out/), shown().some(({ textContent }) => textContent === "Remove")], [true, false]);
  look();
  await turns();
  assert.ok(says(/we can't tell whether it went out\. Look at the account, and remove this once you know\./));
  assert.ok(shown().some(({ textContent }) => textContent === "See the account"));
  await press("Remove");
  await turns();
  assert.deepEqual([purse.outs, says(/we can't tell/)], [[], false]);
});

test("what ended while nobody looked is said by the next page, and the rest is gone on with, also where the app is not ready for it yet", async (t) => {
  const { money, player, swap } = await open(), { purse } = money, { flyby } = purse as unknown as { flyby: sdk.Flyby };
  // The page before is gone.
  dialog()!.close();
  swap();
  keep(purse, { id: "a", symbol: "XLM", to: me, amount: String(5n * TOKEN), calls: called, at: Date.now(), total: "1", isPaid: true, isUntold: true });
  keep(purse, { id: "b", symbol: "XLM", to: friend, amount: String(7n * TOKEN), calls: called, at: Date.now() - 1, isUntold: true });
  localStorage.setItem(purse["deposit"](purse.coins[0]!).place, `${50n * TOKEN} signed`);
  const said: string[] = [], asked: unknown[] = [], brings = t.mock.method(Purse.prototype, "bring", async () => { localStorage.removeItem(purse["deposit"](purse.coins[0]!).place); return 50n * TOKEN; });
  Object.assign(flyby.client, { getTransactionReceipt: async (of: unknown) => void asked.push(of) });
  const signIn = { who: { address: me, how: "wallet" }, need: async () => signIn.who, onChange() {}, alsoStays() {} };
  // As the apps have it: what `changed` calls comes further down the page.
  startMoney({ flyby, me: player as never, signIn: signIn as never, name: "app", coins: ["XLM"], say: (text) => said.push(text), changed: () => void again() });
  assert.deepEqual([said, purse.outs[0]!.isUntold], [[], true], "whoever presses now still hears of it first");
  const again = async () => {};
  await until(() => asked.length > 0 && said.length > 1);
  assert.deepEqual([said.slice(0, 2), purse.outs.map(({ isUntold }) => isUntold)], [["The 5 XLM from before has arrived at your account.", "The 5 XLM from before has arrived at your account. 50 XLM from Stellar is here."], [true, true]]);
  assert.equal(brings.mock.callCount(), 1);
});

test("an app that fails at what changed keeps nobody from hearing how a withdrawal ended", async () => {
  const page = await open({ changed: () => { throw new Error("The page can't show that"); } });
  page.type("money-amount", "5");
  await go(page);
  dialog()!.close();
  stellar.paid = 5n * TOKEN;
  await until(() => page.said.length > 0);
  assert.deepEqual(page.said, ["5 XLM has arrived at your account."]);
});

test("the end of a withdrawal leaves the amount of a deposit as it was typed", async () => {
  const page = await open(), { purse } = page.money;
  keep(purse, { id: "a", symbol: "XLM", to: me, amount: String(5n * TOKEN), calls: called, at: Date.now() });
  tell("storage");
  await press("← Add to this app");
  page.type("money-amount", "50");
  keep(purse, { ...purse.outs[0]!, isBack: true });
  tell("storage");
  assert.match(page.status(), /^The 5 XLM from before never went out\.$/);
  assert.equal(page.field("money-amount").value, "50");
});

test("a deposit on its way is among what stays behind at a log-out, and so is a withdrawal without an answer", async () => {
  const page = await open(), { purse } = page.money;
  // The faucet gives everybody dollars, which this app doesn't show and can't pay out.
  page.held.TESTUSD = 1000n * TOKEN;
  assert.equal(await page.stays(), "100 XLM");
  localStorage.setItem(purse["deposit"](purse.coins[0]!).place, `${50n * TOKEN} signed`);
  assert.equal(await page.stays(), "100 XLM and 50 XLM on its way");
  const out = { id: "1", symbol: "XLM", to: friend, amount: String(20n * TOKEN), at: Date.now(), calls: called };
  localStorage.setItem(`${purse["place"]}-1`, JSON.stringify(out));
  assert.equal(await page.stays(), "100 XLM and 50 XLM on its way and a withdrawal of 20 XLM that has no answer yet");
  localStorage.setItem(`${purse["place"]}-1`, JSON.stringify({ ...out, total: out.amount }));
  assert.equal(await page.stays(), "100 XLM and 50 XLM on its way", "Stellar pays that whoever is logged in");
  localStorage.setItem(`${purse["place"]}-1`, JSON.stringify({ ...out, total: out.amount, isOver: true }));
  assert.equal(await page.stays(), "100 XLM and 50 XLM on its way and a withdrawal of 20 XLM that isn't paid yet");
});

test("what the hub still counts from an earlier session has a line with that session's file, and is named at a log-out", async (t) => {
  t.mock.method(console, "warn", () => {});
  const first = await open(), { status } = (first.money.purse as unknown as { flyby: sdk.Flyby }).flyby, now = status.operator;
  dialog()!.close();
  // That page noted its tokens. Nothing of it is on its way.
  status.operator = 1000 + now;
  leave();
  // A contract of that session held it for their account, and their keys have nothing.
  const held = Buffer.from(sdk.standIn(me) as Uint8Array).toString("hex");
  Object.assign(stellar, { canLeave: true, dues: { [held]: 50n * TOKEN } });
  stellar.isDown = true;
  const rows = () => dialogs().at(-1)!.all.filter(({ tag }) => tag === "li").map(({ textContent }) => textContent);
  const deaf = first.tab();
  assert.match((await first.stays())!, /^whatever you have here, which the session hasn't told us yet, and anything that you still have in an earlier session, which Stellar hasn't told us yet,$/);
  await deaf.open();
  await turns();
  assert.deepEqual(rows(), ["Stellar hasn't said yet what an earlier session still has for you. This page goes on asking. "]);
  leave();
  stellar.isDown = false;
  const { purse: seen, open: opens } = first.tab();
  await opens();
  await until(() => /^The hub still/.test(rows()[0]!));
  assert.equal(rows().length, 1);
  assert.match(rows()[0]!, /^The hub still counts 50 XLM and \$50\.00 for you from an earlier session, as of its last results\. You can take it out with that session's file\./);
  assert.equal(dialogs().at(-1)!.all.filter(({ textContent }) => textContent === "Save that session's file").length, 1);
  assert.equal(await first.stays(), "100 XLM and 50 XLM and $50.00 left in an earlier session");
  // They took it out with the file in another tab, and come back to this one.
  stellar.dues = {};
  // Within two minutes the hub isn't asked for that again.
  tell("visibilitychange");
  await turns();
  assert.deepEqual([rows().length, seen.before[0]!["isAsking"]], [1, false]);
  seen.before[0]!["counted"]!.at -= 121_000;
  tell("visibilitychange");
  await until(() => !rows().length);
  assert.equal(await first.stays(), "100 XLM");
  // Keys that were put aside have a file of their own.
  const files: Promise<string>[] = [], aside = new Uint8Array(32).fill(5), save = () => dialogs().at(-1)!.all.filter(({ textContent }) => textContent === "Save that session's file");
  t.mock.method(URL, "createObjectURL", (blob: Blob) => { files.push(blob.text()); return "blob:"; });
  localStorage.setItem("app-older-guest-0", JSON.stringify({ engine: [...aside] }));
  stellar.dues = { [Buffer.from(sdk.engineAddress(sdk.playerOf(Keypair.fromRawEd25519Seed(aside).rawPublicKey())) as Uint8Array).toString("hex")]: 3n * TOKEN };
  // The pages of other tests heard that too, and noted theirs.
  for (const key of Object.keys(localStorage)) if (key.startsWith("app-tokens-") && !key.endsWith(`-${now}`)) localStorage.removeItem(key);
  leave();
  const later = first.tab();
  localStorage.removeItem(later.purse.before[0]!["empty"]);
  await later.open();
  await until(() => save().length === 1);
  assert.match(rows()[0]!, /^The hub still counts 3 XLM and \$3\.00 for you from an earlier session, as of its last results\. You had that under keys from before, so it has a file of its own\./);
  assert.equal(await first.stays(), "100 XLM and 3 XLM and $3.00 left in an earlier session");
  save()[0]!.press();
  assert.equal(JSON.parse(await files[0]!).key, Buffer.from(aside).toString("hex"));
  assert.equal(later.purse.before[0]!.hasFile, false, "that isn't the file for what is open there");
  localStorage.removeItem("app-older-guest-0");
  // Of a session without the note only XLM is known, so the log-out can't say that this is all.
  stellar.dues = {};
  localStorage.removeItem(later.purse.before[0]!["lists"]);
  localStorage.setItem(later.purse.before[0]!["file"].replace("-file-", "-given-"), "yes");
  leave();
  const { purse } = first.tab();
  await first.stays();
  await until(() => !!purse.before[0]?.due);
  assert.equal(await first.stays(), "100 XLM and whatever an earlier session still has for you in tokens that this browser doesn't know");
});

test("what a hub counts since it had nothing stays in the list and at a log-out, however often that is drawn", async () => {
  const first = await open(), { status } = (first.money.purse as unknown as { flyby: sdk.Flyby }).flyby, now = status.operator;
  dialog()!.close();
  leave();
  status.operator = 1000 + now;
  localStorage.setItem(`app-tokens-hub-${now}`, `${XLM} ${status.tokens[1]!.stellar}`);
  for (const key of Object.keys(localStorage)) if (key.startsWith("app-tokens-") && !key.endsWith(`-${now}`)) localStorage.removeItem(key);
  Object.assign(stellar, { canLeave: true });
  const page = first.tab(), [old] = page.purse.before, rows = () => dialogs().at(-1)!.all.filter(({ tag }) => tag === "li").map(({ textContent }) => textContent);
  await page.open();
  await until(() => !!localStorage.getItem(old!["empty"]));
  assert.deepEqual([rows(), await first.stays()], [[], "100 XLM"]);
  dialogs().at(-1)!.close();
  // That was an hour ago, and the results came since.
  const hour = Date.now() - 3_000_000;
  localStorage.setItem(old!["empty"], `${hour} 3600000`);
  old!["counted"]!.at = hour;
  stellar.due = 5n * TOKEN / 2n;
  await page.open();
  await until(() => rows().length === 1);
  for (let draws = 2; draws--; ) tell("storage");
  await first.stays();
  await turns();
  assert.match(rows()[0]!, /^The hub still counts 5 XLM and \$5\.00 for you from an earlier session/);
  assert.equal(dialogs().at(-1)!.all.filter(({ textContent }) => textContent === "Save that session's file").length, 1);
  assert.equal(await first.stays(), "100 XLM and 5 XLM and $5.00 left in an earlier session");
  assert.equal(localStorage.getItem(old!["empty"]), null);
  // Nor does a note that another tab wrote before that say more.
  localStorage.setItem(old!["empty"], `${hour} 3600000`);
  tell("storage");
  assert.equal(rows().length, 1);
});

test("a log-out names all that they have here, also less than one, the other coin, and what keys from before still have", async () => {
  const page = await open({ coins: ["TESTUSD"] }), ask = page.stays;
  Object.assign(page.held, { XLM: 9_000_000n, TESTUSD: 1n });
  assert.equal(await ask(), "0.9 XLM and $0.0000001");
  Object.assign(page.held, { XLM: 0n, TESTUSD: 0n });
  assert.equal(await ask(), undefined);
  Object.assign(page.player, { behind: new Map([["a", { token: page.money.purse["flyby"].status.tokens[0]!.engine, amount: 20n * TOKEN }]]) });
  tell("storage");
  assert.equal(await ask(), "20 XLM under keys that you had before");
  page.player.isDeaf = true;
  assert.equal(await ask(), "20 XLM under keys that you had before and whatever you have here, which the session hasn't told us yet,");
  page.player.isDeaf = false;
  assert.match(shown().find(({ tag }) => tag === "li")!.textContent, /^20 XLM is still under keys that you had before\. This page brings it here, and tries again each time it loads\.$/);
});

test("a log-out asks anew, in a panel that was never opened, and names no old sum", async (t) => {
  t.mock.method(console, "warn", () => {});
  const first = await open(), { status } = (first.money.purse as unknown as { flyby: sdk.Flyby }).flyby, now = status.operator;
  dialog()!.close();
  leave();
  status.operator = 1000 + now;
  localStorage.setItem(`app-tokens-hub-${now}`, `${XLM} ${status.tokens[1]!.stellar}`);
  for (const key of Object.keys(localStorage)) if (key.startsWith("app-tokens-") && !key.endsWith(`-${now}`)) localStorage.removeItem(key);
  Object.assign(stellar, { canLeave: true });
  Object.assign(first.held, { XLM: 0n, TESTUSD: 0n });
  const { purse } = first.tab(), [old] = purse.before, all = async () => { await first.stays(); await until(() => !!old!.due); return first.stays(); };
  assert.equal(await all(), undefined);
  // They won something, and the last results of the session before came. That was found empty an hour ago.
  first.held.XLM = 36n * TOKEN;
  localStorage.setItem(old!["empty"], `${Date.now() - 3_000_000} 3600000`);
  old!["counted"]!.at = Date.now() - 3_000_000;
  stellar.due = 5n * TOKEN / 2n;
  assert.equal(await all(), "36 XLM and 5 XLM and $5.00 left in an earlier session");
  // Without an answer it names neither what was there nor nothing, whatever a page noted an hour ago.
  first.player.isDeaf = stellar.isDown = true;
  localStorage.setItem(old!["empty"], `${Date.now() - 1_800_000} 3600000`);
  assert.equal(await first.stays(), "whatever you have here, which the session hasn't told us yet, and anything that you still have in an earlier session, which Stellar hasn't told us yet,");
});

test("a log-out names what lands while it waits, and with a Stellar that doesn't answer still what is here", async (t) => {
  t.mock.method(console, "warn", () => {});
  const page = await open(), { purse } = page.money;
  page.held.XLM = 0n;
  let told = () => {};
  t.mock.method(purse, "lookBefore", (why?: string) => (why === "out" ? new Promise<void>((done) => (told = done)) : Promise.resolve()));
  await page.stays();
  // A bet pays.
  page.held.XLM = 10n * TOKEN;
  told();
  await turns();
  assert.equal(page.now(), "10 XLM");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(await page.stays(), "whatever you have here, which the session hasn't told us yet,");
  t.mock.timers.tick(2000);
  await turns();
  assert.equal(page.now(), "10 XLM");
});

test("a log-out counts a win once it is collected, and until then says that it doesn't know", async () => {
  let come = () => {};
  const page = await open({ collect: () => new Promise<void>((done) => (come = () => { page.held.XLM = 136n * TOKEN; done(); })) });
  assert.equal(await page.stays(), "whatever you have here, which the session hasn't told us yet,");
  come();
  await turns();
  assert.equal(page.now(), "136 XLM");
});

test("so is what an earlier session still owes, until it's paid or taken off the list", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const first = await open(), { flyby } = first.money.purse as unknown as { flyby: sdk.Flyby }, { status } = flyby, now = status.operator;
  dialog()!.close();
  status.operator = 1000 + now;
  const { purse: then } = first.tab(), sent = lost({ id: "sent", to: me, total: "1" }), place = then["deposit"](then.coins[0]!).place;
  localStorage.setItem(place, `${50n * TOKEN} signed`);
  keep(then, sent);
  keep(then, lost({ id: "paid", to: me, total: "1", isPaid: true }));
  status.operator = now;
  leave();
  const { purse } = first.tab(), knows = () => until(() => !!purse.before[0]!.due);
  await first.stays();
  await knows();
  assert.equal(await first.stays(), "100 XLM and 50 XLM that you approved in an earlier session and a withdrawal of 5 XLM that isn't paid yet");
  localStorage.removeItem(place);
  keep(then, { ...sent, isPaid: true });
  await first.stays();
  await knows();
  assert.equal(await first.stays(), "100 XLM");
});

test("what another tab leaves behind is gone on with, from the moment it is noted and each time the panel opens", async (t) => {
  const page = await open(), resume = t.mock.method(Purse.prototype, "resume", async () => {});
  tell("storage");
  assert.equal(resume.mock.callCount(), 1);
  dialog()!.close();
  await page.money.open();
  assert.equal(resume.mock.callCount(), 2);
});

test("the end of an earlier deposit is said before what a press meanwhile came to, on the page too once the panel is closed", async (t) => {
  let came = (_text: string, _symbol: string): unknown => undefined, ready = () => {};
  t.mock.method(Purse.prototype, "resume", async (...[, tells]: Parameters<InstanceType<typeof Purse>["resume"]>) => { if (tells) came = tells; });
  const page = await open(), late = "The deposit you approved wasn't sent in time, so nothing was taken. You can add it again.";
  for (const isClosed of [false, true]) {
    stellar.ready = () => new Promise((done) => (ready = done));
    page.type("money-amount", "5");
    await go(page);
    came(late, "XLM");
    if (isClosed) dialog()!.close();
    ready();
    await until(() => [page.status(), ...page.said].some((text) => text.includes(late)));
    assert.equal(isClosed ? page.said.join() : page.status(), `${late} ${isClosed ? "Nothing was sent, as you closed this before it was ready." : "5 XLM is on its way to your account."}`);
  }
});

test("a deposit that arrives by itself takes the amount out of the field, or the next press would bring it twice", async (t) => {
  let came = (_text: string, _symbol: string): unknown => undefined;
  t.mock.method(Purse.prototype, "resume", async (...[, tells]: Parameters<InstanceType<typeof Purse>["resume"]>) => { if (tells) came = tells; });
  t.mock.method(Purse.prototype, "bring", async () => { throw new NoWord("No answer yet for your 20 XLM."); });
  const page = await open();
  page.type("money-amount", "5");
  came("20 XLM from Stellar is here.", "XLM");
  assert.equal(page.field("money-amount").value, "5", "what they want to withdraw is no part of that");
  await press("← Add to this app");
  page.type("money-amount", "20");
  await go(page);
  assert.equal(page.field("money-amount").value, "20");
  came("20 XLM from Stellar is here.", "XLM");
  assert.equal(page.field("money-amount").value, "");
});

test("one that arrives is said before why a later one was refused", async () => {
  const page = await open();
  page.type("money-amount", "5");
  await go(page);
  page.type("money-amount", "500");
  await go(page);
  const why = page.status();
  assert.match(why, /To withdraw, you have/);
  stellar.paid = 5n * TOKEN;
  await until(() => page.status() !== why);
  assert.equal(page.status(), `The 5 XLM from before has arrived at your account. ${why}`);
});

test("the keyboard keeps its place while money moves", async (t) => {
  const page = await open(), at = () => document.activeElement as unknown as Element | null;
  let ready = () => {};
  stellar.ready = () => new Promise((done) => (ready = done));
  page.type("money-amount", "5");
  const button = page.go();
  Object.assign(document, { activeElement: button });
  t.after(() => Object.assign(document, { activeElement: null }));
  await go(page);
  assert.deepEqual([button.disabled, button.ariaDisabled], [false, "true"]);
  ready();
  await turns();
  assert.deepEqual([at() === button, button.ariaDisabled], [true, "false"]);
});

test("of two on their way the arrival of each is said, also while something else is at work", async (t) => {
  let paid = (_: Out) => {};
  t.mock.method(Purse.prototype, "follow" as never, function (this: InstanceType<typeof Purse>) { paid = (out) => this["keep"]({ ...out, isPaid: true }); });
  const page = await open(), { purse } = page.money;
  for (const sum of ["5", "20", "10"]) {
    page.type("money-amount", sum);
    await go(page);
  }
  const [five, twenty, ten] = [5n, 20n, 10n].map((sum) => purse.outs.find(({ amount }) => amount === String(sum * TOKEN)));
  assert.equal(page.status(), "10 XLM is on its way to your account.");
  paid(five!);
  const both = "The 5 XLM from before has arrived at your account. 10 XLM is on its way to your account.";
  assert.equal(page.status(), both);
  paid(twenty!);
  assert.equal(page.status(), `The 20 XLM from before has arrived at your account. ${both}`);
  let ready = () => {};
  stellar.ready = () => new Promise((done) => (ready = done));
  page.type("money-amount", "1");
  await go(page);
  paid(ten!);
  ready();
  await turns();
  assert.equal(page.status(), "The 10 XLM from before has arrived at your account. 1 XLM is on its way to your account.");
  paid(purse.outs.find(({ amount }) => amount === String(TOKEN))!);
  assert.equal(page.status(), "1 XLM has arrived at your account.");
});

test("the coin that was picked stays, whatever comes or goes meanwhile, and the press moves what its button says", async () => {
  for (const meanwhile of ["test money comes", "another tab takes it"]) {
    const page = await open({ coins: ["TESTUSD"] });
    page.held.TESTUSD = 500n * TOKEN;
    await press("Test XLM");
    page.type("money-amount", "50");
    assert.equal(page.go().textContent, "Withdraw 50 XLM");
    if (meanwhile === "test money comes") page.swap({ address: me, how: "wallet" });
    else {
      page.held.XLM = 0n;
      tell("storage");
    }
    await until(() => meanwhile === "test money comes" || says(/^0$/));
    assert.equal(page.go().textContent, meanwhile === "test money comes" ? "Withdraw 50 XLM" : "Withdraw", meanwhile);
    await go(page);
    if (meanwhile === "test money comes") {
      await turns();
      assert.deepEqual(page.went, [{ to: me, amount: 50n * TOKEN, symbol: "XLM" }]);
      dialog()!.close();
      leave();
      continue;
    }
    assert.deepEqual([page.went, page.field("money-amount").value], [[], "50"], page.status());
    page.held.XLM = 100n * TOKEN;
    tell("storage");
    await until(() => page.go().textContent === "Withdraw 50 XLM");
    page.held.XLM = 0n;
    await until(() => page.go().textContent === "Withdraw");
    // Once it closes, what is typed goes with the coin.
    dialog()!.close();
    await page.money.open();
    await turns();
    assert.deepEqual([page.field("money-amount").value, page.go().textContent, says(/^Test XLM$/)], ["", "Withdraw", false]);
  }
});

test("a sound that fails to play has nobody told that nothing was sent", async () => {
  const page = await open({ sent: () => { throw new TypeError("no sound"); } });
  page.type("money-amount", "5");
  await go(page);
  assert.equal(page.status(), "5 XLM is on its way to your account.");
});

/** One without an answer, from before. */
const lost = (more: Partial<Out> = {}): Out => ({ id: "a", symbol: "XLM", to: friend, amount: String(5n * TOKEN), calls: called, at: Date.now() - 1000, isUntold: true, ...more });
const presses = async (page: Awaited<ReturnType<typeof open>>, to = me) => {
  page.type("money-amount", "5");
  if (to !== me) {
    if (shown().some(({ textContent }) => textContent === "Send to another address")) await press("Send to another address");
    page.type("money-address", to);
    await go(page);
  }
  await go(page);
};

test("an arrival counts as seen only once it stands in the open panel of a tab they look at, and then stops no press", async () => {
  for (const isHidden of [false, true]) {
    const page = await open(), { purse } = page.money, arrival = `The 5 XLM from before has arrived at ${friend.slice(0, 4)}…${friend.slice(-4)}.`;
    keep(purse, lost());
    tell("storage");
    if (isHidden) document.hidden = true;
    else dialog()!.close();
    // The page's own notice may be passed over, or not even shown.
    purse["note"](purse.outs[0]!, { total: "1", isPaid: true });
    assert.deepEqual([page.status(), purse.outs[0]!.isUntold, page.said], ["", true, isHidden ? [] : [arrival]]);
    if (isHidden) {
      document.hidden = false;
      tell("visibilitychange");
    } else await page.money.open();
    assert.deepEqual([page.status(), purse.outs[0]!.isUntold], [arrival, false]);
    await presses(page);
    assert.deepEqual([page.went.length, page.status()], [1, "5 XLM is on its way to your account."]);
    for (const event of ["visibilitychange", "storage"]) tell(event);
    assert.equal(page.status(), "5 XLM is on its way to your account.");
    dialog()!.close();
    leave();
  }
});

test("a press before they saw that the last one went out sends nothing, and the next one goes at once", async (t) => {
  const page = await open(), { purse } = page.money;
  // Found by another tab, whose word comes later.
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  keep(purse, lost({ total: "1" }));
  await presses(page);
  assert.deepEqual([page.went.length, page.status()], [0, "The 5 XLM from before did go out, so nothing more was sent. Press again to send this too."]);
  const refusal = page.status();
  purse["note"](purse.outs[0]!, { isPaid: true });
  assert.equal(page.status(), refusal, "its arrival is in the list");
  await go(page);
  assert.deepEqual([page.went.length, page.status()], [1, "5 XLM is on its way to your account."]);
});

test("a tab that said it can't tell takes that back itself, whichever tab they saw the end in, and until then stops a press", async () => {
  for (const first of ["the other", "the other, once it is paid, and something else was said here since", "this one", "the other, while this one sleeps", "the other, and they press here before it is said"]) {
    const page = await open(), { payOut } = page.player, here = page.money.purse as unknown as { look?: unknown; settle(out: Out): Promise<unknown> };
    page.player.payOut = async (...how) => {
      await payOut(...how);
      throw new sdk.NoAnswer("no answer");
    };
    here.look = async () => undefined;
    // What it does by itself as it starts is over.
    await new Promise((done) => setTimeout(done, 5));
    await presses(page);
    page.player.payOut = payOut;
    assert.match(page.status(), /^No answer yet for your 5 XLM/, first);
    const there = page.tab(), isPaid = /paid/.test(first), end = `The 5 XLM from before ${isPaid ? "has arrived at" : "is on its way to"} your account.`;
    let since = "";
    if (isPaid) {
      stellar.paid = 5n * TOKEN;
      page.type("money-amount", "500");
      await go(page);
      since = ` ${page.status()}`;
    }
    const line = () => dialogs()[1]!.all.find(({ className }) => className === "money-status")!.textContent;
    if (first === "this one") {
      delete here.look;
      await here.settle(page.money.purse.outs[0]!);
      assert.equal(page.status(), end);
      await there.open();
      assert.equal(line(), end, "each tab says it once");
    } else {
      await there.open();
      await until(() => line() === end);
      assert.equal(page.money.purse.outs[0]!.isUntold, false);
      assert.match(page.status(), isPaid ? /^To withdraw, you have/ : /^No answer yet/, "not yet said here");
      if (first === "the other" || isPaid) tell("storage");
      if (first === "the other, while this one sleeps") tell("visibilitychange");
    }
    if (/press/.test(first)) {
      await presses(page);
      assert.match(page.status(), /^The 5 XLM from before did go out, so nothing more was sent\./);
    } else assert.equal(page.status(), end + since, first);
    delete here.look;
    assert.equal(page.went.length, 1, first);
    await presses(page);
    assert.deepEqual([page.went.length, page.status()], [2, "5 XLM is on its way to your account."], first);
    there.close();
    dialog()!.close();
    leave();
  }
});

test("whatever was filled in or confirmed before they heard that an earlier one left is asked for anew", async () => {
  for (const [to, how] of [[friend, "found here"], [friend, "sent in another tab"], [me, "found here"], [me, "sent in another tab"]] as const) {
    const page = await open(), { purse } = page.money, one = lost({ to });
    Object.assign(purse, { look: async () => undefined, follow: () => {} });
    if (how === "found here") {
      keep(purse, one);
      tell("storage");
    }
    page.type("money-amount", "5");
    if (to === friend) {
      await press("Send to another address");
      page.type("money-address", friend);
      page.type("money-amount", "5");
      await go(page);
      assert.equal(page.go().textContent, "Send 5 XLM to this address");
    }
    if (how === "found here") purse["note"](one, { total: "1" });
    else {
      // This tab heard nothing while it was under way.
      keep(purse, { ...one, total: "1", isUntold: false });
      tell("storage");
    }
    const whom = to === me ? "your account" : `${to.slice(0, 4)}…${to.slice(-4)}`;
    assert.deepEqual([page.status(), page.field("money-amount").value, page.go().textContent], [`The 5 XLM from before is on its way to ${whom}.`, "", to === me ? "Withdraw" : "Check the address"], how);
    await go(page);
    assert.deepEqual(page.went, [], "a press right then moves nothing");
    // Heard, and asked for again: that goes.
    await presses(page, to);
    assert.equal(page.went.length, 1, how);
    dialog()!.close();
    leave();
  }
});

test("a press that was refused for an earlier one gives way to that one's end, also if they saw it in another tab", async (t) => {
  const page = await open(), { purse } = page.money;
  t.mock.method(Purse.prototype, "look" as never, async () => undefined);
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  keep(purse, lost());
  await presses(page, friend);
  assert.match(page.status(), /^We don't know yet what became of the 5 XLM from before, so nothing more was sent\./);
  keep(purse, lost({ total: "1", isUntold: false }));
  tell("storage");
  assert.deepEqual([page.went, page.status()], [[], `The 5 XLM from before is on its way to ${friend.slice(0, 4)}…${friend.slice(-4)}.`]);
});

test("two that ended while nobody looked are both said as the panel opens, also when they are alike", async () => {
  const page = await open(), { purse } = page.money;
  dialog()!.close();
  for (const id of ["a", "b"]) keep(purse, lost({ id, to: me, total: "1", isPaid: true }));
  keep(purse, lost({ id: "c", at: Date.now(), isBack: true }));
  await page.money.open();
  const arrival = "The 5 XLM from before has arrived at your account.";
  assert.equal(page.status(), `${arrival} ${arrival} The 5 XLM from before never went out.`);
  assert.deepEqual(purse.untold, []);
});

test("what a press sent has the last word, whatever becomes of an earlier one of the same sum meanwhile", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  for (const to of [me, friend]) {
    const page = await open(), { purse } = page.money, whom = to === me ? "your account" : `${to.slice(0, 4)}…${to.slice(-4)}`;
    const settle = t.mock.method(Purse.prototype, "settle" as never, async function (this: InstanceType<typeof Purse>, out: Out) {
      this["note"](out, { isBack: true });
      return false;
    });
    keep(purse, lost({ to }));
    await presses(page, to);
    assert.deepEqual([page.went.length, page.status()], [1, `The 5 XLM from before never went out. 5 XLM is on its way to ${whom}.`]);
    const [first] = purse.outs;
    settle.mock.restore();
    await presses(page, to);
    purse["note"](first!, { isPaid: true });
    assert.deepEqual([page.went.length, page.status()], [2, `The 5 XLM from before has arrived at ${whom}. 5 XLM is on its way to ${whom}.`]);
    // Its own arrival takes the place of that. Both may have been sent in the same millisecond, so it is found by its name.
    purse["note"](purse.outs.find(({ id }) => ![first!.id, "a"].includes(id))!, { isPaid: true });
    assert.equal(page.status(), `5 XLM has arrived at ${whom}.`);
    dialog()!.close();
    leave();
  }
});

test("what fails offline before anything is signed says that nothing was sent", async (t) => {
  const page = await open();
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  t.after(() => Reflect.deleteProperty(navigator, "onLine"));
  stellar.ready = async () => { throw new TypeError("fetch failed"); };
  await presses(page);
  assert.deepEqual([page.went, page.status()], [[], "You're offline, so nothing was sent. Connect and try again."]);
  // A deposit was signed by then.
  t.mock.method(Purse.prototype, "bring", async () => { throw new Error("Stellar cannot say whether the transaction ab landed"); });
  await press("← Add to this app");
  page.type("money-amount", "20");
  await go(page);
  assert.equal(page.status(), "You're offline. It may still have gone through, so connect and look before you try again.");
});

test("all that ended while the panel was closed stands there as it opens, once", async (t) => {
  let came = (_text: string, _symbol: string): unknown => undefined;
  t.mock.method(Purse.prototype, "resume", async (...[, tells]: Parameters<InstanceType<typeof Purse>["resume"]>) => { if (tells) came = tells; });
  const page = await open(), { purse } = page.money, [first, second] = ["20 XLM from Stellar is here.", "50 XLM from Stellar is here."];
  dialog()!.close();
  came(first, "XLM");
  keep(purse, lost({ to: me, total: "1", isPaid: true }));
  came(second, "XLM");
  assert.deepEqual(page.said, [first, `${first} ${second}`]);
  for (const status of [`The 5 XLM from before has arrived at your account. ${second} ${first}`, ""]) {
    await page.money.open();
    assert.equal(page.status(), status);
    dialog()!.close();
  }
  document.hidden = true;
  assert.equal(came(first, "XLM"), false, "it is kept for a tab that they look at");
  document.hidden = false;
  assert.deepEqual(page.said, [first, `${first} ${second}`]);
});

test("what was said of a withdrawal goes once its record is gone", async (t) => {
  t.mock.method(Purse.prototype, "look" as never, async () => undefined);
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money;
  keep(purse, lost());
  await presses(page, friend);
  assert.match(page.status(), /^We don't know yet what became of the 5 XLM from before/);
  localStorage.removeItem(`${purse["place"]}-a`);
  tell("storage");
  assert.equal(page.status(), "");
});

test("a deposit that came by a press in another tab takes the amount out of the field here", async (t) => {
  t.mock.method(Purse.prototype, "resume", async () => {});
  const page = await open(), { purse } = page.money, { place } = purse["deposit"](purse.coins[0]!);
  await press("← Add to this app");
  page.type("money-amount", "20");
  localStorage.setItem(place, `${20n * TOKEN} signed`);
  tell("storage");
  assert.equal(page.field("money-amount").value, "20");
  localStorage.removeItem(place);
  tell("storage");
  assert.deepEqual([page.field("money-amount").value, page.go().textContent], ["", "Add"]);
});

test("the first withdrawal to their own account shows its whole address, which takes one more press, and never again", async (t) => {
  const inFours = (address: string) => address.match(/.{1,4}/g)!.join(" ");
  for (const how of ["pressed", "typed", "paid in"] as const) {
    const account = Keypair.random().publicKey(), page = await open({ who: { address: account, how: "wallet", signer: async () => ({}) }, isNew: true }), whole = () => shown().some(({ tag, className, textContent }) => tag === "p" && className === "money-full" && textContent === inFours(account));
    assert.ok(shown().some(({ textContent }) => textContent === `To your account ${inFours(account)}`), how);
    if (how === "paid in") {
      t.mock.method(Purse.prototype, "bring", async (...[, , , steps]: Parameters<InstanceType<typeof Purse>["bring"]>) => (steps!.signed!(), 20n * TOKEN));
      await press("← Add to this app");
      page.type("money-amount", "20");
      await go(page);
      await press("Withdraw to Stellar →");
    } else {
      if (how === "typed") {
        await press("Send to another address");
        page.type("money-address", account);
      }
      page.type("money-amount", "5");
      await go(page);
      assert.deepEqual([page.went, whole(), page.go().textContent], [[], true, "Send 5 XLM to my account"], how);
      await press("Go back");
      assert.deepEqual([page.went, whole()], [[], false]);
      page.type("money-amount", "6");
      await go(page);
      await go(page);
      assert.deepEqual(page.went, [{ to: account, amount: 6n * TOKEN, symbol: "XLM" }], how);
      assert.equal(page.status(), "6 XLM is on its way to your account.");
    }
    page.went.length = 0;
    page.type("money-amount", "7");
    if (how === "typed") page.type("money-address", account);
    await go(page);
    assert.deepEqual([page.went.length, whole()], [1, false], how);
    dialog()!.close();
    leave();
  }
});

test("a new account at the same place in the shared cookie is not one that this app knows, and its address stops at the last look", async () => {
  const page = await open();
  dialog()!.close();
  page.swap({ address: other, how: "wallet" });
  await page.money.open();
  await until(() => page.go().ariaDisabled !== "true");
  page.type("money-amount", "5");
  await go(page);
  assert.deepEqual([page.went, page.go().textContent], [[], "Send 5 XLM to my account"]);
});

test("the list has what an earlier session left, to be removed by hand, and an arrival from there empties the form too", async (t) => {
  const first = await open(), { flyby } = first.money.purse as unknown as { flyby: sdk.Flyby }, { status } = flyby, now = status.operator;
  dialog()!.close();
  status.operator = 1000 + now;
  const then = first.tab();
  const at = Date.now() - 1000;
  keep(then.purse, lost({ at }));
  keep(then.purse, lost({ id: "b", at: at - 1, to: me, amount: String(7n * TOKEN), total: "1", isUntold: false }));
  localStorage.setItem(then.purse["deposit"](then.purse.coins[0]!).place, `${20n * TOKEN} signed`);
  status.operator = now;
  leave();
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const { purse, open: shows } = first.tab(), panel = dialogs().at(-1)!, all = () => panel.all.map(({ textContent }) => textContent);
  await shows();
  await until(() => !!purse.before[0]!.due);
  const rows = () => panel.all.filter(({ tag }) => tag === "li").map(({ textContent }) => textContent), to = `${friend.slice(0, 4)}…${friend.slice(-4)}`;
  assert.equal(rows().length, 3);
  assert.match(rows()[0]!, new RegExp(`5 XLM to ${to}: we can't tell whether it went out\\. Look at the account, and remove this once you know\\.`));
  assert.match(rows()[1]!, /7 XLM left for your account\. We haven't seen it arrive yet\./);
  assert.match(rows()[2]!, /^You approved 20 XLM from Stellar in an earlier session, and we can't tell whether it was taken\. Look at your account, and remove this once you know\./);
  // Its own part, and nothing of what stops this session's.
  purse.before[0]!.arrived.set("b", 2n * TOKEN);
  replaced(flyby, { operator: now, cashOuts: { waiting: 1, seconds: 1, failed: 0, closed: { [XLM]: { why: "paused", seconds: 60 } } } as never });
  panel.close();
  await shows();
  await until(() => all().some((text) => text.includes("Payouts are paused")));
  await until(() => rows().some((text) => / 7 XLM left for your account\. We haven't seen it arrive yet\. 2 XLM of it has arrived\. *$/.test(text)));
  const amount = panel.all.find(({ id }) => id === "money-amount")!;
  amount.value = "5";
  // A page of that session is still open, and finds it.
  const [old] = purse.before, noted = (id: string, more: Partial<Out>) => old!["note"](purse.all.find((out) => out.id === id)!, more);
  noted("a", { total: "1" });
  assert.deepEqual([all().includes(`The 5 XLM from before left for ${to}. We haven't seen it arrive yet.`), amount.value], [true, ""]);
  noted("b", { isPaid: true });
  assert.ok(all().includes(`The 7 XLM from before has arrived at your account. The 5 XLM from before left for ${to}. We haven't seen it arrive yet.`));
  await until(() => rows().length === 2);
  for (let left = 2; left--; ) {
    panel.all.find(({ textContent }) => textContent === "Remove")!.press();
    await until(() => !!purse.before[0]!.due);
    await turns();
    assert.equal(rows().length, left);
  }
});

test("what an earlier session owes stays in the list until its own file is saved, which names that session and all its tokens", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  t.mock.method(console, "warn", () => {});
  const files: { name: string; text: Promise<string> }[] = [];
  t.mock.method(URL, "createObjectURL", (blob: Blob) => { files.push({ name: "", text: blob.text() }); return "blob:"; });
  t.mock.method(Object.getPrototypeOf(document.createElement("a")), "click", function (this: { download: string }) { files.at(-1)!.name = this.download; });
  const first = await open(), { flyby } = first.money.purse as unknown as { flyby: sdk.Flyby }, { status } = flyby, now = status.operator, DOLLARS = status.tokens[1]!.stellar;
  await turns();
  dialog()!.close();
  // The present session began anew, with test dollars of its own.
  const [then] = [now, status.operator = 1000 + now];
  status.tokens = [status.tokens[0]!, { ...status.tokens[1]!, stellar: other }];
  const old = first.money.purse, at = Date.now() - 1000;
  keep(old, lost({ id: "over", to: me, amount: String(7n * TOKEN), total: "1", isOver: true, isSaid: true, isUntold: false, at: Date.now() - 30 * 86_400_000 }));
  // The newest stands first.
  keep(old, lost({ id: "open", to: me, amount: String(6n * TOKEN), total: "1", isUntold: false, at }));
  keep(old, lost({ id: "unknown", at: at - 1 }));
  localStorage.setItem(old["deposit"](old.coins[0]!).place, `${20n * TOKEN} signed`);
  leave();
  stellar.isDown = true;
  const page = first.tab(), panel = dialogs().at(-1)!, buttons = (text: string) => panel.all.filter(({ tag, textContent }) => tag === "button" && textContent === text);
  const rows = () => panel.all.filter(({ tag }) => tag === "li").map(({ textContent }) => textContent), SAVE = "Save that session's file";
  await page.open();
  await turns();
  assert.deepEqual([rows().length, buttons("Remove").length, buttons(SAVE).length], [5, 0, 0], "nobody has said yet whether that hub can be left");
  leave();
  Object.assign(stellar, { isDown: false, canLeave: true, due: 20n * TOKEN });
  const again = first.tab(), last = dialogs().at(-1)!;
  const inLast = (text: string) => last.all.filter(({ tag, textContent }) => tag === "button" && textContent === text);
  const lines = () => last.all.filter(({ tag }) => tag === "li").map(({ textContent }) => textContent);
  await again.open();
  await until(() => inLast(SAVE).length === 1);
  assert.equal(inLast("Remove").length, 0);
  assert.match(lines().find((text) => /: .*7 XLM|7 XLM to/.test(text))!, /won't be paid by itself any more\. If you took your money out with that session's file, which you can save from the list/);
  assert.deepEqual(lines().map((text) => ["The hub still counts 40 XLM", "7 XLM to", "6 XLM left for your account", "5 XLM to", "You approved 20 XLM"].findIndex((sum) => text.includes(sum))).sort(), [0, 1, 2, 3, 4]);
  assert.match(lines()[0]!, /^The hub still counts 40 XLM and \$40\.00 for you from an earlier session, as of its last results\. Of that, 6 XLM is a withdrawal that isn't paid yet\. You can/);
  assert.equal(await first.stays(), "100 XLM and 40 XLM and $40.00 left in an earlier session (of that, 6 XLM is a withdrawal that isn't paid yet; a withdrawal of 5 XLM has no answer yet; a withdrawal of 7 XLM isn't paid yet; nobody can tell whether the 20 XLM that you approved were taken)");
  // Only what has not arrived of it is in there, and nothing that doesn't fit.
  const [before] = again.purse.before;
  before!.arrived.set("open", 2n * TOKEN);
  assert.match(first.now()!, /\(of that, 4 XLM is a withdrawal that isn't paid yet;/);
  before!.arrived.clear();
  before!["counted"]!.sums = [{ symbol: "XLM", sum: 5n * TOKEN }];
  tell("storage");
  assert.match(lines()[0]!, /^The hub still counts 5 XLM for you from an earlier session, as of its last results\. You can/);
  assert.match(first.now()!, /^100 XLM and 5 XLM left in an earlier session \(a withdrawal of 6 XLM isn't paid yet; /);
  // Once they took it all out with the file, the one that ended with the session isn't owed any more.
  assert.match(first.now()!, /a withdrawal of 7 XLM isn't paid yet/);
  before!.arrived.set("open", 1n * TOKEN);
  before!["counted"]!.sums = [{ symbol: "XLM", sum: 4n * TOKEN }];
  assert.match(first.now()!, /\(a withdrawal of 5 XLM isn't paid yet; /);
  before!["counted"]!.sums = [];
  assert.match(first.now()!, / and a withdrawal of 5 XLM that isn't paid yet and /);
  before!.arrived.clear();
  assert.equal(first.now(), "100 XLM and 20 XLM that you approved in an earlier session and a withdrawal of 6 XLM that isn't paid yet and a withdrawal of 5 XLM that has no answer yet");
  before!["counted"]!.sums = [{ symbol: "XLM", sum: 40n * TOKEN }];
  inLast(SAVE)[0]!.press();
  await turns();
  const [{ name, text }] = files as [(typeof files)[0]], saved = JSON.parse(await text);
  assert.deepEqual([name, saved.hub, saved.operator, saved.tokens], [`flyby-app-way-out-${then}.json`, status.hub, then, [XLM, DOLLARS]]);
  assert.equal(lines().length, 5, "saving it takes nothing away");
  // It may be all that names the session, so without room to note that the line stays, and the panel says why.
  localStorage.removeItem(old["lists"]);
  const { setItem } = localStorage, full = t.mock.method(localStorage, "setItem", ((place: string, text: string) => {
    if (place === old["lists"]) throw new Error("QuotaExceededError");
    setItem.call(localStorage, place, text);
  }) as never);
  for (const { ariaLabel } of inLast("Remove") as unknown as { ariaLabel: string }[]) {
    last.all.find((one) => (one as unknown as { ariaLabel?: string }).ariaLabel === ariaLabel)!.press();
    await turns();
    assert.match(last.all.find(({ className }) => className === "money-status")!.textContent, /^This browser has no room to note which session that was, so the line stays\. Free some space/);
    assert.equal(lines().length, 5);
  }
  full.mock.restore();
  for (let left = 4; left--; ) {
    inLast("Remove")[0]!.press();
    await until(() => !!again.purse.before[0]!.due);
    await turns();
    assert.equal(lines().length, 1 + left);
  }
});

test("where the browser has no room for the record, the list says that the line is gone after a reload, and that the money arrives", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { setItem } = localStorage;
  const full = t.mock.method(localStorage, "setItem", ((place: string, text: string) => {
    if (place.startsWith("app-outs-")) throw new Error("QuotaExceededError");
    setItem.call(localStorage, place, text);
  }) as never);
  page.type("money-amount", "20");
  await go(page);
  const row = () => shown().find(({ tag }) => tag === "li")!.textContent, GONE = /no room to keep this line, so it's gone once you reload or close the page\. What was sent arrives all the same\./;
  assert.match(row(), GONE);
  full.mock.restore();
  page.money.purse["note"](page.money.purse.outs[0]!, {});
  assert.doesNotMatch(row(), GONE);
});

test("a tab that nobody looks at says an arrival once they are back, and what one account missed is not said to the next", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money, arrival = "5 XLM has arrived at your account.";
  page.type("money-amount", "5");
  await go(page);
  dialog()!.close();
  document.hidden = true;
  purse["note"](purse.outs[0]!, { isPaid: true });
  assert.deepEqual(page.said, []);
  document.hidden = false;
  for (let looks = 2; looks--; ) tell("visibilitychange");
  assert.deepEqual(page.said, [arrival]);
  await page.money.open();
  let ready = () => {};
  stellar.ready = () => new Promise((done) => (ready = done));
  page.type("money-amount", "1");
  await go(page);
  dialog()!.close();
  ready();
  await turns();
  assert.match(page.said.at(-1)!, /as you closed this before it was ready/);
  page.swap({ address: other, how: "wallet" });
  await page.money.open();
  assert.equal(page.status(), "");
});

test("what is typed stays if a deposit was refused, or if one ends while they withdraw, and a press takes down what was said before it", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money, [xlm] = purse.coins, pending = purse["deposit"](xlm!);
  await press("← Add to this app");
  page.type("money-amount", "20");
  t.mock.method(Purse.prototype, "bring", async () => {
    localStorage.setItem(pending.place, `${20n * TOKEN} signed`);
    purse["changed"]();
    localStorage.removeItem(pending.place);
    purse["changed"]();
    throw new Told("You didn't approve it, so nothing was sent.");
  });
  await go(page);
  assert.deepEqual([page.field("money-amount").value, page.status()], ["20", "You didn't approve it, so nothing was sent."]);
  await press("Withdraw to Stellar →");
  keep(purse, { id: "before", symbol: "XLM", to: me, amount: String(5n * TOKEN), at: Date.now(), calls: [], total: "1" });
  localStorage.setItem(pending.place, `${20n * TOKEN} signed`);
  purse["changed"]();
  page.type("money-amount", "500");
  localStorage.removeItem(pending.place);
  purse["changed"]();
  assert.equal(page.field("money-amount").value, "500");
  purse["note"](purse.outs[0]!, { isPaid: true });
  assert.equal(page.status(), "The 5 XLM from before has arrived at your account.");
  page.field("money-amount").value = "500";
  await go(page);
  assert.equal(page.status(), "To withdraw, you have 100 XLM.");
});

test("only what left for their account makes it known from an old list, and what they confirmed stays known without one", async () => {
  const page = await open({ isNew: true }), { purse } = page.money, asks = () => page.go().textContent === "Send 5 XLM to my account";
  const press5 = async () => { page.type("money-amount", "5"); await go(page); };
  const old = { id: "old", symbol: "XLM", to: me, amount: String(TOKEN), at: Date.now(), calls: called, isUntold: true };
  keep(purse, old);
  await press5();
  assert.equal(asks(), true, "nobody can tell whether that one left");
  await press("Go back");
  keep(purse, { ...old, isUntold: false, total: "1" });
  purse.saw(purse.untold);
  await press5();
  assert.deepEqual([asks(), page.went.length], [false, 1]);
  for (const { id } of purse.outs) purse.dismiss(id);
  await press5();
  assert.deepEqual([asks(), page.went.length], [true, 1]);
  await go(page);
  assert.equal(page.went.length, 2);
  for (const { id } of purse.outs) purse.dismiss(id);
  await press5();
  assert.deepEqual([asks(), page.went.length], [false, 3]);
});

test("the look at their own address says nothing of one looked at before, and none opens once the panel is closed", async () => {
  const page = await open({ isNew: true }), opens = () => shown().some(({ textContent }) => textContent.startsWith("There's no account at this address yet"));
  stellar.has = false;
  await press("Send to another address");
  page.type("money-address", friend);
  page.type("money-amount", "5");
  await go(page);
  assert.equal(opens(), true);
  await press("Go back");
  page.type("money-address", me);
  await go(page);
  assert.deepEqual([page.go().textContent, opens()], ["Send 5 XLM to my account", false]);
  await press("Go back");
  await press("Send to my own account");
  page.type("money-amount", "5");
  page.go().press();
  dialog()!.close();
  await turns();
  assert.match(page.said.at(-1)!, /as you closed this before it was ready/);
  await page.money.open();
  assert.notEqual(page.go().textContent, "Send 5 XLM to my account");
});

test("while the hub pays nobody of a coin, the panel says why, until when, and how much has arrived, and the way out stays open", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money, { flyby } = purse as unknown as { flyby: sdk.Flyby };
  const now = async (closed?: object) => { replaced(flyby, { operator: flyby.status.operator, cashOuts: { waiting: 1, seconds: 1, failed: 0, closed } as never }); dialog()!.close(); await page.money.open(); for (let i = 3; i--; ) await new Promise((done) => setTimeout(done, 5)); };
  const terms = () => shown().find(({ textContent }) => textContent.startsWith("No fee."))?.textContent, row = () => shown().find(({ tag }) => tag === "li")?.textContent;
  await now({ TESTUSD: { why: "paused", seconds: 60 } });
  assert.match(terms()!, /about 5 seconds/, "another coin's");
  await now({ [XLM]: { why: "paused", seconds: 5 * 3600 } });
  assert.equal(terms(), "No fee. Payouts are paused right now. They go on by themselves in about 5 hours.");
  page.type("money-amount", "20");
  await go(page);
  assert.deepEqual([page.went.length, page.status()], [1, "20 XLM is waiting to go out to your account. Payouts are paused right now. They go on by themselves in about 5 hours."]);
  purse.arrived.set(purse.outs[0]!.id, 8n * TOKEN);
  await now({ [XLM]: { why: "limit", seconds: 600 } });
  assert.match(row()!, /20 XLM is waiting to go out to your account\. 8 XLM of it has arrived\. Today's limit for payouts is reached\. They go on by themselves within the hour, and yours may come in parts\./);
  await now();
  assert.match(terms()!, /about 5 seconds/);
  assert.match(row()!, /8 XLM of it has arrived\. *$/);
});

test("the last press for another address says at once what it waits for", async () => {
  const page = await open();
  await press("Send to another address");
  page.type("money-address", friend);
  page.type("money-amount", "5");
  await go(page);
  page.go().press();
  assert.equal(page.status(), "Looking up that address");
  await turns();
  assert.equal(page.went.length, 1);
});

test("while the session holds all payouts, or can't reach Stellar, the panel says that the money waits, why, and that it goes out by itself", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { flyby } = page.money.purse as unknown as { flyby: sdk.Flyby };
  const now = async (cashOuts: object, link: object) => {
    replaced(flyby, { operator: flyby.status.operator, cashOuts: { waiting: 1, seconds: 1, failed: 0, ...cashOuts } as never, link: { waiting: 0, seconds: 0, refused: 0, heard: 1, ...link } });
    dialog()!.close();
    await page.money.open();
    for (let i = 3; i--; ) await new Promise((done) => setTimeout(done, 5));
  };
  const terms = () => shown().find(({ textContent }) => textContent.startsWith("No fee."))?.textContent, row = () => shown().find(({ tag }) => tag === "li")?.textContent;
  const HELD = "Payouts are on hold, as the hub's books have less than the session owes. Yours goes out by itself once that is put right.";
  const FAR = "Our server can't reach Stellar right now. Yours goes out by itself once it can.";
  await now({ held: true, seconds: 7200 }, { heard: 500 });
  assert.equal(terms(), `No fee. ${HELD}`);
  page.type("money-amount", "20");
  await go(page);
  assert.deepEqual([page.went.length, page.status()], [1, `20 XLM is waiting to go out to your account. ${HELD}`], "the way out stays open");
  await now({ seconds: 7200 }, { heard: 500 });
  assert.equal(terms(), `No fee. ${FAR}`);
  assert.ok(row()!.includes(`20 XLM is on its way to your account. ${FAR}`), row());
  await now({ seconds: 600 }, {});
  assert.match(terms()!, /longer than usual: the first in line has waited 10 minutes\. Yours goes out by itself\.$/);
  await now({ spaced: 1 }, {});
  assert.equal(terms(), "No fee. It usually takes about 5 seconds, but after many withdrawals in one day the next can wait up to a day.");
  await now({}, { reset: true });
  assert.match(row()!, /20 XLM can't go out to your account\. Stellar's test network was reset/);
  await now({}, {});
  assert.match(terms()!, /about 5 seconds/);
  assert.match(row()!, /20 XLM is on its way to your account\. *$/);
});

test("once the operator is closed for good the panel says what still comes and what the file is for, and of an earlier withdrawal that it won't come", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open(), { purse } = page.money, { flyby } = purse as unknown as { flyby: sdk.Flyby };
  const terms = () => shown().find(({ textContent }) => textContent.startsWith("No fee."))?.textContent, row = () => shown().find(({ tag }) => tag === "li")?.textContent;
  replaced(flyby, { operator: flyby.status.operator, cashOuts: { waiting: 1, seconds: 7200, failed: 1 } as never, link: { waiting: 0, seconds: 0, refused: 0, heard: 1, results: { closed: true } } });
  dialog()!.close();
  await page.money.open();
  await until(() => /closed for good/.test(terms()!));
  assert.match(terms()!, /What Stellar already counts for you is still paid\. What you won after its last results can't be\. With the file from "How it works"/);
  page.type("money-amount", "20");
  await go(page);
  assert.match(page.status(), /^20 XLM may not go out to your account\. The session was closed for good on Stellar/);
  purse["note"](purse.outs[0]!, { isOver: true });
  await turns();
  assert.match(page.status(), /^20 XLM: The session was closed for good on Stellar, so this won't be paid by itself any more\. If you took your money out with the file/);
  page.type("money-amount", "1");
  await turns();
  assert.match(row()!, /20 XLM to your account: The session was closed for good/);
});

test("once the session doesn't answer any more, the panel says so in place of what it said before", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  t.mock.method(console, "warn", () => {});
  const page = await open(), { purse } = page.money, { flyby } = purse as unknown as { flyby: sdk.Flyby };
  const terms = () => shown().find(({ textContent }) => textContent.startsWith("No fee."))?.textContent;
  const again = async () => { dialog()!.close(); await page.money.open(); };
  replaced(flyby, { operator: flyby.status.operator, cashOuts: { waiting: 1, seconds: 1, failed: 0, closed: { [XLM]: { why: "paused", seconds: 7200 } } } as never });
  await again();
  await until(() => /in about 2 hours/.test(terms()!));
  const { stillHere } = purse;
  let answers = (_: Awaited<ReturnType<typeof stillHere>>) => {};
  purse.stillHere = () => new Promise((done) => { answers = done; });
  await again();
  purse.stillHere = async () => { throw new Error("no answer"); };
  await again();
  await until(() => terms() === "No fee. The session isn't answering right now, so we can't say when it goes out.");
  // What was asked before that and comes late is not news.
  answers({});
  await turns();
  assert.match(terms()!, /isn't answering/);
  purse.stillHere = stillHere;
  await again();
  await until(() => /in about 2 hours/.test(terms()!));
});

test("the warning of a press without an answer stays whatever another withdrawal comes to, and goes with its own end", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const warning = "No answer yet for your 10 XLM. Look at your balance before you send it again.";
  for (const isDuring of [true, false]) {
    const page = await open(), { purse } = page.money;
    await presses(page);
    const arrives = () => purse["note"](purse.outs.find(({ id }) => id !== "ten")!, { isPaid: true });
    const { mock: withdraws } = t.mock.method(Purse.prototype, "withdraw", async () => {
      const ten = lost({ id: "ten", to: me, amount: String(10n * TOKEN) });
      purse["keep"](ten);
      if (isDuring) arrives();
      throw Object.assign(new NoWord(warning), { out: ten });
    });
    page.type("money-amount", "10");
    await go(page);
    if (!isDuring) arrives();
    assert.equal(page.status(), `The 5 XLM from before has arrived at your account. ${warning}`);
    purse["note"](purse.outs.find(({ id }) => id === "ten")!, { total: "1", isPaid: true });
    assert.match(page.status(), /The 10 XLM from before has arrived at your account\./);
    assert.ok(!page.status().includes(warning));
    withdraws.restore();
    dialog()!.close();
    leave();
  }
});

test("the warning of a deposit without an answer goes once that has ended, also in another tab, and with nothing else", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  let came = (_text: string, _symbol: string): unknown => undefined;
  t.mock.method(Purse.prototype, "resume", async (...[, tells]: Parameters<InstanceType<typeof Purse>["resume"]>) => { if (tells) came = tells; });
  for (const isElsewhere of [true, false]) {
    const page = await open(), { purse } = page.money, coin = purse.coins[0]!;
    await presses(page);
    let isComing = true;
    const { mock: coming } = t.mock.method(purse, "coming", () => (isComing ? 20n * TOKEN : 0n));
    const { mock: brings } = t.mock.method(Purse.prototype, "bring", async () => { throw new NoWord("No answer yet for your 20 XLM."); });
    await press("← Add to this app");
    page.type("money-amount", "20");
    await go(page);
    purse["note"](purse.outs[0]!, { isPaid: true });
    assert.equal(page.status(), "The 5 XLM from before has arrived at your account. No answer yet for your 20 XLM.");
    came("$5.00 from Stellar is here.", "TESTUSD");
    assert.match(page.status(), /No answer yet for your 20 XLM\.$/);
    isComing = false;
    if (isElsewhere) tell("storage");
    else came("20 XLM from Stellar is here.", coin.symbol);
    assert.ok(!/No answer yet/.test(page.status()));
    assert.match(page.status(), isElsewhere ? /isn't on its way any more\. Your balance shows what came\.$/ : /^20 XLM from Stellar is here\./);
    assert.equal(/any more/.test(page.status()), isElsewhere);
    coming.restore();
    brings.restore();
    dialog()!.close();
    leave();
  }
});

test("what waits for somebody else's account says so, and what has arrived in part is no reason to say it", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open({ coins: ["TESTUSD"] }), { purse } = page.money, to = `${friend.slice(0, 4)}…${friend.slice(-4)}`;
  const reads = async (room?: bigint) => {
    stellar.room = room;
    dialog()!.close();
    await page.money.open();
    for (let i = 3; i--; ) await new Promise((done) => setTimeout(done, 5));
    return shown().find(({ tag }) => tag === "li")!.textContent;
  };
  keep(purse, lost({ symbol: "TESTUSD", total: "1", isUntold: false }));
  tell("storage");
  assert.match(await reads(), new RegExp(`\\$5\\.00 is waiting for ${to}, as that account can't take it yet\\.`));
  assert.ok(says(/^See the account$/));
  assert.ok(!says(/Let my account take it/), "that is up to them");
  assert.match(await reads(100n * TOKEN), new RegExp(`\\$5\\.00 is on its way to ${to}\\.`));
  assert.match(await reads(2n * TOKEN), /is waiting for/);
  purse.arrived.set("a", 3n * TOKEN);
  assert.match(await reads(2n * TOKEN), new RegExp(`\\$5\\.00 is on its way to ${to}\\. \\$3\\.00 of it has arrived`));
  // Two of them need the room together, and another account has its own.
  const second = lost({ id: "second", symbol: "TESTUSD", total: "2", isUntold: false, at: Date.now() });
  keep(purse, second);
  tell("storage");
  assert.match(await reads(6n * TOKEN), /is waiting for/);
  assert.match(await reads(7n * TOKEN), /is on its way to/);
  stellar.lacks = me;
  assert.match(await reads(7n * TOKEN), /is on its way to/);
  stellar.lacks = friend;
  assert.match(await reads(7n * TOKEN), /is waiting for/);
  // Once all is paid, a new one isn't said to wait before Stellar was asked.
  for (const out of purse.outs) purse["note"](out, { isPaid: true });
  await reads(7n * TOKEN);
  keep(purse, { ...second, id: "third", at: Date.now() + 1 });
  tell("storage");
  assert.ok(says(/\$5\.00 (from before )?is on its way to/) && !says(/is waiting for/));
});

test("two that end while nobody looks are said in one notice, and stand in the panel as it opens, without what they had read before", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  let isFull = false;
  const said: string[] = [];
  const page = await open({ say: (text: string) => (isFull ? false : said.push(text)) } as never), { purse } = page.money;
  for (const id of ["a", "b"]) keep(purse, lost({ id, to: me, total: "1", isUntold: false, amount: String((id === "a" ? 5n : 7n) * TOKEN) }));
  tell("storage");
  page.type("money-amount", "500");
  await go(page);
  assert.match(page.status(), /To withdraw, you have/);
  dialog()!.close();
  document.hidden = true;
  for (const id of ["a", "b"]) purse["note"](purse.outs.find((one) => one.id === id)!, { isPaid: true });
  document.hidden = false;
  isFull = true;
  tell("visibilitychange");
  assert.deepEqual(said, []);
  isFull = false;
  purse.tellEnds();
  assert.match(said.at(-1)!, /The [57] XLM from before has arrived at your account\. The [57] XLM from before has arrived at your account\./);
  await page.money.open();
  for (const sum of [5, 7]) assert.equal(page.status().split(`The ${sum} XLM from before has arrived at your account.`).length, 2, page.status());
  assert.ok(!/To withdraw/.test(page.status()));
  const { length } = said;
  purse.tellEnds();
  assert.equal(said.length, length, "once");
});

test("test dollars from an earlier session wait only for a trustline to that session's, and without a note of which they were for none", async (t) => {
  const first = await open({ coins: ["TESTUSD"] }), { flyby } = first.money.purse as unknown as { flyby: sdk.Flyby }, { status } = flyby, now = status.operator;
  dialog()!.close();
  status.operator = 1000 + now;
  const { purse: then } = first.tab(), one = { symbol: "TESTUSD", to: me, total: "1", isUntold: false };
  keep(then, lost({ ...one, id: "noted", token: "OLD" }));
  keep(then, lost({ ...one, id: "bare", amount: String(7n * TOKEN) }));
  t.mock.method(then, "resume", async () => {});
  await turns();
  // As from before pages noted a session's tokens.
  localStorage.removeItem(then["lists"]);
  status.operator = now;
  status.tokens[1]!.stellar = "NEW";
  leave();
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  Object.assign(stellar, { room: undefined, asked: [], canLeave: true });
  const panel = first.tab(), box = dialogs().at(-1)!, rows = () => box.all.filter(({ tag }) => tag === "li").map(({ textContent }) => textContent).join("\n");
  await panel.open();
  await until(() => rows().includes("$5.00 is waiting, as your account on Stellar can't take it yet."));
  // Its file couldn't name that token and says so, but has the rest.
  assert.match(rows(), /\$7\.00 left for your account in an earlier session\. This browser can't tell which token that was, so we can't look up whether it arrived\. Look at the account\. /);
  assert.equal(box.all.filter(({ textContent }) => /doesn't name them all/.test(textContent)).length, 0, "it names the only one");
  const count = (text: string) => box.all.filter(({ textContent }) => textContent === text).length;
  assert.deepEqual([count("Save that session's file"), count("See the account"), count("Remove")], [1, 1, 0]);
  panel.purse.before[0]!.saved();
  tell("storage");
  // The file has the first one's token, and not the other's, which goes only if that hub has no such way out at all.
  await until(() => count("Remove") === 1);
  assert.match(rows(), /Look at the account\. /);
  panel.purse.before[0]!.canLeave = false;
  tell("storage");
  await until(() => count("Remove") === 2);
  assert.match(rows(), /Look at the account, and remove this once you know\./);
  stellar.ready = async () => { stellar.room = 1000n * TOKEN; };
  const buttons = box.all.filter(({ textContent, tag }) => tag === "button" && textContent === "Let my account take it");
  assert.equal(buttons.length, 1);
  buttons[0]!.press();
  await until(() => box.all.some(({ textContent }) => textContent === "Your account can take it now. It arrives if that earlier session still pays out."));
  assert.deepEqual([...new Set(stellar.asked)], ["OLD"]);
});

test("news of a withdrawal leaves the question whether the account is theirs as it is", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const page = await open({ isNew: true }), { purse } = page.money;
  dialog()!.close();
  let is = "";
  void page.money.sure("What the auction pays you goes there.").then(() => { is = "sure"; }, (e: Error) => { is = e.message; });
  await turns();
  keep(purse, lost({ total: "1" }));
  tell("storage");
  await turns();
  assert.deepEqual([is, page.status()], ["", `The 5 XLM from before is on its way to ${friend.slice(0, 4)}…${friend.slice(-4)}.`]);
  await press("Yes, it's my account");
  await turns();
  assert.equal(is, "sure");
});

for (const how of ["not at all", "from a deposit", "from an old withdrawal"]) test(`a withdrawal to a passkey's own account goes through what shows whose it is, if the app knows it ${how}`, async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  const no = "That isn't the passkey of this account, so nothing was sent.", asked: string[] = [];
  let shows = async (): Promise<void> => { throw new Told(no); };
  const page = await open({ isNew: true, who: { address: me, how: "passkey", signer: () => assert.fail("nothing is to be signed"), takesPayment: async (asks: () => void) => {
    asks();
    asked.push(page.status());
    await shows();
  } } });
  localStorage.removeItem(`app-known-${me}`);
  if (how === "from a deposit") know("app", me);
  if (how === "from an old withdrawal") keep(page.money.purse, lost({ total: "1", to: me, isPaid: true, isUntold: false }));
  page.type("money-amount", "5");
  await go(page);
  if (how === "not at all") await press("Send 5 XLM to my account");
  assert.deepEqual([asked.length, page.went], [1, []]);
  assert(page.status().endsWith(no));
  assert.match(asked[0]!, /^Confirm it with your passkey\. Each app now asks for that once, also if you've used it before, /);
  shows = async () => {};
  // The news of the old one empties the field.
  page.type("money-amount", "5");
  await go(page);
  assert.match(page.status(), /^5 XLM is on its way to your account\.$/);
  assert.deepEqual([asked.length, page.went.length], [2, 1]);
});

test("an app hears that the account is theirs once they have seen all of it and said so, and until then nothing", async () => {
  const page = await open({ isNew: true }), sure = () => {
    const it = { is: "" };
    void page.money.sure("What the auction pays you goes there.").then(() => { it.is = "sure"; }, (e: Error) => { it.is = e.message; });
    return it;
  };
  const no = "Nothing was sent, as you didn't say that it's your account.";
  dialog()!.close();
  for (const ends of [() => dialog()!.close(), () => press("Go back"), () => page.swap({ address: other, how: "wallet" })]) {
    const it = sure();
    await turns();
    assert.equal(it.is, "");
    assert.ok(shown().some(({ textContent }) => textContent.replaceAll(" ", "") === me && textContent !== me));
    assert.ok(says(/^What the auction pays you goes there\.$/));
    await ends();
    await turns();
    assert.equal(it.is, no);
    page.swap({ address: me, how: "wallet" });
    dialog()!.close();
  }
  const [first, second] = [sure(), sure()];
  await turns();
  assert.deepEqual([first.is, second.is], [no, ""], "one question at a time");
  await press("Yes, it's my account");
  await turns();
  assert.deepEqual([second.is, dialog()!.open, page.went], ["sure", false, []]);
  await page.money.open();
  page.type("money-amount", "5");
  let ready = () => {};
  stellar.ready = () => new Promise((done) => (ready = done));
  await go(page);
  page.swap({ address: other, how: "wallet" });
  const busy = sure();
  await turns();
  assert.match(busy.is, /^Something of yours is still being sent, so nothing was sent now\./);
  page.swap({ address: me, how: "wallet" });
  dialog()!.close();
  ready();
  await turns();
  const again = sure();
  await turns();
  assert.deepEqual([again.is, dialog()!.open], ["sure", false]);
});

test("what the page had no room to say stands in the panel as it opens, beside what it did say", async (t) => {
  t.mock.method(Purse.prototype, "follow" as never, () => {});
  let isFull = false;
  const page = await open({ say: () => !isFull } as never), { purse } = page.money;
  for (const id of ["a", "b"]) keep(purse, lost({ id, to: me, total: "1", isUntold: false, amount: String((id === "a" ? 5n : 7n) * TOKEN) }));
  tell("storage");
  dialog()!.close();
  purse["note"](purse.outs.find(({ id }) => id === "a")!, { isPaid: true });
  isFull = true;
  purse["note"](purse.outs.find(({ id }) => id === "b")!, { isPaid: true });
  // New test money for the same account.
  page.swap({ address: me, how: "wallet" });
  await page.money.open();
  assert.equal(page.status(), "The 7 XLM from before has arrived at your account. The 5 XLM from before has arrived at your account.");
});
