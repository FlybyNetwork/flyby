// Sealed bids on real chains: far more bidders at once than blocks in that moment, as a lot takes one bid a block.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer } from "@thruputchain/client";
import { bytes32, clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import { Auction } from "../../apps/auction/src/auction.ts";
import { everyone, LEAST } from "../../apps/auction/src/bidder.ts";
import { sealOf } from "../../apps/auction/src/seal.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "./whole.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
/** As many as a lot takes. */
const BIDDERS = 150;
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9690, blockMs: 10, report: () => {}, onError: console.error });
});
after(async () => {
  await session?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("150 people who bid at once all get in", async (t) => {
  const { client } = session;
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_auction") });
  const home = (await made.signAndSend()).result;
  const { initialize, sale: saleOf, bidders, bid } = Auction.v0_1;
  const app = await deploy(session.wallet, engineCode("auction"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: xlm } }));
  await (await home.set_session({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();

  const people = Array.from({ length: BIDDERS }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
  for (let i = 0; i < BIDDERS; i += 10) {
    await Promise.all(people.slice(i, i + 10).map(async (one) => {
      await fund(session.wallet, one.account.address, 20n * TOKEN);
      assert.equal(await session.giveXlm(one.account.address, 2n * LEAST), true);
      await run(one, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: LEAST }));
    }));
  }

  await (await home.open({ seller: owner.publicKey(), title: "A crowd", top: LEAST, time_ms: 40_000 })).signAndSend();
  const at = { client, address: app };
  let sale: Awaited<ReturnType<typeof saleOf.view>>["value"] | undefined;
  let auction = 0n;
  for (const end = Date.now() + 90_000; !sale; await sleep(50)) {
    auction = (await home.lot({ id: 0n })).result.unwrap().auction;
    sale = (await whole(() => saleOf.view({ ...at, args: { auction } }))).value;
    assert.ok(Date.now() < end, "the lot never came");
  }
  const secret = { amount: LEAST, salt: new Uint8Array(randomBytes(32)) };
  const seals = await Promise.all(people.map(({ account }) => sealOf(auction, account.address, secret)));
  await sleep(Number(sale.ends / 1_000_000n) - 15_000 - Date.now());

  const from = performance.now();
  const took: number[] = [];
  const why = await Promise.all(people.map((one, i) =>
    run(one, bid.invocation(app, gas(), { auction, seal: bytes32(seals[i]!), copy: new Uint8Array(), buyer: toEngine(owner.publicKey()) }), bid)
      .then(() => void took.push(performance.now() - from), (e: Error) => e.message)));
  const all = await whole(() => everyone((page) => bidders.view({ ...at, args: { auction, page } })));
  took.sort((a, b) => a - b);
  t.diagnostic(`${took.length} of ${BIDDERS} heard that they are in, half of them within ${Math.round(took[took.length >> 1]!)} ms, the last after ${Math.round(took.at(-1)!)}, and ${took.filter((ms) => ms > 8000).length} after a page stops waiting. ${all.length} are in. ${[...new Set(why.filter(Boolean))].join(" | ")}`);
  assert.deepEqual([took.length, all.length, new Set(all.map(String)).size], [BIDDERS, BIDDERS, BIDDERS]);
});
