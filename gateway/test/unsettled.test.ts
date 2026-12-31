// While the exchanges are apart, Tapline's board pays less: from a price's source over the feed to the odds, on a real engine.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes two minutes, one of which the odds wait for prices.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { deploy, fund, gas, NETWORKS, openWallet, run, TOKEN } from "@flyby/sdk";
import { FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { ROWS } from "../../apps/tapline/src/chart.ts";
import { columnAt, COLUMNS, DOLLAR, LEAD, PAIRS } from "../../apps/tapline/src/market.ts";
import { BARE } from "../../apps/tapline/src/odds.ts";
import { Tapline } from "../../apps/tapline/src/tapline.ts";
import { engineCode } from "../src/artifacts.ts";
import { firstFrom } from "../src/catch-up.ts";
import { tellGaps } from "../src/gaps.ts";
import { calm, canMark, PRICE as UNIT, postPrices, together } from "../src/prices.ts";
import { startSession } from "../src/session.ts";
import { whole } from "../src/whole.ts";
import { shows, steady } from "./shows.ts";

const POOL = 100n * DOLLAR;
const PRICE = 60_000n * 100_000_000n;
/** Longer than the price stays unsettled after the exchanges agree again. */
const CALMED = 6000;

test("while the exchanges are apart a board pays less, and as before once they agree again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const session = await startSession({ dir, stellar: NETWORKS.local, port: 9712, blockMs: 10, report: () => {}, onError: console.error });
  t.after(async () => {
    await session.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const { wallet } = session, client = steady(session.client);
  const dollar = session.tokens.find(({ symbol }) => symbol === "TESTUSD")!.engine;
  const feed = session.feeds.find(({ name }) => name === PAIRS.btc.feed)!.engine;
  const { row } = PAIRS.btc;
  let isStill = false, isUnsettled = false;
  // Its time stands for a while, as that of the oldest offer it needs does: the mark has to get in by itself then.
  const latest = () => ({ price: Number(PRICE + (!isStill && Date.now() % 1400 < 700 ? row : 0n)) / UNIT, at: Date.now() - (Date.now() % 300), isUnsettled });
  t.after(postPrices(wallet, feed, calm({ latest, stop() {} }), { blockMs: () => 100 }, (e) => console.warn("a price", e)));
  const warm = Date.now() + 65_000;

  const owner = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
  const me = owner.account.address;
  const held = async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: dollar, args: { addr: me } }))).value;
  await fund(wallet, me, 200n * TOKEN);
  while ((await held()) < 2n * POOL) await session.giveDollars(me).catch(() => sleep(200));
  const { initialize, fund: fill, open, board } = Tapline.v0_1;
  // Alike but for what they take off while the exchanges are apart.
  const [less, same] = (await Promise.all([10n, 0n].map(async (apart) => {
    const app = await deploy(wallet, engineCode("tapline"), 50n * TOKEN, (at) =>
      initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row, share: { ...BARE, apart }, wildest: BARE.wild, lead: BigInt(LEAD), leastStake: DOLLAR / 10n, mostPayout: 50n * DOLLAR }));
    await run(owner, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: POOL }));
    await run(owner, fill.invocation(app, gas(), { amount: POOL }), fill);
    return app;
  }))) as [typeof me, typeof me];
  await sleep(Math.max(0, warm - Date.now()));
  isStill = true;
  await sleep(1000);

  const columns = Array.from({ length: COLUMNS }, (_, i) => BigInt(columnAt(Date.now()) + 1 + i));
  await Promise.all([less, same].flatMap((app) => columns.map((column) => run(owner, open.invocation(app, gas(), { column }), open).catch(() => {}))));
  const asks = [less, same].map((address) => board.viewRequest({ address, args: { column: columns[0]!, columns: BigInt(COLUMNS), middle: PRICE, rows: BigInt(ROWS) } }));
  /** What both pay for each box that both sell. They are read in one block, as the odds change with every block. */
  const both = async () => {
    const { results } = await whole(() => client.readViews({ calls: asks }), ({ results }) => results.some(({ kind }) => kind !== "return"));
    const [ours, theirs] = results.map((one) => {
      assert.ok(one.kind === "return", `a board did not answer: ${one.kind}`);
      return one.value;
    });
    return ours!.flatMap(({ height, row, pays }, i) => {
      const that = theirs![i]!;
      return height > 0n && height === that.height && row === that.row ? pays.map((pays, j) => [Number(pays), Number(that.pays[j])] as const).filter(([a, b]) => a > 0 && b > 0) : [];
    });
  };
  const isMarked = async () => (await whole(() => FlybyMoments.v0_1.first.view({ client, address: feed, args: { at: BigInt(Date.now() - 200) * 1_000_000n } }))).value?.apart;
  const alike = async (when: string) => {
    const boxes = await both();
    assert.ok(boxes.length >= 5, `only ${boxes.length} boxes are on sale ${when}`);
    assert.deepEqual(boxes.filter(([a, b]) => a !== b), [], when);
  };

  await shows(isMarked, false, "the exchanges agree");
  await alike("before");
  isUnsettled = true;
  await shows(isMarked, true, "they are apart, though the price is the same");
  const boxes = await both();
  assert.ok(boxes.length >= 5, `only ${boxes.length} boxes are on sale`);
  assert.deepEqual(boxes.filter(([a, b]) => Math.abs(a - 0.9 * b) > 1), [], "a tenth less");
  isUnsettled = false;
  await sleep(1000);
  // Not in one look, as a busy computer can be without a price from just now.
  await shows(isMarked, true, "for some seconds more", 1000);
  await shows(isMarked, false, "they agree again", CALMED);
  await alike("after");
});

test("a session that began with an older feed starts again, and its unsettled prices still land", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const start = () => startSession({ dir, stellar: NETWORKS.local, port: 9712, blockMs: 10, report: () => {}, onError: console.error });
  let session = await start();
  const posting: (() => void)[] = [], errors: unknown[] = [];
  t.after(async () => {
    // A price that is on its way when the session stops is lost, which is no fault.
    for (const stop of posting) stop();
    await session.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const code = readFileSync(new URL("older-feed.rv32a", import.meta.url));
  const older = await deploy(session.wallet, code, 50n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: session.wallet.account.address }));
  await session.stop();
  const file = join(dir, "session.json"), saved = JSON.parse(readFileSync(file, "utf8"));
  saved.feeds[0].engine = toBase58(older);
  writeFileSync(file, JSON.stringify(saved));
  session = await start();
  const [old, now] = session.feeds.map(({ engine }) => engine) as [typeof older, typeof older];
  assert.deepEqual(await Promise.all([old, now].map((feed) => canMark(session.client, feed))), [false, true]);
  const source = { latest: () => ({ price: 1, at: Date.now(), isUnsettled: true }), stop() {} };
  const wallet = { execute: session.wallet.execute, join: together(session.wallet) };
  for (const [feed, marks] of [[old, false], [now, true]] as const) posting.push(postPrices(wallet, feed, source, { blockMs: () => 100 }, (e) => errors.push(e), marks));
  const isPosted = async (feed: typeof older) => Date.now() - Number((await whole(() => FlybyFeed.v0_1.quote.view({ client: session.client, address: feed, args: undefined }))).value?.at ?? 0n) / 1e6 < 1000;
  await shows(() => isPosted(old), true, "the older feed has the price");
  await shows(() => isPosted(now), true, "and so has the other");
  assert.deepEqual(errors, []);
});

test("a source that is silent for a second leaves one line, which says how long the feed went without", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const session = await startSession({ dir, stellar: NETWORKS.local, port: 9712, blockMs: 10, report: () => {}, onError: console.error });
  t.after(async () => {
    await session.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const feed = session.feeds[0]!.engine, said: string[] = [];
  let hears = true;
  const source = { latest: () => (hears ? { price: 1, at: Date.now() } : undefined), why: () => (hears ? undefined : "Nobody is heard"), stop() {} };
  const pace = { blockMs: () => 10, resting: () => false };
  const gaps = tellGaps("BTC/USD", source, (at) => firstFrom(session.client, feed, at), pace, ({ why }) => said.push(why));
  t.after(gaps.stop);
  t.after(postPrices(session.wallet, feed, gaps.source, pace, (e) => console.warn("a price", e)));
  await shows(async () => (await firstFrom(session.client, feed, Date.now() - 300)) !== undefined, true, "the feed has a price");
  await sleep(2000);
  // A busy computer can leave gaps of its own.
  const ofSource = () => said.filter((why) => why.includes("Nobody is heard"));
  assert.deepEqual(ofSource(), []);
  const quiet = Date.now();
  hears = false;
  await sleep(1000);
  hears = true;
  await shows(async () => ofSource().length, 1, "the gap is told");
  const [, ms] = /^BTC\/USD got no price for (\d+) ms from /.exec(ofSource()[0]!)!;
  // Between two prices in blocks it can be less than the second, as the last one before it can land late. None lands after half a second.
  const client = steady(session.client), next = (await firstFrom(client, feed, quiet + 600))!;
  let last = 0;
  for (let at: number | undefined = quiet - 2000; (at = await firstFrom(client, feed, at)) !== undefined && at < next; at++) last = at;
  // Prices are 100 ms apart, so it's none of the gaps that begin or end one price off.
  assert(Math.abs(Number(ms) - (next - last)) < 50 && Number(ms) < 2500, `told ${ms} ms, and it was ${next - last}`);
});
