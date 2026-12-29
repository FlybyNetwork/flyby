import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { addressOf, engineAddress, type Flyby, NoAnswer, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { Account, TooLittle } from "./account.ts";
import { Told } from "./money.ts";
import { address, localStorage, session, signer } from "./pretend.ts";
import { isSure } from "./why.ts";

const none = () => {};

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
  flyby.deposit = deposit;
  await player.start(none, none);
  await player.cashOut(player.account);
  assert.deepEqual(asked.exits, [wallet]);
  // It may still land, until it is too old for Stellar.
  await player.start(none, none);
  assert.equal(player.account, wallet);
  await player.cashOut(player.account);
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
  await tab.cashOut(tab.account);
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
  assert.equal(await reopened.cashOut(reopened.account), 100n * TOKEN);

  // Chosen while the cash-out waits its turn, so too late for that one.
  await player.start(none, none, signer(mine));
  const leaving = player.cashOut(player.account);
  await player.start(none, none, signer(other));
  await leaving;
  await player.start(none, none);
  await player.cashOut(player.account);
  // Only now is no one else's money in play.
  await player.start(none, none);
  await player.cashOut(player.account);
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
  await player.cashOut(player.account);
  assert.deepEqual(asked, { deposits: [wallet], exits: [wallet], funded: [undefined, undefined] });
});

test("money from a passkey's account goes back there, never to the account that paid the fee", async () => {
  const { flyby, asked } = session();
  mock.method(rpc.Server.prototype, "getAccount", async () => { throw new Error("not found"); });
  const from = { address: `C${"A".repeat(55)}`, payer: Keypair.random(), approve: async () => {} };
  await new Player(flyby).start(none, none, from);
  const reopened = new Player(flyby);
  await reopened.cashOut(reopened.account);
  assert.deepEqual(asked, { deposits: [from.address], exits: [from.address], funded: [undefined] });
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

test("a deposit that lands after another account was chosen is not taken for the next one", async () => {
  const { flyby } = session();
  const player = new Player(flyby);
  const earlier = `app-deposit-1000000000-hub-1-${Keypair.random().publicKey()}`;
  localStorage.setItem(earlier, "signed");
  await player.start(none, none);
  await player.balance();
  assert.equal(localStorage.getItem(earlier), null);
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

test("the first account that signs in takes over the keys nobody had, and the page goes on with them", async () => {
  const { claim, playerKeys } = await page();
  const text = playerKeys("app-test-keys", () => "one");
  assert.equal(claim("app", first), true);
  assert.equal(stored(`app-keys-${first}`), text);
  assert.equal(stored("app-test-keys"), null);
  assert.equal(playerKeys("app-test-keys", () => "another"), text);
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
  await assert.rejects(player.cashOut(second), /only to/);
  assert.deepEqual(asked.exits, []);
  await player.cashOut(player.account);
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
  await assert.rejects(player.cashOut(second), /only to/);
  await player.cashOut(player.account);
  assert.deepEqual(asked.exits, [first]);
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
  await open().cashOut(first);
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
  flyby.wallet = () => ({ account: { address: address(2) }, executeAndWait: async ({ invocation }: { invocation: string }) => (sent.push(invocation), { receipt: { success: true, events: [], blockHeight: 1n } }) }) as never;
  let answer = () => {};
  flyby.withdraw = () => new Promise((done) => { answer = () => done({ receipt: { blockHeight: 1n } } as never); });
  const player = new Player(flyby) as unknown as { account: string; cashOut(to: string): Promise<bigint>; call(what: string): Promise<void>; callNow(what: string): Promise<void> };
  const leaving = player.cashOut(player.account);
  const later = player.call("later");
  await player.callNow("now");
  assert.deepEqual(sent, ["now"]);
  answer();
  await Promise.all([leaving, later]);
  assert.deepEqual(sent, ["now", "later"]);
});

/** What the SDK throws if a contract said no. */
const refused = () => Object.assign(new Error("Transaction failed (abort)"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });

test("a cash-out that something else got ahead of sends what is left, once", async () => {
  const { flyby, asked, balances } = session(), coin = toBase58(address(8)), player = new Player(flyby), tried: bigint[] = [];
  await player.start(none, none);
  const { withdraw } = flyby;
  flyby.withdraw = async (wallet, token, to, amount) => {
    tried.push(amount);
    // A bet of another tab lands after the balance was read.
    if (tried.length === 1) balances[coin]! -= 5n * TOKEN;
    if (amount > balances[coin]!) throw refused();
    return withdraw(wallet, token, to, amount);
  };
  assert.equal(await player.cashOut(player.account), 95n * TOKEN);
  assert.deepEqual([tried, asked.exits.length, balances[coin]], [[100n * TOKEN, 95n * TOKEN], 1, 0n]);
});

test("a cash-out is sent again only after a refusal, and only if there is less than before", async () => {
  const { flyby, balances } = session(), coin = toBase58(address(8)), player = new Player(flyby);
  await player.start(none, none);
  let tries = 0, why: Error = refused(), takes = 0n;
  flyby.withdraw = async () => {
    tries++;
    balances[coin]! -= takes;
    throw why;
  };
  await assert.rejects(player.cashOut(player.account), (e) => e instanceof Told && isSure(e) && /refused the cash-out, so nothing was sent/.test(e.message));
  assert.equal(tries, 1, "the same again would be refused again");
  [tries, takes] = [0, TOKEN];
  await assert.rejects(player.cashOut(player.account), Told);
  assert.equal(tries, 2, "and not for ever");
  // It may have landed, and a second one would send what came in since.
  [tries, why] = [0, new NoAnswer("lost")];
  await assert.rejects(player.cashOut(player.account), NoAnswer);
  assert.equal(tries, 1);
});

test("a cash-out of nothing is not sent, and says so", async () => {
  const { flyby, asked, balances } = session(), player = new Player(flyby);
  await player.start(none, none);
  balances[toBase58(address(8))] = 0n;
  await assert.rejects(player.cashOut(player.account), (e) => e instanceof Told && e.message === "There is nothing left to cash out.");
  assert.deepEqual(asked.exits, []);
});
