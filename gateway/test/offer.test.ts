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
import { openFlyby, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { Trip } from "../../apps/offer/src/trip.ts";

const root = join(import.meta.dirname, "../..");
const URL = "http://127.0.0.1:9644";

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
  const flyby = await openFlyby(URL, { expect: contracts });
  const [trip, buyer] = [0, 1].map(() => new Trip(flyby, contracts, Keypair.random(), crypto.getRandomValues(new Uint8Array(32)))) as [Trip, Trip];
  await trip.prepare();
  await buyer.prepare();
  const offer = await trip.there();
  assert.deepEqual([trip, buyer].map((one) => one.isMine(offer)), [true, false]);
  /** Buys for 10 TESTUSD, and says how many XLM come. */
  const buy = async () => Number(await buyer.buy(10n * TOKEN)) / Number(TOKEN);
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
  assert.equal(await buy(), 50);

  await trip.lend();
  await trip.change({ sell_price: 1000n, buy_price: 1n });
  await trip.bringHome();
  await assert.rejects(trip.lend(), "without a price that the seller has set");
  await trip.setPrice();
  assert.equal(await buy(), 40);
});
