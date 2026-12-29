// The single offer's prices on real chains: deployed as its page does, lent, changed, committed and home again, with trades on Stellar
// in between. Needs a local Stellar network; see NETWORKS.local in the SDK. It takes about a minute.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { clientOptions, friendbot, NETWORKS, openFlyby, openRpc } from "@flyby/sdk";
import { Client as Offer } from "@flyby/sdk/bindings/stellar/offer/index.js";
import { Address, BASE_FEE, Keypair, nativeToScVal, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { Trip } from "../../apps/offer/src/trip.ts";

const net = NETWORKS.local;
const root = join(import.meta.dirname, "../..");
const URL = "http://127.0.0.1:9644";

/** Sends XLM to a contract, for which Stellar has no payment. */
async function give(token: string, from: Keypair, to: string, amount: bigint) {
  const rpc = openRpc(net);
  const args = [new Address(from.publicKey()).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: "i128" })];
  const tx = new TransactionBuilder(await rpc.getAccount(from.publicKey()), { fee: BASE_FEE, networkPassphrase: net.passphrase })
    .addOperation(Operation.invokeContractFunction({ contract: token, function: "transfer", args })).setTimeout(60).build();
  const ready = await rpc.prepareTransaction(tx);
  ready.sign(from);
  assert.equal((await rpc.pollTransaction((await rpc.sendTransaction(ready)).hash, { attempts: 60 })).status, "SUCCESS");
}

test("trades on Stellar go by the committed price, and never under the seller's floor", { timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-")), out = join(dir, "app.json");
  const gateway = spawn("node", [join(root, "gateway/src/main.ts"), "--dir", dir, "--port", "9644"], { stdio: ["ignore", "ignore", "inherit"] });
  const gone = new Promise((done) => gateway.once("exit", done));
  t.after(async () => {
    gateway.kill();
    await gone;
    rmSync(dir, { recursive: true, force: true });
  });
  while (!(await openFlyby(URL).catch(() => undefined))) {
    assert.equal(gateway.exitCode, null, "the gateway stopped");
    await sleep(100);
  }
  await promisify(execFile)("node", ["deploy.ts", "--gateway", URL, "--dir", join(dir, "app"), "--out", out], { cwd: join(root, "apps/offer") });
  const contracts = JSON.parse(readFileSync(out, "utf8"));
  const [seller, buyer] = [Keypair.random(), Keypair.random()];
  await Promise.all([seller, buyer].map((who) => friendbot(net, who.publicKey())));

  const flyby = await openFlyby(URL, { expect: contracts });
  const xlm = flyby.status.tokens.find(({ symbol }) => symbol === "XLM")!.stellar;
  const home = (who: Keypair) => new Offer({ ...clientOptions(net, who), contractId: contracts.home });
  // XLM for XLM, so that nobody needs a trustline.
  await (await home(seller).create({ seller: seller.publicKey(), sell_token: xlm, buy_token: xlm, sell_price: 1000, buy_price: 250 })).signAndSend();
  await give(xlm, seller, contracts.home, 1_000_0000000n);
  /** Buys for 10 XLM, and says how many come. */
  const buy = async () => {
    const at = home(buyer);
    const price = (await at.get_offer()).result;
    const least = (10_0000000n * BigInt(price.sell_price)) / BigInt(price.buy_price || 1);
    void (await (await at.trade({ buyer: buyer.publicKey(), buy_token_amount: 10_0000000n, min_sell_token_amount: least })).signAndSend()).result;
    return Number(least) / 1e7;
  };

  const trip = new Trip(flyby, contracts, seller, crypto.getRandomValues(new Uint8Array(32)));
  assert.equal(await trip.prepare(), true);
  await trip.lend();
  assert.equal(await buy(), 40);

  await trip.change({ sell_price: 1000n, buy_price: 500n });
  assert.equal(await buy(), 40);
  await trip.commit();
  assert.equal(await buy(), 20);

  // Whoever has the session's key can commit this.
  await trip.change({ sell_price: 1000n, buy_price: 1n });
  await trip.commit();
  assert.equal((await trip.there()).sell_price, 0);
  await assert.rejects(buy());

  await trip.change({ sell_price: 1000n, buy_price: 400n });
  await trip.commit();
  assert.equal(await buy(), 25);
  await trip.change({ sell_price: 1000n, buy_price: 200n });
  await trip.bringHome();
  assert.equal(trip.delegation, undefined);
  assert.equal(await buy(), 50);
});
