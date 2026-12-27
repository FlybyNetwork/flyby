import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { addressOf, engineAddress, type Flyby, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { Account, TooLittle } from "./account.ts";
import { address, localStorage, session, signer } from "./pretend.ts";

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
