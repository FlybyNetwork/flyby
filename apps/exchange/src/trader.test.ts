import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, session, signer } from "../../pretend.ts";
import { Exchange } from "./exchange.ts";
import { Trader } from "./trader.ts";

const none = () => {};
const offers = (asks: object[]) =>
  mock.method(Exchange.v0_1.orders, "view", async () => ({ value: { bids: [], asks }, stateBlockHeight: 1n }) as never);
const [XLM, DOLLAR] = [toBase58(address(8)), toBase58(address(9))];

test("a wallet's XLM goes back to the wallet, even if it was all dollars when test money was chosen", async () => {
  const { flyby, asked, balances } = session();
  offers([]);
  const wallet = Keypair.random().publicKey();
  const trader = new Trader(flyby, address(1));
  await trader.start(none, none, signer(wallet));
  [balances[XLM], balances[DOLLAR]] = [0n, 200n * TOKEN];
  await trader.start(none, none);
  [balances[XLM], balances[DOLLAR]] = [2000n * TOKEN, 0n];
  await trader.cashOut(trader.account);
  assert.deepEqual(asked.exits, [wallet]);
  // Nothing of the wallet's is left, so the choice counts now.
  await trader.start(none, none);
  assert.notEqual(trader.account, wallet);
});

test("a wallet's XLM goes back to the wallet when all of it was on offer when test money was chosen", async () => {
  const { flyby, asked, balances } = session();
  const wallet = Keypair.random().publicKey();
  const trader = new Trader(flyby, address(1));
  await trader.start(none, none, signer(wallet));
  offers([{ id: 1n }]);
  balances[XLM] = 0n;
  await trader.start(none, none);
  await trader.cashOut(trader.account);
  assert.deepEqual(asked.exits, [wallet]);
});
