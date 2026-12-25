import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { Account, Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import { address, session } from "../../pretend.ts";
import { Earner } from "./earner.ts";

test("pay that went to the page's own account can be moved out of it", async () => {
  const earner = new Earner(session({ balance: 105n * TOKEN + 3n, numSubEntries: 0 }).flyby, address(1));
  const sent: Transaction[] = [];
  mock.method(rpc.Server.prototype, "getAccount", async (id: string) => new Account(id, "7"));
  mock.method(rpc.Server.prototype, "getLatestLedger", async () => ({ closeTime: Math.floor(Date.now() / 1000) + 600 }));
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] }));
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: sent.length ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: 0 }));
  mock.method(rpc.Server.prototype, "sendTransaction", async (tx: Transaction) => (sent.push(tx), { status: "PENDING" }));
  const to = Keypair.random().publicKey();
  assert.equal(await earner.sendOn(to), 103n * TOKEN + 3n);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.source, earner.account);
  assert(Number(sent[0]!.timeBounds!.maxTime) > Date.now() / 1000 + 600, "it lasts by the ledgers' clock");
  assert(Keypair.fromPublicKey(earner.account).verify(sent[0]!.hash(), sent[0]!.signatures[0]!.signature));
  const [payment] = sent[0]!.operations;
  assert(payment!.type === "payment" && payment!.destination === to && payment!.asset.isNative());
  assert.equal(payment!.amount, "103.0000003");
  await assert.rejects(earner.sendOn("GABC"), /starts with G/);
});

test("an empty account sends nothing", async () => {
  const earner = new Earner(session({ balance: 2n * TOKEN, numSubEntries: 0 }).flyby, address(1));
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] }));
  await assert.rejects(earner.sendOn(Keypair.random().publicKey()), /nothing to send/);
});
