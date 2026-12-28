// Sealed bids on real chains: far more bidders at once than blocks in that moment, as a lot takes one bid a block, and opens one a
// block for its pages.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { bytes32, type Flyby, clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import { Auction } from "../../apps/auction/src/auction.ts";
import { everyone, LEAST } from "../../apps/auction/src/bidder.ts";
import { copyFor, sealOf } from "../../apps/auction/src/seal.ts";
import { startOpener } from "../../apps/auction/house/opener.ts";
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

test("150 people who bid at once all get in, and their bids open by themselves or by their pages", async (t) => {
  const { client } = session;
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_auction") });
  const home = (await made.signAndSend()).result;
  const { initialize, sale: saleOf, bidders, bid, open, reader } = Auction.v0_1;
  const app = await deploy(session.wallet, engineCode("auction"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: xlm } }));
  await (await home.set_session({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();

  const people = Array.from({ length: BIDDERS }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
  for (let i = 0; i < BIDDERS; i += 10) {
    await Promise.all(people.slice(i, i + 10).map(async (one) => {
      await fund(session.wallet, one.account.address, 20n * TOKEN);
      assert.equal(await session.giveXlm(one.account.address, 4n * LEAST), true);
      await run(one, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: 2n * LEAST }));
    }));
  }

  const at = { client, address: app };
  const balance = async (addr: typeof app) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: xlm, args: { addr } }))).value;
  const balances = () => Promise.all(people.map(({ account }) => balance(account.address)));

  /** A lot with a bid of everyone, all sent in the same moment, 15 seconds before its end. */
  async function crowd(id: bigint) {
    const before = await balances();
    await (await home.open({ seller: owner.publicKey(), title: "A crowd", top: LEAST, time_ms: 40_000 })).signAndSend();
    let sale: Awaited<ReturnType<typeof saleOf.view>>["value"] | undefined;
    let auction = 0n;
    for (const end = Date.now() + 90_000; !sale; await sleep(50)) {
      auction = (await home.lot({ id })).result.unwrap().auction;
      sale = (await whole(() => saleOf.view({ ...at, args: { auction } }))).value;
      assert.ok(Date.now() < end, "the lot never came");
    }
    const key = (await whole(() => reader.view({ ...at, args: undefined }))).value?.key;
    const secrets = people.map((_, i) => ({ amount: LEAST / 2n + BigInt(i), salt: new Uint8Array(randomBytes(32)) }));
    const seals = await Promise.all(people.map(({ account }, i) => sealOf(auction, account.address, secrets[i]!)));
    await sleep(Number(sale.ends / 1_000_000n) - 15_000 - Date.now());

    const from = performance.now();
    const took: number[] = [];
    const why = await Promise.all(people.map((one, i) => {
      const copy = key ? copyFor(key, secrets[i]!) : new Uint8Array();
      return run(one, bid.invocation(app, gas(), { auction, seal: bytes32(seals[i]!), copy, buyer: toEngine(owner.publicKey()) }), bid, 8000)
        .then(() => void took.push(performance.now() - from), (e: Error) => e.message);
    }));
    const all = await whole(() => everyone((page) => bidders.view({ ...at, args: { auction, page } })));
    const within = [1, 2, 3, 5].map((s) => `${took.filter((ms) => ms <= s * 1000).length} within ${s} s`).join(", ");
    t.diagnostic(`${took.length} of ${BIDDERS} heard that they are in: ${within}, the last after ${Math.round(Math.max(...took))} ms. ${all.length} are in. ${[...new Set(why.filter(Boolean))].join(" | ")}`);
    assert.deepEqual([took.length, all.length, new Set(all.map(String)).size], [BIDDERS, BIDDERS, BIDDERS]);
    return { auction, sale, secrets, before };
  }

  /** Whoever bid the most pays that, and everyone else has all of theirs back. */
  async function settled({ auction, secrets, before }: Awaited<ReturnType<typeof crowd>>) {
    let end;
    for (const until = Date.now() + 30_000; !(end = (await whole(() => saleOf.view({ ...at, args: { auction } }))).value!).over; await sleep(100)) {
      assert.ok(Date.now() < until, "it never ended");
    }
    const most = secrets.at(-1)!.amount;
    assert.deepEqual([end.best?.amount, String(end.best?.bidder)], [most, String(people.at(-1)!.account.address)]);
    const now = await balances();
    assert.deepEqual(now.map((left, i) => before[i]! - left), people.map((_, i) => (i === BIDDERS - 1 ? most : 0n)));
    assert.equal(await balance(app), 0n);
  }

  const lot = await crowd(0n);
  const { auction, sale, secrets } = lot;
  // What opens them stopped just before the end, so the pages wait for it first. Each goes on as in `tend` of its Bidder.
  const [ends, closes] = [sale.ends, sale.closes].map((then) => Number(then / 1_000_000n)) as [number, number];
  await sleep(ends + 3000 - Date.now());
  const opened: number[] = [];
  let tries = 0;
  await Promise.all(people.map(async (one, i) => {
    const { amount, salt } = secrets[i]!;
    for (let left; (left = closes - Date.now()) > 0; await sleep(250 + Math.random() * 500)) {
      tries++;
      const call = open.invocation(app, gas(), { auction, bidder: one.account.address, amount, salt: bytes32(salt) });
      if (await run(one, call, open, Math.min(8000, left)).then(() => true, () => false)) return void opened.push(Date.now() - ends);
    }
  }));
  opened.sort((a, b) => a - b);
  t.diagnostic(`${opened.length} of ${BIDDERS} bids were opened by their pages in ${tries} tries, half of them ${opened[opened.length >> 1]} ms after the end and the last after ${opened.at(-1)}`);
  assert.equal(opened.length, BIDDERS);
  await settled(lot);

  const told: { kind?: string; bids?: number; unread?: number }[] = [];
  const stop = await startOpener({ client, follow: () => () => {} } as unknown as Flyby, toBase58(app), session.wallet, join(dir, "opener.json"), (event) => told.push(event));
  try {
    for (const until = Date.now() + 30_000; !(await whole(() => reader.view({ ...at, args: undefined }))).value; await sleep(100)) {
      assert.ok(Date.now() < until, "the opener never signed");
    }
    await settled(await crowd(1n));
  } finally {
    stop();
  }
  assert.deepEqual(told.filter(({ kind }) => kind === "opened").map(({ bids, unread }) => [bids, unread]), [[75, 0], [75, 0]]);
});
