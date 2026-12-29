// Up or down's contract on Stellar testnet with a price guard. A bet at Binance's price is taken over and counted as compared. A record
// with a bet 6% off is refused, while the player is paid all the same. Five minutes later the next record is taken over, and that bet
// doesn't count as compared. It runs a session of its own for about ten minutes.
//
//   node evidence/guarded.ts

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { clientOptions, deploy, friendbot, fund as give, gas, NETWORKS, openRpc, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/predict/index.js";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer } from "@thruputchain/client";
import { newestCommit } from "../apps/commits.ts";
import { guardOf } from "../apps/guarded.ts";
import { Predict } from "../apps/predict/src/predict.ts";
import { verdictOf } from "../apps/tapline/src/verdict.ts";
import { engineCode } from "../gateway/src/artifacts.ts";
import { startSession } from "../gateway/src/session.ts";
import { uploadCode } from "../gateway/src/stellar.ts";
import { whole } from "../gateway/src/whole.ts";

const net = NETWORKS.testnet;
const dir = mkdtempSync(join(tmpdir(), "flyby-guarded-"));
const session = await startSession({ dir, stellar: net, port: 9688, blockMs: 10, report: () => {}, onError: console.error });
const { initialize, bet, fund, look, bank } = Predict.v0_1;
const player = openWallet(session.client, Ed25519Signer.fromSeed(randomBytes(32)));
const me = player.account.address;
const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
const feed = session.feeds[0]!.engine;

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 120): Promise<T> {
  for (const end = Date.now() + seconds * 1000; ; await sleep(1000)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}
async function binance() {
  const answer = await fetch("https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT", { signal: AbortSignal.timeout(5000) });
  return Number(((await answer.json()) as { price: string }).price);
}

let real = await binance();
let [off, isOver] = [1, false];
const reading = (async () => {
  for (; !isOver; await sleep(1000)) real = await binance().catch(() => real);
})();
const pushing = (async () => {
  for (; !isOver; await sleep(100)) {
    const price = BigInt(Math.round(real * off * 1e8));
    await run(session.wallet, FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: 0n, until: 2n ** 64n - 1n })).catch(() => {});
  }
})();

try {
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const guard = await guardOf(net, owner);
  const wasmHash = await uploadCode(net, owner, "flyby_predict");
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey(), guard }, { ...clientOptions(net, owner), wasmHash });
  const at = (await made.signAndSend()).result.options.contractId;
  const home = new Home({ ...clientOptions(net, owner), contractId: at });
  console.log(`Up or down is ${at} on testnet, and asks the guard ${guard}`);
  const app = await deploy(session.wallet, engineCode("predict"), 20n * TOKEN, (to) =>
    initialize.invocation(to, gas(), { config: { port: session.port, home: toEngine(at), tasks: session.tasks, token: xlm, feed } }));
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  await until("the market", async () => (await whole(() => look.view({ client: session.client, address: app, args: { player: me, after: 0n } }))).value.is_open);
  const held = async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: xlm, args: { addr: me } }))).value;
  await give(session.wallet, me, 20n * TOKEN);
  await until("XLM", async () => (await held()) >= 50n * TOKEN || (await session.giveXlm(me, 60n * TOKEN).catch(() => {}), false));
  await run(player, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: 1n << 100n }));
  await run(player, fund.invocation(app, gas(), { amount: 40n * TOKEN }), fund);

  const status = { network: net, hub: session.hub.options.contractId, operator: session.operator };
  const server = openRpc(net);
  let verdict = await verdictOf(status, at);
  /** Plays one bet, and tells what became of its record on Stellar. */
  async function play(what: string) {
    const before = await held();
    // On a busy computer the newest price is too old at times, and then the session refuses the bet.
    await until("a bet at a fresh price", () => run(player, bet.invocation(app, gas(), { up: true, amount: TOKEN }), bet).then(() => true, (e) => {
      if (e.message !== "NoPrice") throw e;
      return false;
    }));
    const { number } = verdict;
    verdict = await until("Stellar's answer", async () => {
      const now = await verdictOf(status, at, verdict);
      return now.number !== number && now;
    });
    const market = (await home.market()).result;
    const { tx } = (await newestCommit(status as never, at, (await server.getLatestLedger()).sequence))!;
    const landed = await server.getTransaction(tx);
    const fee = landed.status === "SUCCESS" ? landed.resultXdr.feeCharged : 0n;
    const free = (await whole(() => bank.view({ client: session.client, address: app, args: undefined }))).value;
    console.log(`${what}: ${verdict.ok ? "taken over" : "refused"}, in transaction ${tx} for ${Number(fee) / 1e7} XLM`);
    console.log(`  Bets that Stellar has: ${market?.bets ?? 0n}. Of those compared: ${market?.checked.bets ?? 0n}, the last with the guard's $${(Number(market?.checked.price ?? 0n) / 1e14).toFixed(2)}`);
    console.log(`  The player had ${Number(before) / 1e7} XLM before the bet and has ${Number(await held()) / 1e7} now, and the bank has ${Number(free) / 1e7}`);
  }
  await play(`A bet at Binance's price, $${real.toFixed(2)}`);
  off = 1.06;
  // A bet starts at the newest price.
  await sleep(1000);
  await play(`A bet 6% above it, at $${(real * off).toFixed(2)}`);
  off = 1;
  await sleep(330_000);
  await play(`A bet at $${real.toFixed(2)}, more than five minutes after that one`);
} finally {
  isOver = true;
  await Promise.allSettled([pushing, reading]);
  await session.stop();
  rmSync(dir, { recursive: true, force: true });
}
