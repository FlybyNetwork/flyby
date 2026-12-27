import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Operation, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { reopen, TEST, testAccount } from "./wallet.ts";

test("the test account signs with the key that this browser keeps, also on another page", async () => {
  const address = testAccount().publicKey();
  const networkPassphrase = "Standalone Network ; February 2017";
  const tx = new TransactionBuilder(new Account(address, "1"), { fee: "100", networkPassphrase })
    .addOperation(Operation.payment({ destination: address, asset: Asset.native(), amount: "1" })).setTimeout(60).build();
  const { signedTxXdr } = await reopen(TEST, address).signTransaction(tx.toXdr(), { networkPassphrase, address });
  const [signature] = (TransactionBuilder.fromXdr(signedTxXdr, networkPassphrase) as Transaction).signatures;
  assert(Keypair.fromPublicKey(address).verify(tx.hash(), signature!.signature));
  assert.equal(testAccount().publicKey(), address);
  assert.deepEqual(Object.keys(localStorage), [TEST]);
});
