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
import { bytes32, type Flyby, clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, run, standIn, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import "../../apps/pretend.ts";
import { Auction } from "../../apps/auction/src/auction.ts";
import { Bidder, everyone, heldUntil, LEAST } from "../../apps/auction/src/bidder.ts";
import { copyFor, sealOf } from "../../apps/auction/src/seal.ts";
import { startOpener } from "../../apps/auction/house/opener.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { counted } from "./counted.ts";
import { shows, steady } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
/** As many as a lot takes. */
const BIDDERS = 150;
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9687, blockMs: 10, report: () => {}, onError: console.error });
});
after(async () => {
  await session?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("150 people who bid at once all get in, and their bids open by themselves or by their pages", async (t) => {
  const client = steady(session.client);
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_auction") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const { initialize, sale: saleOf, bidders, bid, open, reader } = Auction.v0_1;
  const app = await deploy(session.wallet, engineCode("auction"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: xlm } }));
  await (await home.set_session({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();

  const people = Array.from({ length: BIDDERS }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
  for (let i = 0; i < BIDDERS; i += 10) {
    await Promise.all(people.slice(i, i + 10).map(async (one) => {
      await fund(session.wallet, one.account.address, 20n * TOKEN);
      assert.equal(await session.giveXlm(one.account.address, 4n * LEAST), true);
      await run(one, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: 3n * LEAST }));
    }));
  }

  const at = { client, address: app };
  const balance = async (addr: typeof app) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: xlm, args: { addr } }))).value;
  const balances = () => Promise.all(people.map(({ account }) => balance(account.address)));

  /** A lot with a bid of everyone, all sent in the same moment. Our program cannot read the first `unread` of them. If the seller
   * calls it off, that reaches the session while they come in. */
  async function crowd(id: bigint, unread = 0, isOff = false) {
    const before = await balances();
    await (await home.open({ seller: owner.publicKey(), title: "A crowd", least: LEAST / 2n, top: LEAST, time_ms: 60_000 })).signAndSend();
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

    const from = performance.now();
    // Stellar takes a second or more for it.
    const cancelled = isOff && home.cancel({ id }).then((call) => call.signAndSend()).then(({ result }) => result.unwrap());
    const took: number[] = [];
    const why = new Set<string>();
    await Promise.all(people.map(async (one, i) => {
      const copy = !key ? new Uint8Array() : i < unread ? new Uint8Array(96) : copyFor(key, secrets[i]!);
      const call = bid.invocation(app, gas(), { auction, seal: bytes32(seals[i]!), copy, buyer: toEngine(owner.publicKey()) });
      // A slow machine takes longer than a page waits, and then a call that got no answer may be in.
      for (let said = ""; !/AlreadyBid|NotHere/.test(said) && Date.now() < Number(sale!.ends / 1_000_000n); why.add(said)) {
        said = await run(one, call, bid, 8000).then(() => "", (e: Error) => e.message);
        if (!said) return void took.push(performance.now() - from);
      }
    }));
    const read = () => whole(() => everyone((page) => bidders.view({ ...at, args: { auction, page } })));
    if (!isOff) await shows(async () => (await read()).length, BIDDERS);
    const all = await read();
    const within = [1, 2, 3, 5].map((s) => `${took.filter((ms) => ms <= s * 1000).length} within ${s} s`).join(", ");
    t.diagnostic(`${took.length} of ${BIDDERS} heard that they are in: ${within}, the last after ${Math.round(Math.max(...took))} ms. ${all.length} are in. ${[...why].join(" | ")}`);
    await cancelled;
    if (isOff) assert.ok(all.length, "it was called off before the first bid");
    else assert.equal(new Set(all.map(String)).size, BIDDERS);
    return { auction, sale, secrets, before, unread };
  }

  const status = { ...session, hub: session.hub.options.contractId, network: net, tokens: [{ symbol: "XLM", engine: toBase58(xlm) }] };
  const pageOf = (one: typeof people[0] | undefined) => new Bidder({ client, status, wallet: () => one, turn: async () => {} } as unknown as Flyby, { home: home.options.contractId, app: toBase58(app) });
  let sold = 0n;
  /** Whoever bid the most of those that were opened pays that. Everyone else has all of theirs back, but for a tenth of the lowest price
   * if our program could not read it. `least` is one of those opened. */
  async function settled({ auction, sale, secrets, before, unread }: Awaited<ReturnType<typeof crowd>>, least = BIDDERS - 1) {
    let end;
    for (const until = Date.now() + 30_000; !(end = (await whole(() => saleOf.view({ ...at, args: { auction } }))).value!).over; await sleep(100)) {
      assert.ok(Date.now() < until, "it never ended");
    }
    // A call that got no answer can have opened its bid all the same, so the session's events say which are open. They come a moment later.
    await sleep(1000);
    const bids = await pageOf(people[0]).bids(auction);
    const best = Math.max(...bids.flatMap(({ amount }) => (amount === undefined ? [] : Number(amount - LEAST / 2n))));
    assert.ok(best >= least, `${best} is the most of those opened, but ${least} was opened too`);
    const most = secrets[best]!.amount;
    assert.deepEqual([end.best?.amount, String(end.best?.bidder)], [most, String(people[best]!.account.address)]);
    const now = await balances();
    assert.deepEqual(now.map((left, i) => before[i]! - left), people.map((_, i) => (i === best ? most : i < unread ? sale.least / 10n : 0n)));
    assert.equal(await balance(app), 0n);
    // The price and what was lost are the seller's from then on, whether Stellar has paid them yet or not.
    sold += most + BigInt(unread) * (sale.least / 10n);
    assert.deepEqual(await counted(client, session.tokens.find(({ engine }) => engine === xlm)!, [standIn(owner.publicKey()), app]), [sold, 0n]);
    const [open, back] = [bids.filter(({ amount }) => amount !== undefined).length, bids.filter(({ isBack }) => isBack).length];
    t.diagnostic(`${open} bids were opened and ${back} went back unopened, and everyone but the winner has theirs back, less what ${unread} lost`);
  }

  const lot = await crowd(0n);
  const { auction, sale, secrets } = lot;
  // What opens them stopped just before the end, so the pages wait for it first. Each goes on as in `tend` of its Bidder.
  const [ends, closes] = [sale.ends, sale.closes].map((then) => Number(then / 1_000_000n)) as [number, number];
  await sleep(Number(heldUntil(sale, sale.ends) / 1_000_000n) + 1500 - Date.now());
  const opened: number[] = [];
  let [tries, best] = [0, -1];
  await Promise.all(people.map(async (one, i) => {
    const { amount, salt } = secrets[i]!;
    for (let left; (left = closes - Date.now()) > 0; await sleep(250 + Math.random() * 500)) {
      tries++;
      const call = open.invocation(app, gas(), { auction, bidder: one.account.address, amount, salt: bytes32(salt) });
      if (!(await run(one, call, open, Math.min(8000, left)).then(() => true, () => false))) continue;
      best = Math.max(best, i);
      return void opened.push(Date.now() - ends);
    }
  }));
  opened.sort((a, b) => a - b);
  t.diagnostic(`${opened.length} of ${BIDDERS} bids were opened by their pages in ${tries} tries, half of them ${opened[opened.length >> 1]} ms after the end and the last after ${opened.at(-1)}`);
  // How many of them have the time is up to the machine. They have 24 seconds.
  assert.ok(opened.length >= BIDDERS / 2);
  await settled(lot, best);

  const told: { kind?: string; bids?: number; unread?: number }[] = [];
  const stop = await startOpener({ client, follow: () => () => {} } as unknown as Flyby, toBase58(app), session.wallet, join(dir, "opener.json"), (event) => told.push(event));
  try {
    // A bid that cannot be read costs nothing for ten seconds after the program got its key.
    const since = async () => (await whole(() => reader.view({ ...at, args: undefined }))).value?.since;
    for (const until = Date.now() + 40_000; BigInt(Date.now() - 11_000) * 1_000_000n < ((await since()) ?? BigInt(Date.now()) * 1_000_000n); await sleep(100)) {
      assert.ok(Date.now() < until, "the opener never signed");
    }
    // The page of whoever bid the most waits until none of those that our program cannot read can be opened any more.
    const lot = await crowd(1n, 100);
    const page = pageOf(people.at(-1));
    Object.assign(page, { secret: async () => lot.secrets.at(-1) });
    const now = () => BigInt(Date.now()) * 1_000_000n;
    for (let next: bigint | undefined = 0n; next !== undefined; await sleep(50)) {
      if (now() < next) continue;
      // After an error it looks again a second later, as in main.ts, but not for ever.
      next = await page.tend(lot.auction).catch((e: Error) => {
        if (now() > lot.sale.closes) throw e;
        t.diagnostic(`The page looks again: ${e.message}`);
        return now() + 1_000_000_000n;
      });
    }
    await settled(lot);
  } finally {
    stop();
  }
  const off = await crowd(2n, 0, true);
  for (const until = Date.now() + 30_000; !(await whole(() => saleOf.view({ ...at, args: { auction: off.auction } }))).value!.is_off; await sleep(100)) {
    assert.ok(Date.now() < until, "it was never called off");
  }
  await shows(async () => [await balances(), await balance(app)], [off.before, 0n]);
  // Those that go back are in calls of their own, or somebody could read one and quickly open theirs.
  const calls = told.filter(({ kind }) => kind === "opened").map(({ bids, unread }) => [bids!, unread!] as const);
  assert.ok(calls.every(([bids, unread]) => !unread || unread === bids), JSON.stringify(calls));
  assert.deepEqual([0, 1].map((n) => calls.reduce((sum, call) => sum + call[n]!, 0)), [BIDDERS, 100]);
});
