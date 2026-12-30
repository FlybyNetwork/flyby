// Whose money the panel moves, and where to: whoever signs in, in however many tabs, and whatever they leave behind.

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address as of, exiting, localStorage, session } from "../../pretend.ts";
import { body, Element, leave, page, tell, turns } from "../../pretend.page.ts";
import type { Who } from "../../who.ts";
import { DOLLAR } from "./market.ts";

const [XLMS, DOLLARS] = [8, 9].map((n) => toBase58(of(n))) as [string, string];
const [first, second] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const PASSKEY = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "abcd", key: `B${"A".repeat(86)}` } as const;

class WalletError extends Error {}
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.module("@flyby/sdk", { namedExports: { ...sdk, lasting: async () => {}, needsMemo: async () => false, openHub: () => ({ paid: async () => ({ result: 10n ** 18n }) }) } });
modules.module("../../trust.ts", { namedExports: { CONFIRM: "Confirm it with your passkey", NEEDED_MS: 10_000, tied: () => 0n, inTime: (answer: unknown) => answer, isXlm: (_net: unknown, token: string) => token === "XLM", heldThere: async () => 0n, entryOf: async () => undefined, isTrusting: async () => true, checkFrozen: async () => {}, roomFor: async () => undefined, payable: () => world.pay() } });
// It would ask for names for as long as the test runs.
modules.module("../../names.ts", { namedExports: { ...await import("../../names.ts"), playAs() {} } });
modules.module("../../passkey.ts", { namedExports: {
  LONGEST_MS: 20_000, createPasskey: async () => PASSKEY, findPasskey: async () => PASSKEY, loadPasskeys: async () => {}, takesPayment: async () => {}, ready: async () => {}, notRefused: () => {}, onlyTheirs: () => {}, seenLately: async () => {}, readyBehind: async () => {}, NoAccount: class extends Error {}, NotTheirs: class extends Error {},
} });
modules.module("../../wallet.ts", { namedExports: {
  loadWallets: async () => {}, listWallets: async () => [], pickWallet: async () => first, reopen: () => ({}), WalletError, TEST: "test-account", testAccount: () => ({ publicKey: () => first }),
} });

/** What the session has: a balance for each key, and each withdrawal with where it went. `pay` makes an account ready to be paid. */
const world = { held: new Map<string, bigint>(), xlms: 0n, exits: [] as { of: string; to: string; amount: bigint }[], pay: async () => {} };
const signs = (who: Who | undefined) => (who ? localStorage.setItem("flyby-signed-in", JSON.stringify(who)) : localStorage.removeItem("flyby-signed-in"));
const wallet = (address: string): Who => ({ address, how: "wallet", id: "xbull" });

let opened = 0;
/** The board's page as it was just opened, with modules of its own, as the keys in use are the page's. */
async function open(pay: () => Promise<void> = async () => {}) {
  world.pay = pay;
  const at = `?page=${++opened}`;
  const account = (await import(`../../account.ts${at}`)) as typeof import("../../account.ts");
  const module = mock.module("../../account.ts", { namedExports: { ...account } });
  const { startSignIn } = (await import(`../../signin.ts${at}`)) as typeof import("../../signin.ts");
  const { Player } = (await import(`./player.ts${at}`)) as typeof import("./player.ts");
  const { Purse } = (await import(`../../purse.ts${at}`)) as typeof import("../../purse.ts");
  const purses = mock.module("../../purse.ts", { namedExports: { ...await import("../../purse.ts"), Purse } });
  const { startMoney } = (await import(`../../panel.ts${at}`)) as typeof import("../../panel.ts");
  module.restore();
  purses.restore();
  const signIn = startSignIn({ app: "tapline", name: "Tapline", line: "", network: async () => flyby.status.network, button: new Element() as never });
  const { flyby: common } = session();
  mock.method(rpc.Server.prototype, "getHealth", async () => ({ oldestLedger: 1, latestLedger: 2 }));
  mock.method(rpc.Server.prototype, "getEvents", async () => ({ events: [] }));
  mock.method(flyby_engine.v0_1.ExitEvent, "singleFromReceipt", () => ({ fields: { total: 1n } }));
  const flyby = {
    ...common,
    wallet: (seed: Uint8Array) => ({ account: { address: seed } }),
    faucet: async () => {},
    balance: async (token: ContractAddress, player: ContractAddress) => (toBase58(token) === DOLLARS ? world.held.get(toBase58(player)) ?? 0n : world.xlms),
  } as never as sdk.Flyby;
  exiting(flyby, async ({ player: from, token, to, amount }) => {
    const player = toBase58(from);
    world.exits.push({ of: player, to, amount });
    if (toBase58(token) === XLMS) world.xlms = 0n;
    else world.held.set(player, world.held.get(player)! - amount);
    return { blockHeight: 1n };
  });
  const player = new Player(flyby, of(1));
  const before = new Set(body.children);
  const money = startMoney({ flyby, me: player, signIn, name: "tapline", coins: ["TESTUSD"] });
  /** Beside the sign-in's own, and those of other tabs. */
  const panel = body.children.find((one) => one.id === "your-money" && !before.has(one))!;
  const has = (is: (one: Element) => boolean) => panel.all.find(is)!;
  const status = () => has(({ className }) => className === "money-status").textContent;
  return {
    signIn, player, panel, status, me: toBase58(player.address),
    /** Opens the panel and asks for all there is of a coin. */
    async send(coin = "Test dollars") {
      await money.open();
      await turns();
      const pick = has(({ textContent }) => textContent === coin);
      if (pick) pick.press();
      has(({ textContent }) => textContent === "All").press();
      if (has(({ id }) => id === "money-amount").value) has(({ className, textContent }) => className === "money-go" && textContent!.startsWith("Withdraw")).press();
      await turns();
      // Who logged in elsewhere is shown the whole address once.
      panel.all.find(({ textContent }) => /^Send .* to my account$/.test(textContent))?.press();
      await turns();
    },
  };
}
after(() => mock.restoreAll());

beforeEach(() => {
  page.reloads = 0;
  world.held.clear();
  world.xlms = 0n;
  world.exits.length = 0;
});
afterEach(() => {
  for (const one of body.children) one.open = false;
  leave();
});

const FIFTY = 50n * DOLLAR;
/** Leaves this page, and opens it again as somebody who is signed in, or as nobody. */
const reopen = (who?: Who, pay?: Parameters<typeof open>[0]) => {
  for (const one of body.children) one.open = false;
  leave();
  signs(who);
  return open(pay);
};
const NOTHING = /^You have no test dollars here\.$/;

test("a passkey's account that signs in gets all of it, dollars and the XLM from before", async () => {
  const tab = await open();
  world.held.set(tab.me, FIFTY);
  world.xlms = 7n * DOLLAR;
  const need = tab.signIn.need();
  // The panel is a dialog too.
  body.all.find((one) => one.tag === "button" && [one, ...one.all].some(({ textContent }) => textContent === "Create New Passkey Wallet"))!.press();
  await turns();
  await need;
  await tab.send();
  while (!/ (on its way|arrived) /.test(tab.status())) await new Promise((done) => setTimeout(done, 5));
  await tab.send("Test XLM");
  assert.deepEqual(world.exits, [{ of: tab.me, to: PASSKEY.address, amount: FIFTY }, { of: tab.me, to: PASSKEY.address, amount: 7n * DOLLAR }]);
});

test("a player from before the sign-in keeps keys, money and bets, and the account once named to pay to gets nothing", async () => {
  const before = await open();
  world.held.set(before.me, FIFTY);
  leave();
  localStorage.setItem("tapline-tapped", "yes");
  localStorage.setItem("tapline-payee-TESTUSD", second);
  const tab = await open();
  assert.equal(tab.me, before.me);
  assert.equal(tab.player.hasTapped, true, "so the page looks for their bets");
  signs(wallet(first));
  tell("storage");
  assert.equal(page.reloads, 0);
  await tab.send();
  assert.deepEqual(world.exits, [{ of: before.me, to: first, amount: FIFTY }]);
  const other = await reopen(wallet(second));
  assert.notEqual(other.me, before.me);
  assert.equal(other.player.hasTapped, false);
});

test("what one account left behind goes to nobody else who signs in on this browser", async () => {
  const mine = await reopen(wallet(first));
  world.held.set(mine.me, FIFTY);
  const nobody = await reopen();
  assert.notEqual(nobody.me, mine.me);
  const theirs = await reopen(wallet(second));
  await theirs.send();
  assert.match(theirs.status(), NOTHING);
  assert.deepEqual(world.exits, []);
  const back = await reopen(wallet(first));
  assert.equal(back.me, mine.me);
  await back.send();
  assert.deepEqual(world.exits, [{ of: mine.me, to: first, amount: FIFTY }]);
});

test("a reload in the middle of a withdrawal loses nothing, and the money still goes to the same account, once", async () => {
  const tab = await reopen(wallet(first), () => new Promise(() => {}));
  world.held.set(tab.me, FIFTY);
  await tab.send();
  assert.deepEqual(world.exits, []);
  const again = await reopen(wallet(first));
  assert.equal(again.me, tab.me);
  await again.send();
  const late = await reopen(wallet(first));
  await late.send();
  assert.match(late.status(), NOTHING);
  assert.deepEqual(world.exits, [{ of: tab.me, to: first, amount: FIFTY }]);
});

test("with two tabs, one that is withdrawing when another account signs in still pays the first one", async () => {
  let approve = () => {};
  const tab = await reopen(wallet(first), () => new Promise((done) => (approve = done)));
  world.held.set(tab.me, FIFTY);
  await tab.send();
  signs(wallet(second));
  const other = await open();
  assert.notEqual(other.me, tab.me);
  approve();
  await turns();
  assert.deepEqual(world.exits, [{ of: tab.me, to: first, amount: FIFTY }]);
  tell("focus");
  assert.equal(page.reloads, 1, "the first tab starts over once somebody looks at it");
});

test("two tabs that both watched go on with the same keys once one signs in", async () => {
  const [one, other] = [await open(), await open()];
  assert.equal(one.me, other.me);
  world.held.set(one.me, FIFTY);
  signs(wallet(first));
  tell("storage");
  assert.equal(page.reloads, 0);
  for (const tab of [one, other]) assert.equal(tab.signIn.who?.address, first);
  await other.send();
  await one.send();
  assert.deepEqual(world.exits, [{ of: one.me, to: first, amount: FIFTY }]);
  assert.match(one.status(), NOTHING);
});
