// What a wallet's owner signs for a session key. The contract writes the same text: engine/keys/tests/keys.rs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { keyMessage, signKey } from "@flyby/sdk";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const terms = { app: address(1), key: address(2), place: "operator 1 of CHUB", issued: 1_798_103_100, ends: 1_835_395_199 };

test("the owner reads what the contract checks", () => {
  assert.equal(
    keyMessage(terms),
    "Let a key in this page act for me.\n\n" +
      "App: 4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi\n" +
      "Key: 8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR\n" +
      "Session: operator 1 of CHUB\n" +
      "Signed: 2026-12-24 09:05:00 UTC\n" +
      "Until: 2028-02-28 23:59:59 UTC",
  );
});

test("a wallet's answer and a key's own signature are the same thing", async () => {
  const owner = Keypair.random();
  const wallet = {
    address: owner.publicKey(),
    signMessage: async (text: string) => ({ signedMessage: Buffer.from(owner.signMessage(text)).toString("base64") }),
  };
  const [own, theirs] = await Promise.all([signKey(owner, terms), signKey(wallet, terms)]);
  assert.deepEqual(theirs, own);
  assert(owner.verifyMessage(keyMessage(terms), own.signature));
  assert.deepEqual(own.pass.account, owner.rawPublicKey());
});
