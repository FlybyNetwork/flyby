import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { addressOf, engineAddress, type Flyby, NoAnswer, TOKEN } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Account as Stellar, Asset, Keypair, nativeToScVal, Operation, rpc, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { Account, inTurn, TooLittle } from "./account.ts";
import { Told } from "./money.ts";
import { address, localStorage, session, showTheirs, signer } from "./pretend.ts";
import { isKnown } from "./who.ts";
import { isSure } from "./why.ts";

const none = () => {};
/** Sends all of a player's money to their own account, as the money panel does. */
const leave = async (player: Account) => player.payOut(player.account, address(8), await player.held(), async () => {});

/** Of an app that takes 100 XLM to start with, and may hold more of the player's. */
class Player extends Account {
  playing = false;
  constructor(flyby: Flyby) {
    super(flyby, address(1), { name: "app", start: 100n * TOKEN, spends: [engineAddress(flyby.status.tokens[0]!.engine)] });
  }
  protected override async inPlay() {
    return this.playing;
  }
}

test("a wallet's deposit still on its way comes back to the wallet, even if test money is chosen meanwhile", async () => {
  const { flyby, asked } = session();
  const wallet = Keypair.random().publicKey();
  const player = new Player(flyby);
  const deposit = flyby.deposit;
  flyby.deposit = async (_from, _token, _to, _amount, kept) => {
    kept!.set("signed");
    throw new Error("Stellar is slow");
  };
  await assert.rejects(player.start(none, none, signer(wallet)));
  assert.equal(isKnown("app", wallet), false);
  flyby.deposit = deposit;
  await player.start(none, none);
  await leave(player);
  assert.deepEqual(asked.exits, [wallet]);
  // It may still land, until it is too old for Stellar.
  await player.start(none, none);
  assert.equal(player.account, wallet);
  await leave(player);
  const later = Date.now() + 16 * 60_000;
  mock.method(Date, "now", () => later);
  await player.start(none, none);
  assert.notEqual(player.account, wallet);
});

test("a deposit the wallet has yet to approve goes back to it, though test money is chosen in another tab", async () => {
  const { flyby, asked, balances } = session();
  const wallet = Keypair.random().publicKey();
  const deposit = flyby.deposit;
  let approve = () => {};
  let asking = () => {};
  const asks = new Promise<void>((done) => (asking = done));
  flyby.deposit = async (...args) => {
    if (addressOf(args[0]) === wallet) {
      asking();
      await new Promise<void>((done) => (approve = done));
    }
    return deposit(...args);
  };
  const [tab, other] = [new Player(flyby), new Player(flyby)];
  const paying = tab.start(none, none, signer(wallet));
  await asks;
  await other.start(none, none);
  balances[toBase58(address(8))] = 0n;
  approve();
  await paying;
  await leave(tab);
  assert.deepEqual(asked.exits, [wallet]);
});

test("a wallet's money that is all in open bets goes back to the wallet after a start with test money", async () => {
  for (const open of [true, false]) {
    const { flyby, balances } = session();
    const wallet = Keypair.random().publicKey();
    const player = new Player(flyby);
    await player.start(none, none, signer(wallet));
    player.playing = open;
    balances[toBase58(address(8))] = 0n;
    await player.start(none, none);
    assert.equal(player.account === wallet, open);
  }
});

test("a cash-out goes to the account the player last put money in from", async () => {
  const { flyby, asked } = session();
  const [mine, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  const player = new Player(flyby);
  const throwaway = player.account;
  await player.start(none, none, signer(mine));
  const reopened = new Player(flyby);
  await leave(reopened);

  // Chosen while the cash-out waits its turn, so too late for that one.
  await player.start(none, none, signer(mine));
  const leaving = leave(player);
  await player.start(none, none, signer(other));
  await leaving;
  await player.start(none, none);
  await leave(player);
  // Only now is no one else's money in play.
  await player.start(none, none);
  await leave(player);
  assert.deepEqual(asked.deposits, [mine, mine, other, throwaway]);
  assert.deepEqual(asked.exits, asked.deposits);
});

test("a wallet's money already in play goes back to the wallet after a start with test money", async () => {
  const { flyby, asked } = session();
  const wallet = Keypair.random().publicKey();
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: 0n }));
  flyby.approve = async () => { throw new Error("the page was closed"); };
  await assert.rejects(new Player(flyby).start(none, none, signer(wallet)));
  const player = new Player(flyby);
  await player.balance();
  flyby.approve = async () => ({}) as never;
  await player.start(none, none);
  await leave(player);
  assert.deepEqual(asked, { deposits: [wallet], exits: [wallet], funded: [undefined, undefined] });
});

test("money from a passkey's account goes back there once that is shown to be theirs, never to the account that paid the fee", async () => {
  Object.assign(globalThis, { location: { hostname: "localhost" } });
  const { flyby, asked } = session();
  mock.method(rpc.Server.prototype, "getAccount", async () => { throw new Error("not found"); });
  const from = { address: StrKey.encodeContract(Buffer.alloc(32, 1)), payer: Keypair.random(), approve: async () => {} };
  await new Player(flyby).start(none, none, from);
  const reopened = new Player(flyby);
  // The deposit made it known here, which says nothing of whose it is.
  assert(isKnown("app", from.address));
  await assert.rejects(leave(reopened), /couldn't check that this account is yours, so nothing was sent/);
  assert.deepEqual(asked.exits, []);
  showTheirs(from.address);
  await leave(reopened);
  assert.deepEqual(asked, { deposits: [from.address], exits: [from.address], funded: [undefined] });
});

test("an app knows the account that a deposit came from", async () => {
  const wallet = Keypair.random().publicKey();
  await new Player(session().flyby).start(none, none, signer(wallet));
  assert.deepEqual([isKnown("app", wallet), isKnown("other", wallet)], [true, false]);
});

test("a wallet that refuses leaves nothing behind and can try again", async () => {
  const { flyby, asked, failing } = session();
  const wallet = signer(Keypair.random().publicKey());
  const player = new Player(flyby);
  failing(new Error("declined"));
  await assert.rejects(player.start(none, none, wallet), /declined/);
  assert(!Object.values(localStorage).includes("signed"));
  failing();
  await player.start(none, none, wallet);
  assert.deepEqual(asked.deposits, [wallet.address]);
});

test("an account that cannot afford the deposit is told before it signs", async () => {
  const wallet = signer(Keypair.random().publicKey());
  // Two trustlines hold back half an XLM each.
  const short = session({ balance: 103n * TOKEN - 1n, numSubEntries: 2 });
  await assert.rejects(new Player(short.flyby).start(none, none, wallet), TooLittle);
  assert.deepEqual(short.asked.deposits, []);
  const enough = session({ balance: 103n * TOKEN, numSubEntries: 2 });
  await new Player(enough.flyby).start(none, none, wallet);
  assert.deepEqual(enough.asked.deposits, [wallet.address]);
  // What it offers for sale can't leave either, nor what it reserves for others.
  const ext = { type: "v1", v1: { liabilities: { selling: 5n * TOKEN, buying: 0n }, ext: { type: "v2", v2: { numSponsoring: 2, numSponsored: 0 } } } };
  await assert.rejects(new Player(session({ balance: 109n * TOKEN - 1n, numSubEntries: 2, ext }).flyby).start(none, none, wallet), TooLittle);
  const selling = session({ balance: 109n * TOKEN, numSubEntries: 2, ext });
  await new Player(selling.flyby).start(none, none, wallet);
  assert.deepEqual(selling.asked.deposits, [wallet.address]);
});

test("the page's own account is filled up before it cannot pay for a deposit", async () => {
  const { flyby, asked } = session({ balance: 102n * TOKEN - 1n, numSubEntries: 0 });
  const refilling = mock.method(globalThis, "fetch", async () => {
    throw new Error("asked for a new account");
  });
  await assert.rejects(new Player(flyby).start(none, none), /asked for a new account/);
  assert.equal(refilling.mock.callCount(), 1);
  assert.deepEqual(asked.deposits, []);
});

test("a deposit on its way goes on though other money came first, and makes room for the next once it's here or can't come any more", async () => {
  const [wallet, now] = [Keypair.random(), Math.floor(Date.now() / 1000)];
  const sent = new TransactionBuilder(new Stellar(wallet.publicKey(), "1"), { fee: "100", networkPassphrase: "Test", timebounds: { minTime: 0, maxTime: now + 300 } })
    .addOperation(Operation.payment({ destination: wallet.publicKey(), asset: Asset.native(), amount: "1" })).build().toXdr();
  const third = { status: "SUCCESS", returnValue: nativeToScVal(3n, { type: "u64" }) };
  const cases: [what: string, found: object, next: bigint, goesOn: boolean][] = [
    ["not sent yet", { status: "NOT_FOUND", latestLedgerCloseTime: now }, 3n, true],
    ["on Stellar alone", third, 3n, true],
    ["on the session", third, 4n, false],
    ["refused by Stellar", { status: "FAILED" }, 3n, false],
    ["too old for Stellar", { status: "NOT_FOUND", latestLedgerCloseTime: now + 331 }, 3n, false],
  ];
  for (const [what, found, next, goesOn] of cases) {
    const { flyby, balances } = session();
    mock.method(rpc.Server.prototype, "getTransaction", async () => found);
    mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next, stateBlockHeight: 1n }));
    const player = new Player(flyby);
    const [place, xlm] = [`app-deposit-1000000000-hub-1-${wallet.publicKey()}`, toBase58(address(8))];
    localStorage.setItem(place, sent);
    balances[xlm] = 100n * TOKEN;
    await player.balance();
    balances[xlm] = 0n;
    const deposit = flyby.deposit;
    let kept: string | null | undefined;
    flyby.deposit = (...how) => ((kept = how[4]!.get()), deposit(...how));
    await player.start(none, none, signer(wallet.publicKey()));
    assert.equal(kept, goesOn ? sent : null, what);
    mock.restoreAll();
    localStorage.removeItem(place);
  }
});

test("an app may take ten times what a player starts with, or all they hold, and gets that again before it runs out", async () => {
  const { flyby, balances } = session();
  const [xlm, more] = [toBase58(address(8)), [] as bigint[]];
  let may = 0n;
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: may }));
  flyby.approve = async (_wallet, _token, _app, amount) => (more.push(amount / TOKEN), (may += amount), {}) as never;
  const player = new Player(flyby);
  assert.equal(await player.allowed(), 0n);
  assert.deepEqual(more, [], "nothing by itself before the first time");
  await player.start(none, none);
  assert.deepEqual(more.splice(0), [1000n]);
  for (const [had, held, adds] of [[501n, 100n, []], [499n, 100n, [501n]], [1000n, 5000n, [4000n]], [100_000n, 100n, [-99_000n]]] as const) {
    [may, balances[xlm]] = [had * TOKEN, held * TOKEN];
    await Promise.all([player.allowed(), player.allowed()]);
    await new Promise((done) => setTimeout(done));
    assert.deepEqual(more.splice(0), [...adds], `${had} left, and they hold ${held}`);
  }
  [may, balances[xlm]] = [0n, 5000n * TOKEN];
  await player.allowed();
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(more.splice(0), [5000n], "used up to exactly nothing");
  may = 0n;
  await new Player(flyby).allowed();
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(more, [], "on a page that never saw it, `start` does it, and not both");
});

test("two tabs take what an app may take down once, not twice", async () => {
  const { flyby, balances } = session();
  balances[toBase58(address(8))] = 100n * TOKEN;
  let may = 100_000n * TOKEN;
  const more: bigint[] = [];
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: may }));
  flyby.approve = async (_wallet, _token, _app, amount) => {
    await new Promise((done) => setTimeout(done, 5));
    more.push(amount / TOKEN);
    may += amount;
    return {} as never;
  };
  await Promise.all([new Player(flyby), new Player(flyby)].map((tab) => tab.allowed()));
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual([more, may], [[-99_000n], 1000n * TOKEN]);
});

test("the player's calls don't wait for another tab that is at what the app may take", async () => {
  const { flyby, balances } = session();
  balances[toBase58(address(8))] = 100n * TOKEN;
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: 100_000n * TOKEN }));
  let [asked, free] = [0, () => {}];
  flyby.approve = async () => (asked++, {}) as never;
  const player = new Player(flyby);
  const other = inTurn(`app-allowance-${toBase58(player.address)}-${toBase58(address(8))}`, () => new Promise<void>((done) => (free = done)));
  await player.allowed();
  await new Promise((done) => setTimeout(done, 5));
  const call = player["inTurn"](async () => "sent");
  assert.equal(await Promise.race([call, new Promise((done) => setTimeout(done, 200, "waits"))]), "sent");
  assert.equal(asked, 0);
  free();
  await other;
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(asked, 1);
});

test("what an app may take is not asked for again at every read while the session refuses it", async () => {
  const { flyby, balances } = session();
  let [asked, may] = [0, 0n];
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: may }));
  flyby.approve = async (_wallet, _token, _app, amount) => { may += amount; return {} as never; };
  const player = new Player(flyby);
  await player.start(none, none);
  flyby.approve = async () => { asked++; throw new Error("no"); };
  [may, balances[toBase58(address(8))]] = [100_000n * TOKEN, 100n * TOKEN];
  const read = async () => { await player.allowed(); await new Promise((done) => setTimeout(done)); };
  for (let i = 0; i < 3; i++) await read();
  assert.equal(asked, 1);
  const now = Date.now();
  mock.method(Date, "now", () => now + 61_000);
  await read();
  mock.restoreAll();
  assert.equal(asked, 2);
});

test("what an app kept for its only player is never dropped unread", () => {
  const player = new Player(session().flyby);
  const mine = (both?: (a: string, b: string) => string) => localStorage.getItem(player["mine"]("app-lots", both));
  localStorage.setItem("app-lots", "one");
  assert.equal(mine(), "one");
  assert.equal(localStorage.getItem("app-lots"), null);
  localStorage.setItem("app-lots", "two");
  assert.equal(mine(), "one");
  assert.equal(localStorage.getItem("app-lots"), "two");
  assert.equal(mine((a, b) => `${a} ${b}`), "one two");
  assert.equal(localStorage.getItem("app-lots"), null);
});

/** The module as a page that was just opened has it. */
let pages = 0;
const page = () => import(`./account.ts?page=${++pages}`) as Promise<typeof import("./account.ts")>;
const [first, second] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const stored = (place: string) => localStorage.getItem(place);

for (const isLate of [false, true]) test(`what keys that were put aside still have comes to those in use, and only theirs or a guest's, ${isLate ? "also for who logs in later" : "as the page opens"}`, async () => {
  for (const place of [`app-keys-${first}`, "app-test-keys"]) localStorage.removeItem(place);
  const { Account: Signed, claim, keys } = await page();
  const { flyby } = session(), key = (n: number) => JSON.stringify({ stellar: Array(32).fill(n), engine: Array(32).fill(n) });
  // A random one could begin like one of those that were put aside.
  localStorage.setItem("app-test-keys", key(100));
  if (!isLate) claim("app", first);
  const mine = keys("app-test-keys").engine[0]!;
  const held = new Map([[mine, 5n], [101, 7n], [102, 0n], [103, 9n], [104, 11n]]), dollars = new Map([[105, 2n]]);
  const older = { "app-older-guest-0": key(101), [`app-older-${first}-0`]: key(102), [`app-older-${first}-1`]: key(104), [`app-older-${second}-0`]: key(103), "app-older-guest-1": "broken", [`app-older-${first}-2`]: JSON.stringify({ engine: [1, 2] }), "app-older-guest-2": key(105) };
  Object.assign(localStorage, older);
  const sent: [from: number, amount: bigint, to: string][] = [], [xlm, usd] = flyby.status.tokens.map(({ engine }) => engine);
  let isDown = false;
  flyby.balance = async (token, of) => (isDown ? assert.fail("no answer") : (toBase58(token) === xlm ? held : dollars).get(of[0]!) ?? 0n);
  flyby.wallet = ((engine: Uint8Array) => (engine.length !== 32 ? assert.fail("a key has 32 bytes") : {
    account: { address: address(engine[0]!) },
    executeAndWait: async ({ invocation }: { invocation: { amount: bigint; receiver: Uint8Array } }) => {
      if (engine[0] === 105) assert.fail("no session tokens to pay for it");
      held.set(engine[0]!, 0n);
      sent.push([engine[0]!, invocation.amount, toBase58(invocation.receiver as never)]);
      // It ran all the same.
      return engine[0] === 104 ? assert.fail("no answer") : { receipt: { blockHeight: 1n } };
    },
  })) as never;
  mock.method(ERC20.v0_1.transfer, "invocation", (_token: unknown, _gas: unknown, args: object) => args);
  const player = new Signed(flyby, address(1), { name: "app", start: 100n * TOKEN, spends: [] });
  // What can't be brought is known to be there.
  held.set(105, 13n);
  if (isLate) {
    await new Promise((done) => setTimeout(done, 20));
    held.set(101, 0n);
    assert(claim("app", first));
  }
  await new Promise((done) => setTimeout(done, 20));
  const behind = () => [...player.behind.values()].filter(({ amount }) => amount !== 0n).map(({ token, amount }) => [token, amount]);
  assert.deepEqual(behind(), [[xlm, 13n], [usd, 2n]], "one coin that stays doesn't hide the other");
  // Another tab brings one of them.
  held.set(105, 0n);
  await player.askBehind();
  assert.deepEqual(behind(), [[usd, 2n]]);
  isDown = true;
  await player.askBehind();
  assert(behind().length && behind().every(([, amount]) => amount === undefined), "no answer is no sum");
  mock.restoreAll();
  assert.deepEqual(sent.sort(([a], [b]) => a - b), [[101, 7n, toBase58(player.address)], [104, 11n, toBase58(player.address)]]);
  for (const place in older) {
    assert(localStorage.getItem(place), "kept all the same");
    localStorage.removeItem(place);
  }
});

test("the first account that signs in takes over the keys nobody had, and the page goes on with them", async () => {
  const { claim, playerKeys } = await page();
  const text = playerKeys("app-test-keys", () => "one");
  assert.equal(claim("app", first), true);
  assert.equal(stored(`app-keys-${first}`), text);
  assert.equal(stored("app-test-keys"), null);
  assert.equal(playerKeys("app-test-keys", () => "another"), text);
});

for (const isCount of [true, false]) test(`keys that an account couldn't take over for want of room${isCount ? " for their count" : ""} go to whoever logs in next`, async () => {
  const { claim, playerKeys } = await page();
  playerKeys("app-test-keys", () => "one");
  const full = mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", (key: string, value: string) => {
    if (key.startsWith(isCount ? "app-claims" : "app-keys-")) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    Object.assign(localStorage, { [key]: value });
  });
  assert.throws(() => claim("app", first), { name: "QuotaExceededError" });
  full.mock.restore();
  assert.deepEqual([stored("app-test-keys"), stored(`app-keys-${first}`)], ["one", null]);
  const next = await page();
  assert.equal(next.playerKeys("app-test-keys", () => "another"), "one");
  assert.equal(next.claim("app", second), true);
  assert.deepEqual([stored("app-test-keys"), stored(`app-keys-${first}`), stored(`app-keys-${second}`)], [null, null, "one"]);
});

test("a second account never gets the first one's keys, also in a tab that still plays with them", async () => {
  const [one, other] = [await page(), await page()];
  for (const { playerKeys } of [one, other]) assert.equal(playerKeys("app-test-keys", () => "one"), "one");
  one.claim("app", first);
  assert.equal(other.claim("app", second), false, "it has to start over");
  const opened = await page();
  assert.equal(opened.claim("app", second), true);
  assert.equal(opened.playerKeys("app-test-keys", () => "two"), "two");
  assert.equal(stored(`app-keys-${first}`), "one");
  assert.equal(stored(`app-keys-${second}`), "two");
  // The first one comes back, and finds theirs.
  const back = await page();
  assert.equal(back.playerKeys("app-test-keys", () => "three"), "three");
  assert.equal(back.claim("app", first), false);
  assert.equal((await page()).claim("app", first), true);
  assert.equal(stored(`app-keys-${first}`), "one");
  assert.equal(stored("app-test-keys"), "three", "for whoever is next");
});

test("the keys that a page plays with replace an account's own only if they go along, and never another account's", async () => {
  localStorage.setItem(`app-keys-${first}`, "one");
  const { claim, playerKeys } = await page();
  playerKeys("app-test-keys", () => "two");
  // Not those that lie there while the page plays with others, or with none yet.
  assert.equal((await page()).claim("app", first, true), true);
  assert.equal(stored(`app-keys-${first}`), "one");
  assert.equal(claim("app", first, true), true);
  assert.deepEqual([stored(`app-keys-${first}`), stored("app-test-keys")], ["two", null]);
  const next = await page();
  next.playerKeys("app-test-keys", () => "five");
  assert.equal(next.claim("app", first, true), true);
  const older = Object.keys(localStorage).filter((place) => place.startsWith(`app-older-${first}-`)).map(stored);
  assert.deepEqual(older.sort(), ["one", "two"], "none is gone for good");
  localStorage.setItem(`app-keys-${first}`, "two");
  // As after a crash, or in a tab that knows nothing of it yet.
  localStorage.setItem("app-test-keys", "two");
  localStorage.setItem(`app-keys-${second}`, "three");
  const tab = await page();
  tab.playerKeys("app-test-keys", () => "four");
  assert.equal(tab.claim("app", second, true), false);
  assert.deepEqual([stored(`app-keys-${first}`), stored(`app-keys-${second}`)], ["two", "three"]);
});

test("a page knows when its keys went to an account, or others took their place, while it slept", async () => {
  const [one, asleep, other] = [await page(), await page(), await page()];
  for (const { playerKeys } of [one, asleep]) playerKeys("app-test-keys", () => "one");
  assert.equal(asleep.isOutdated("app"), false);
  one.claim("app", first);
  assert.deepEqual([one.isOutdated("app"), asleep.isOutdated("app")], [false, true]);
  other.playerKeys("app-test-keys", () => "two");
  assert.equal(asleep.isOutdated("app"), true);
  other.claim("app", first, true);
  // No account has the first keys any more, and nobody may play with them still.
  assert.deepEqual([one.isOutdated("app"), other.isOutdated("app"), asleep.isOutdated("app")], [true, false, true]);
  // Then this page has the only copy.
  const guest = await page();
  guest.playerKeys("app-test-keys", () => "three");
  for (const place of Object.keys(localStorage)) localStorage.removeItem(place);
  assert.deepEqual([other.isOutdated("app"), guest.isOutdated("app")], [false, false]);
  assert.equal(guest.claim("app", second), true);
  assert.equal(stored(`app-keys-${second}`), "three");
  // Or no longer, once another tab has made new ones.
  const [left, right] = [await page(), await page()];
  left.playerKeys("app-test-keys", () => "four");
  left.saveKeys("app");
  const kept = () => Object.keys(localStorage).filter((place) => localStorage.getItem(place) === "four");
  assert.deepEqual(kept(), ["app-test-keys"], "once is enough");
  localStorage.removeItem("app-test-keys");
  right.playerKeys("app-test-keys", () => "five");
  assert.equal(left.isOutdated("app"), true);
  left.saveKeys("app");
  left.saveKeys("app");
  assert.deepEqual(kept(), ["app-older-guest-0"]);
});

test("a page goes on with the keys it began with, whatever other tabs do with them", async () => {
  const [playing, other] = [await page(), await page()];
  playing.playerKeys("app-test-keys", () => "one");
  assert.equal(other.claim("app", first), true);
  assert.equal(playing.playerKeys("app-test-keys", () => "two"), "one");
  assert.equal(stored("app-test-keys"), null, "nobody's keys are made beside them");
  // The other tab signs out, and plays as a new guest.
  (await page()).playerKeys("app-test-keys", () => "three");
  assert.equal(playing.playerKeys("app-test-keys", () => "four"), "one");
  // Where all was cleared, this page has the only copy.
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  assert.deepEqual([playing.playerKeys("app-test-keys", () => "five"), stored("app-test-keys")], ["one", "one"]);
});

test("keys that were copied to an account but not removed yet, as in a crash, go to nobody else", async () => {
  localStorage.setItem(`app-keys-${first}`, "one");
  localStorage.setItem("app-test-keys", "one");
  const { claim, playerKeys } = await page();
  assert.equal(claim("app", second), true);
  assert.equal(playerKeys("app-test-keys", () => "two"), "two");
  assert.equal(stored(`app-keys-${first}`), "one");
});

test("an app with a key of its own kind has it kept per account, too, and other keys of an app stay as they are", async () => {
  const { claim, playerKeys, keys } = await page();
  assert.equal(playerKeys("app-test-key", () => "[1]"), "[1]");
  assert.equal(claim("app", first), true);
  assert.equal(stored(`app-keys-${first}`), "[1]");
  keys("app-earner-keys");
  assert.notEqual(stored("app-earner-keys"), null);
});

test("money leaves only to whoever signed in, whatever account it came from", async () => {
  const { Account: Signed, claim } = await page();
  const { flyby, asked } = session();
  claim("app", first);
  const player = new Signed(flyby, address(1), { name: "app", start: 100n * TOKEN, spends: [] });
  await player.start(none, none, signer(second));
  assert.equal(player.account, first);
  await leave(player);
  assert.deepEqual(asked.exits, [first]);
});

test("a deposit that another account has on its way is still known after this one's has arrived", async () => {
  const { Account: Signed, claim } = await page();
  const { flyby } = session();
  claim("app", first);
  const player = new Signed(flyby, address(1), { name: "app", start: 100n * TOKEN, spends: [] });
  const place = (account: string) => `app-deposit-${100n * TOKEN}-hub-1-${account}`;
  localStorage.setItem(place(second), "signed");
  await player.start(none, none, signer(first));
  await player.balance();
  assert.deepEqual([stored(place(first)), stored(place(second))], [null, "signed"]);
});

/** Who has just signed in, on a session whose faucet has test XLM at hand unless `has` says otherwise. */
async function newcomer(has = () => true) {
  const { Account: Signed, claim } = await page();
  const made = session();
  claim("app", first);
  const gave: (number | undefined)[] = [];
  const faucet = made.flyby.faucet;
  made.flyby.faucet = async (engine, stellar, tokens, amount) => {
    await faucet(engine, stellar, tokens);
    // An older gateway knows nothing of it.
    if (!amount || !has()) return false;
    gave.push(amount);
    await new Promise((done) => setTimeout(done, 20));
    made.balances[toBase58(address(8))]! += BigInt(amount) * TOKEN;
    return true;
  };
  const open = () => new Signed(made.flyby, address(1), { name: "app", start: 100n * TOKEN, spends: [] });
  return { ...made, gave, open };
}

test("test XLM comes from the session's faucet at once, without Stellar, and leaves only to whoever signed in", async () => {
  const { asked, gave, open } = await newcomer();
  const player = open();
  const steps: number[] = [];
  await player.start((step) => steps.push(step), none, undefined, () => steps.push(-1));
  assert.deepEqual([gave, asked.deposits, steps], [[100], [], [0, 3]]);
  await leave(player);
  assert.deepEqual(asked.exits, [first]);
});

test("test money that may be on its way since before holds no gift up while Stellar says nothing, and is kept", async () => {
  const { flyby, asked, gave, open } = await newcomer();
  const player = open(), own = player["stellar"].publicKey(), place = `${player["deposits"]}-${own}`;
  const sent = new TransactionBuilder(new Stellar(own, "1"), { fee: "100", networkPassphrase: flyby.status.network.passphrase, timebounds: { minTime: 0, maxTime: 1 } })
    .addOperation(Operation.payment({ destination: own, asset: Asset.native(), amount: "1" })).build().toXdr();
  localStorage.setItem(place, sent);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("no connection"); });
  await player.start(none, none);
  assert.deepEqual([gave, asked.deposits, localStorage.getItem(place)], [[100], [], sent]);
  localStorage.removeItem(place);
  mock.restoreAll();
});

test("a faucet without XLM leaves it to Stellar, and tells so", async () => {
  const { asked, gave, open } = await newcomer(() => false);
  let far = 0;
  await open().start(none, none, undefined, () => far++);
  assert.deepEqual([gave.length, asked.deposits.length, far], [0, 1, 1]);
});

test("two tabs and a double press bring one gift, and so does a page that is opened again meanwhile", async () => {
  const { asked, gave, open } = await newcomer();
  const [tab, other] = [open(), open()];
  await Promise.all([tab.start(none, none), tab.start(none, none), other.start(none, none)]);
  assert.deepEqual([gave.length, asked.deposits.length], [1, 0]);
});

test("an account that had its starting money gets no more by itself, once it is spent", async () => {
  const { balances, gave, open } = await newcomer();
  const player = open();
  const arrival = player.arrival({} as HTMLElement);
  assert.equal(await arrival.isHere(), false);
  const ways: string[] = [];
  await arrival.bring((place, places) => ways.push(`${place} ${places[place]![0]}`));
  assert.deepEqual(ways, ["0 Flyby", "1 Your balance"]);
  balances[toBase58(address(8))] = 0n;
  assert.equal(await open().arrival({} as HTMLElement).isHere(), true);
  assert.equal(gave.length, 1);
});

test("an account whose money came another way gets none unasked either, once that is cashed out", async () => {
  const { balances, gave, open } = await newcomer();
  const engine = toBase58(address(8));
  balances[engine] = 60n * TOKEN;
  assert.equal(await open().arrival({} as HTMLElement).isHere(), true);
  await leave(open());
  balances[engine] = 0n;
  assert.equal(await open().arrival({} as HTMLElement).isHere(), true);
  assert.deepEqual(gave, []);
});

const goes = (onLine: boolean) => Object.defineProperty(navigator, "onLine", { value: onLine, writable: true, configurable: true });

test("a gift that was asked for offline is asked for again", async () => {
  const { flyby, gave, open } = await newcomer();
  const { faucet } = flyby;
  mock.method(console, "warn", () => {});
  let tries = 0;
  flyby.faucet = async () => { tries++; throw new TypeError("Failed to fetch"); };
  const isMarked = () => Object.keys(localStorage).some((key) => key.startsWith("app-xlm-coming-"));
  try {
    goes(false);
    await assert.rejects(open().start(none, none), /Failed to fetch/);
    assert.deepEqual([tries, isMarked()], [1, false]);
    goes(true);
    flyby.faucet = faucet;
    await open().start(none, none);
    assert.equal(gave.length, 1);
  } finally {
    goes(true);
  }
});

test("a gift whose answer got lost as the network went is looked for, and not asked for again", async () => {
  for (const [before, after] of [[true, false], [false, true], [true, true]]) {
    const { flyby, balances, open } = await newcomer();
      mock.method(console, "warn", () => {});
    let tries = 0;
    goes(before!);
    flyby.faucet = async (_, __, ___, amount) => {
      if (!amount) return false;
      tries++;
      goes(after!);
      setTimeout(() => { balances[toBase58(address(8))]! += 100n * TOKEN; }, 60);
      throw new TypeError("Failed to fetch");
    };
    await open().start(none, none);
    goes(true);
    assert.equal(tries, 1);
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  }
});

test("work that waits its turn gives what it did, and nothing if it was not to wait", { skip: !navigator.locks }, async () => {
  const { inTurn } = await page();
  let end = (_: string) => {};
  const first = inTurn("app", () => new Promise<string>((done) => { end = done; }));
  const [second, third] = [inTurn("app", async () => "second"), inTurn("app", async () => "third", true)];
  assert.equal(await third, undefined);
  end("first");
  assert.deepEqual([await first, await second], ["first", "second"]);
  assert.equal(await inTurn("app", async () => "free", true), "free");
  await assert.rejects(inTurn("app", async () => { throw new Error("Refused"); }), /Refused/);
  assert.equal(await inTurn("app", async () => "next"), "next", "a failure holds nobody up");
});

test("a page without https, where a browser has no locks, still gets its money, and once", async (t) => {
  const { asked, gave, open } = await newcomer();
  const locks = Object.getOwnPropertyDescriptor(Navigator.prototype, "locks")!;
  Object.defineProperty(Navigator.prototype, "locks", { value: undefined, configurable: true });
  t.after(() => Object.defineProperty(Navigator.prototype, "locks", locks));
  const player = open();
  await Promise.all([player.start(none, none), player.start(none, none)]);
  assert.deepEqual([gave.length, asked.deposits.length], [1, 0]);
});

test("a call that cannot wait goes beside a cash-out without an answer, and any other after it", async () => {
  const { flyby, balances } = session();
  balances[toBase58(address(8))] = TOKEN;
  const sent: string[] = [];
  let answer = () => {};
  flyby.wallet = () => ({ account: { address: address(2) }, executeAndWait: async ({ invocation }: { invocation: unknown }) => {
    if (typeof invocation === "string") sent.push(invocation);
    else await new Promise<void>((done) => (answer = done));
    return { receipt: { success: true, events: [], blockHeight: 1n } };
  } }) as never;
  const player = new Player(flyby) as Player & { call(what: string): Promise<void>; callNow(what: string): Promise<void> };
  const leaving = player.payOut(player.account, address(8), TOKEN, async () => {});
  const later = player.call("later");
  await player.callNow("now");
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(sent, ["now"]);
  answer();
  await Promise.all([leaving, later]);
  assert.deepEqual(sent, ["now", "later"]);
});
