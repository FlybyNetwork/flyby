import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address as of, localStorage, session } from "../../pretend.ts";
import { document, Element, leave, page, press, tell, turns } from "../../pretend.page.ts";
import type { Who } from "../../who.ts";
import { Told } from "../../money.ts";
import { DOLLAR } from "./market.ts";

const [XLMS, DOLLARS] = [8, 9].map((n) => toBase58(of(n))) as [string, string];
const [first, second] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const PASSKEY = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "abcd", key: `B${"A".repeat(86)}` } as const;

class WalletError extends Error {}
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.module("@flyby/sdk", { namedExports: { ...sdk, needsMemo: async () => false } });
// It would ask for names for as long as the test runs.
modules.module("../../names.ts", { namedExports: { ...await import("../../names.ts"), playAs() {} } });
modules.module("../../passkey.ts", { namedExports: {
  createPasskey: async () => PASSKEY, findPasskey: async () => PASSKEY, loadPasskeys: async () => {}, ready: async () => {}, readyBehind: async () => {}, NoAccount: class extends Error {},
} });
modules.module("../../wallet.ts", { namedExports: {
  loadWallets: async () => {}, listWallets: async () => [], pickWallet: async () => first, reopen: () => ({}), WalletError, TEST: "test-account", testAccount: () => ({ publicKey: () => first }),
} });

/** What the session has: a balance for each key, and each cash-out with where it went. */
const world = { held: new Map<string, bigint>(), exits: [] as { of: string; to: string; amount: bigint }[], outside: 0n, refusal: undefined as Error | undefined };
const signs = (who: Who | undefined) => (who ? localStorage.setItem("flyby-signed-in", JSON.stringify(who)) : localStorage.removeItem("flyby-signed-in"));
const wallet = (address: string): Who => ({ address, how: "wallet", id: "xbull" });

let opened = 0;
/** The board's page as it was just opened, with modules of its own, as the keys in use are the page's. */
async function open(pay: (step: (text: string) => void) => Promise<void> = async () => {}) {
  const at = `?page=${++opened}`;
  const account = (await import(`../../account.ts${at}`)) as typeof import("../../account.ts");
  const module = mock.module("../../account.ts", { namedExports: { ...account } });
  const { startSignIn } = (await import(`../../signin.ts${at}`)) as typeof import("../../signin.ts");
  const { Player } = (await import(`./player.ts${at}`)) as typeof import("./player.ts");
  const { startCash } = (await import(`./cash.ts${at}`)) as typeof import("./cash.ts");
  module.restore();
  const elements: Record<string, Element> = {};
  const $ = (id: string) => (elements[id] ??= Object.assign(new Element(), { hidden: id !== "stay", click() { (this as unknown as Element).press(); },
    focus() { Object.assign(document, { activeElement: this }); },
    contains: (one: unknown) => id === "out" && ["send", "old", "back", "stay"].some((inside) => !!one && elements[inside] === one),
  }));
  const canFocus = { yes: true };
  const signIn = startSignIn({ app: "tapline", name: "Tapline", line: "", network: async () => flyby.status.network, button: $("account") as never });
  const { flyby: common } = session();
  const flyby = {
    ...common,
    wallet: (seed: Uint8Array) => ({ account: { address: seed } }),
    faucet: async (player: ContractAddress) => void world.held.set(toBase58(player), 1000n * DOLLAR),
    balance: async (token: ContractAddress, player: ContractAddress) => (toBase58(token) === DOLLARS ? world.held.get(toBase58(player)) ?? 0n : xlms),
    withdraw: async (from: { account: { address: ContractAddress } }, token: ContractAddress, to: string, amount: bigint) => {
      const player = toBase58(from.account.address);
      world.exits.push({ of: player, to, amount });
      if (toBase58(token) === XLMS) xlms = 0n;
      else world.held.set(player, world.held.get(player)! - amount);
      return { receipt: { blockHeight: 1n } };
    },
    paidOut: async () => {},
  } as never as sdk.Flyby;
  let xlms = 0n;
  const player = new Player(flyby, of(1));
  player.outside = async () => world.outside;
  player.bringBack = async (_from, sum) => {
    if (world.refusal) throw world.refusal;
    world.outside -= sum;
    world.held.set(toBase58(player.address), (world.held.get(toBase58(player.address)) ?? 0n) + sum);
    return { hash: "hash", sum, isEarlier: false };
  };
  const said: string[] = [];
  const lines: HTMLElement[] = [];
  // As the page looks them up.
  const use = () => Object.assign(document, { getElementById: $ });
  use();
  let done = () => {};
  const cash = startCash(flyby, player, signIn, {
    say: (text) => said.push(text), log: (textContent) => (lines.push({ textContent, focus() { if (canFocus.yes) Object.assign(document, { activeElement: this }); } } as HTMLElement), lines.at(-1)!), sent: () => {}, done: () => done(),
  }, async (_net, _who, _token, step) => pay(step));
  const me = toBase58(player.address);
  return {
    $, signIn, player, said, lines, canFocus, me, use, cash,
    show: (xlmsNow = 0n) => (use(), (xlms = xlmsNow), cash.show(world.held.get(me), xlms, true)),
    /** Opens the way out and presses its button. */
    async send(id: "send" | "old" | "back" = "send") {
      use();
      if ($("out").hidden) $("cash").press();
      const over = new Promise<void>((then) => (done = then));
      $(id).press();
      await over;
    },
  };
}

beforeEach(() => {
  page.reloads = 0;
  world.held.clear();
  world.exits.length = 0;
  world.outside = 0n;
  world.refusal = undefined;
});
afterEach(leave);

const FIFTY = 50n * DOLLAR;
/** Leaves this page, and opens it again as somebody who is signed in, or as nobody. */
const reopen = (who?: Who, pay?: Parameters<typeof open>[0]) => {
  leave();
  signs(who);
  return open(pay);
};

test("a passkey's account that signs in gets all of it, dollars and the XLM from before", async () => {
  const tab = await open();
  world.held.set(tab.me, FIFTY);
  tab.show(7n * DOLLAR);
  assert.equal(tab.$("cash").hidden, true, "nobody is signed in");
  const need = tab.signIn.need();
  await press("Create New Passkey Wallet");
  await need;
  tab.show(7n * DOLLAR);
  assert.equal(tab.$("cash").hidden, false);
  assert.equal(tab.$("to").textContent, "CC7E…OM3F");
  await tab.send();
  await tab.send("old");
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
  tab.show();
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
  nobody.show();
  assert.equal(nobody.$("cash").hidden, true);
  const theirs = await reopen(wallet(second));
  theirs.show();
  assert.equal(theirs.$("cash").hidden, true, "they have nothing");
  theirs.$("out").hidden = false;
  await theirs.send();
  assert.deepEqual(theirs.said, ["There is nothing to send right now."]);
  assert.deepEqual(world.exits, []);
  const back = await reopen(wallet(first));
  assert.equal(back.me, mine.me);
  back.show();
  await back.send();
  assert.deepEqual(world.exits, [{ of: mine.me, to: first, amount: FIFTY }]);
});

test("a reload in the middle of a cash-out loses nothing, and the money still goes to the same account, once", async () => {
  const tab = await reopen(wallet(first), () => new Promise(() => {}));
  world.held.set(tab.me, FIFTY);
  tab.show();
  void tab.send();
  await turns();
  const again = await reopen(wallet(first));
  assert.equal(again.me, tab.me);
  again.show();
  await again.send();
  // It was sent, and this page never heard so.
  const late = await reopen(wallet(first));
  late.$("out").hidden = false;
  await late.send();
  assert.deepEqual(late.said, ["There is nothing to send right now."]);
  assert.deepEqual(world.exits, [{ of: tab.me, to: first, amount: FIFTY }]);
});

test("with two tabs, one that is cashing out when another account signs in still pays the first one", async () => {
  let approve = () => {};
  const tab = await reopen(wallet(first), () => new Promise((done) => (approve = done)));
  world.held.set(tab.me, FIFTY);
  tab.show();
  const sent = tab.send();
  await turns();
  signs(wallet(second));
  const other = await open();
  assert.notEqual(other.me, tab.me);
  tab.use();
  approve();
  await sent;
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
  other.show();
  await other.send();
  one.show(1n);
  await one.send();
  assert.deepEqual(world.exits, [{ of: one.me, to: first, amount: FIFTY }]);
  assert.deepEqual(one.said, ["There is nothing to send right now."]);
});

test("nothing leaves if they went back to playing while the account was made ready, or refused it", async () => {
  let approve = () => {};
  const tab = await reopen(wallet(first), () => new Promise((done) => (approve = done)));
  world.held.set(tab.me, FIFTY);
  tab.show();
  const sent = tab.send();
  await turns();
  tab.$("stay").press();
  approve();
  await sent;
  const no = await reopen(wallet(first), async () => { throw new WalletError("no"); });
  no.show();
  await no.send();
  assert.deepEqual([...tab.said, ...no.said], ["Nothing was sent. Your account is ready for it now.", "You didn't approve it, so nothing was sent."]);
  assert.deepEqual(world.exits, []);
});

test("dollars in the account on Stellar can come back, and with none there nothing offers it", async () => {
  const tab = await reopen(wallet(first));
  await tab.cash.look();
  tab.show();
  assert.equal(tab.$("cash").hidden, true);
  world.outside = FIFTY;
  await tab.cash.look();
  assert.deepEqual([tab.$("cash").hidden, tab.$("cash").textContent, tab.$("send").hidden, tab.$("back").hidden], [false, "Bring back", true, false]);
  assert.equal(tab.$("there").textContent, "$50.00");
  await tab.send("back");
  assert.equal(world.held.get(tab.me), FIFTY);
  assert.deepEqual(tab.lines.map(({ textContent }) => textContent), ["$50.00 on its way back"]);
  tab.show();
  assert.deepEqual([tab.$("cash").textContent, tab.$("back").hidden], ["Cash out", true]);
});

test("what kept dollars from coming back is told, and the sum is read anew", async () => {
  const tab = await reopen(wallet(first));
  const cases: [Error, RegExp][] = [
    [new Told("That account has fewer dollars by now, so nothing was sent."), /^That account has fewer dollars by now/],
    [new Error("The wallet did not sign this transaction for G on this network"), /another account or network/],
    [new WalletError("no"), /didn't approve it/],
    [new Error("the simulation failed"), /didn't go through, and nothing was sent/],
    [new Error("Stellar cannot say whether the transaction ab landed"), /don't know yet whether it went through/],
  ];
  for (const [refusal, says] of cases) {
    Object.assign(world, { outside: FIFTY, refusal: undefined });
    await tab.cash.look();
    Object.assign(world, { outside: 20n * DOLLAR, refusal });
    await tab.send("back");
    await turns();
    assert.match(tab.said.at(-1)!, says);
    assert.equal(tab.$("there").textContent, "$20.00");
  }
  Object.defineProperty(tab.player, "isComing", { value: true });
  world.refusal = new sdk.NoAnswer("no answer");
  await tab.send("back");
  assert.match(tab.said.at(-1)!, /^No answer yet/);
  assert.deepEqual(tab.lines, []);
});

test("one that went through unheard is told first, also if the balance can't be read then", async () => {
  const tab = await reopen(wallet(first));
  world.outside = FIFTY;
  await tab.cash.look();
  tab.show();
  const { bringBack, outside } = tab.player;
  tab.player.bringBack = async () => {
    world.outside = 30n * DOLLAR;
    return { hash: "old", sum: 20n * DOLLAR, isEarlier: true };
  };
  await tab.send("back");
  assert.deepEqual([tab.said, tab.lines.map(({ textContent }) => textContent)], [["The $20.00 you sent before went through."], ["$20.00 from before went through"]]);
  assert.deepEqual([tab.$("out").hidden, tab.$("there").textContent], [false, "$30.00"], "the rest takes another press");
  tab.player.outside = async () => { throw new Error("offline"); };
  await tab.send("back");
  assert.deepEqual([tab.said.length, tab.said.at(-1), tab.$("out").hidden, tab.cash.looksAgain], [2, "The $20.00 you sent before went through.", true, true]);
  Object.assign(tab.player, { bringBack, outside });
  await tab.cash.look();
  await tab.send("back");
  assert.deepEqual([tab.said.length, tab.lines.at(-1)!.textContent, world.outside], [2, "$30.00 on its way back", 0n]);
});

test("a balance on Stellar is read until something is there, also after a read that failed", async () => {
  const tab = await reopen(wallet(first));
  world.outside = FIFTY;
  const { outside } = tab.player;
  tab.player.outside = async () => { throw new Error("offline"); };
  await assert.rejects(tab.cash.look());
  assert.equal(tab.cash.looksAgain, true);
  tab.player.outside = outside;
  await tab.cash.look();
  assert.deepEqual([tab.cash.looksAgain, tab.$("back").hidden], [false, false]);
  // Cashed out just before a reload, and not paid yet.
  world.outside = 0n;
  await tab.cash.look();
  assert.equal(tab.cash.looksAgain, true);
});

test("dollars that landed without an answer are told of, as there is no button to press again", async () => {
  const tab = await reopen(wallet(first));
  world.outside = FIFTY;
  await tab.cash.look();
  let isComing = false;
  Object.defineProperty(tab.player, "isComing", { get: () => isComing });
  tab.player.bringBack = async () => {
    [isComing, world.outside] = [true, 0n];
    throw new sdk.NoAnswer("no answer");
  };
  let give = (_: Error) => {};
  tab.player.hear = () => new Promise((_, no) => (give = no));
  await tab.send("back");
  await turns();
  assert.deepEqual(tab.said, ["No answer yet. Press it again to continue. It won't be sent twice.", "No answer yet. Your balance shows it once it has arrived."], "while Stellar is still being asked");
  give(new sdk.NoAnswer("no answer"));
  await turns();
  tab.player.hear = async () => ((isComing = false), { hash: "hash", sum: FIFTY });
  assert.equal(tab.cash.looksAgain, true);
  await tab.cash.look();
  assert.deepEqual([tab.said.at(-1), tab.lines.map(({ textContent }) => textContent)], ["The $50.00 you sent before went through.", ["$50.00 from before went through"]]);
  await tab.cash.look();
  assert.equal(tab.said.length, 3);
  isComing = true;
  tab.player.hear = async () => {
    isComing = false;
    throw new Error("Stellar cannot say whether the transaction ab landed");
  };
  await tab.cash.look();
  assert.match(tab.said.at(-1)!, /^We don't know yet whether it went through/);
});

test("a slow read doesn't offer dollars again that came back meanwhile", async () => {
  const tab = await reopen(wallet(first));
  world.outside = FIFTY;
  await tab.cash.look();
  const asked: ((sum: bigint) => void)[] = [];
  tab.player.outside = () => new Promise((then) => asked.push(then));
  await tab.send("back");
  assert.equal(asked.length, 1, "as the panel opened");
  asked[0]!(FIFTY);
  await turns();
  assert.equal(tab.$("back").hidden, true);
});

test("the keyboard keeps its place while money moves, and has one once the panel is gone", async () => {
  let approve = () => {};
  const tab = await reopen(wallet(first), () => new Promise((done) => (approve = done)));
  world.held.set(tab.me, FIFTY);
  tab.show();
  const sent = tab.send();
  assert.equal(document.activeElement, tab.$("send"));
  await turns();
  assert.deepEqual([tab.$("send").disabled, tab.$("send").ariaDisabled], [false, "true"]);
  assert.equal(document.activeElement, tab.$("send"), "so Escape still closes the panel");
  approve();
  await sent;
  assert.deepEqual([tab.$("out").hidden, tab.$("send").ariaDisabled], [true, "false"]);
  assert.equal(document.activeElement, tab.lines[0], "the line that says it is on its way");
  // The balance is read as empty, and the button goes.
  tab.show();
  assert.equal(tab.$("cash").hidden, true);
  assert.equal(document.activeElement, tab.lines[0]);

  world.outside = FIFTY;
  world.held.clear();
  await tab.cash.look();
  tab.show();
  tab.canFocus.yes = false;
  await tab.send("back");
  assert.equal(document.activeElement, tab.$("notice"), "a phone's screen has no room for the line");
});
