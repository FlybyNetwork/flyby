import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mock, test } from "node:test";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { friendbot, NETWORKS, openRpc } from "@flyby/sdk";

/** A Stellar server that refuses the first `times` questions with `code`. */
async function refusing(t: { after: (f: () => void) => void }, code: number, times: number) {
  let asked = 0;
  const http = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const { id } = JSON.parse(body);
    const answer = ++asked <= times ? { error: { code, message: "no" } } : { result: { latestLedger: 7, error: "reached", events: [] } };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
  });
  await new Promise<void>((ready) => http.listen(0, "127.0.0.1", ready));
  t.after(() => void (http.closeAllConnections(), http.close()));
  const server = openRpc({ rpcUrl: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, passphrase: Networks.TESTNET, friendbot: "" });
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.uploadContractWasm({ wasm: new Uint8Array(8) }))
    .setTimeout(60)
    .build();
  return { ask: () => server.simulateTransaction(tx), asked: () => asked };
}

test("a dry run that a busy Stellar server puts off is asked again, and one that it refuses is not", async (t) => {
  const busy = await refusing(t, -32004, 2);
  assert.equal((await busy.ask() as { error?: string }).error, "reached");
  assert.equal(busy.asked(), 3);
  const wrong = await refusing(t, -32602, 2);
  await assert.rejects(wrong.ask(), { code: -32602 });
  assert.equal(wrong.asked(), 1);
});

test("a dry run that stays put off fails after five tries", async (t) => {
  const busy = await refusing(t, -32004, Infinity);
  await assert.rejects(busy.ask(), { code: -32004 });
  assert.equal(busy.asked(), 5);
});

test("a friendbot that says nothing is not waited for without end", { timeout: 10_000 }, async (t) => {
  const http = createServer(() => {});
  await new Promise<void>((ready) => http.listen(0, "127.0.0.1", ready));
  t.after(() => void (http.closeAllConnections(), http.close()));
  const real = AbortSignal.timeout;
  mock.method(AbortSignal, "timeout", () => real.call(AbortSignal, 50));
  t.after(() => mock.restoreAll());
  const net = { ...NETWORKS.local, friendbot: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
  await assert.rejects(friendbot(net, Keypair.random().publicKey()), { name: "TimeoutError" });
});
