import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { StellarNetwork, StellarSigner } from "@flyby/sdk";
import { Account, Asset, contract, Keypair, rpc, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { trust } from "./trust.ts";

const net: StellarNetwork = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "http://127.0.0.1:1/friendbot" };
const asset = new Asset("TESTUSD", Keypair.random().publicKey());
const token = asset.contractId(net.passphrase);

/** Stellar as far as `trust` sees it. */
function stellar({ exists = true, trusts = false, name = `TESTUSD:${asset.getIssuer()}` } = {}) {
  const seen = { made: 0, sent: 0, asked: 0 };
  const now = () => Math.floor(Date.now() / 1000);
  mock.method(contract.AssembledTransaction, "build", async () => ({ result: name }));
  mock.method(globalThis, "fetch", async () => {
    seen.made++;
    exists = true;
    return { ok: true };
  });
  mock.method(rpc.Server.prototype, "getAccount", async (address: string) => {
    if (!exists) throw new Error("Account not found");
    return new Account(address, "1");
  });
  mock.method(rpc.Server.prototype, "getAccountEntry", async () => ({ balance: 10n ** 11n }));
  mock.method(rpc.Server.prototype, "getLatestLedger", async () => ({ closeTime: String(now()) }));
  mock.method(rpc.Server.prototype, "getTrustline", async () => {
    if (!trusts) throw new Error("Trustline for TESTUSD not found");
    return {};
  });
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: trusts ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: now() }));
  mock.method(rpc.Server.prototype, "sendTransaction", async () => {
    seen.sent++;
    trusts = true;
    return { status: "PENDING" };
  });
  return seen;
}

function wallet(seen: { asked: number }, key = Keypair.random(), signs = key): StellarSigner {
  return {
    address: key.publicKey(),
    signTransaction: async (xdr) => {
      seen.asked++;
      const tx = TransactionBuilder.fromXdr(xdr, net.passphrase) as Transaction;
      tx.sign(signs);
      return { signedTxXdr: tx.toXdr() };
    },
  };
}

test("a new account is made and approves its trustline once, and never again", async () => {
  const seen = stellar({ exists: false });
  const owner = wallet(seen);
  let told = 0;
  await trust(net, owner, token, () => told++);
  await trust(net, owner, token, () => told++);
  assert.deepEqual([seen, told], [{ made: 1, sent: 1, asked: 1 }, 1]);
  assert.deepEqual(Object.keys(localStorage), []);
});

test("a trustline approved before a reload goes on without asking again", async () => {
  const seen = stellar();
  const owner = wallet(seen);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("the page was closed"); }, { times: 1 });
  await assert.rejects(trust(net, owner, token), /page was closed/);
  await trust(net, owner, token);
  assert.deepEqual(seen, { made: 0, sent: 1, asked: 1 });
});

test("nothing is sent when another account signed, or when the token is not what its name says", async () => {
  let seen = stellar();
  await assert.rejects(trust(net, wallet(seen, Keypair.random(), Keypair.random()), token), /did not sign this transaction/);
  assert.equal(seen.sent, 0);
  assert.deepEqual(Object.keys(localStorage), []);
  seen = stellar({ name: `TESTUSD:${Keypair.random().publicKey()}` });
  await assert.rejects(trust(net, wallet(seen), token), /is not the asset/);
  assert.equal(seen.asked, 0);
});
