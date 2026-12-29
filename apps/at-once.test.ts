import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { NETWORKS, openFlyby, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage } from "./pretend.ts";
import { Bidder } from "./auction/src/bidder.ts";
import { Flipper } from "./coinflip/src/flipper.ts";
import { Game } from "./dice/src/game.ts";
import { Trader } from "./exchange/src/trader.ts";
import { Player as Cell } from "./outgrow/src/player.ts";
import { Player as Better } from "./predict/src/player.ts";
import { Purse } from "./purse.ts";
import { Player as Roller } from "./roulette/src/player.ts";
import { Payer } from "./stream/src/payer.ts";
import { Player as Tapper } from "./tapline/src/player.ts";

const contract = toBase58(address(7)), home = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

test("in every app a press asks a session that has just come back at once, whatever the page's own loops wait for", async (t) => {
  let isAway = false;
  const asked: string[] = [];
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (to: string, request?: RequestInit) => {
    if (isAway) throw new TypeError("fetch failed");
    if (String(to).endsWith("/status")) {
      const tokens = [["XLM", 8], ["TESTUSD", 9]].map(([symbol, n]) => ({ symbol, stellar: home, engine: toBase58(address(Number(n))), decimals: 7 }));
      return Response.json({ network: NETWORKS.local, hub: home, operator: 3, block: 1, blockMs: 10, port: contract, keys: contract, random: contract, tokens });
    }
    const { id, method } = JSON.parse(String(request!.body));
    asked.push(method);
    const says: Record<string, object> = {
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "getChainTip", "getBalance", "sendTransaction", "simulateInvocation", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1, maxTransactionsPerPage: 1, maxCursorBytes: "1" },
    };
    // All else fails: what counts is that it was asked.
    return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method] } : { error: { code: -32000, message: "Not here" } }) });
  });
  const flyby = await openFlyby("http://pressed.test");
  const app = address(7), to = Keypair.random().publicKey(), coin = address(8);
  const contracts = { app: contract, home };
  const leaves = (me: { payOut: Flipper["payOut"] }) => () => me.payOut(to, coin, TOKEN, async () => {});
  const payer = new Payer(flyby, contracts), bidder = new Bidder(flyby, contracts), flipper = new Flipper(flyby, contracts);
  const purse = new Purse(flyby, "coinflip", flipper);
  const presses: Record<string, () => Promise<unknown>> = {
    "Stream withdraws": leaves(payer),
    "Stream gets what calls cost": () => payer.prepare(),
    "Auction withdraws": leaves(bidder),
    "Auction bids": () => bidder.bid({ id: 1n, auction: 1n }, TOKEN),
    "Coinflip withdraws": leaves(flipper),
    "the withdrawal dialog": () => purse.withdraw(purse.coins[0]!, to, TOKEN),
    "Roulette withdraws": leaves(new Roller(flyby, contracts)),
    "Predict withdraws": leaves(new Better(flyby, contracts)),
    "Tapline withdraws": leaves(new Tapper(flyby, app)),
    "Exchange withdraws": leaves(new Trader(flyby, app)),
    "Outgrow withdraws": leaves(new Cell(flyby, contract)),
    "Dice gets what calls cost": () => new Game(flyby, contracts, { stellar: randomBytes(32), engine: randomBytes(32) }).fund(),
  };
  const late: string[] = [];
  for (const [name, press] of Object.entries(presses)) {
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
    isAway = true;
    const ends = new AbortController();
    await flyby.client.getChainTip().catch(() => {});
    void (async () => { while (!ends.signal.aborted) await flyby.turn().catch(() => {}), await sleep(20); })();
    // Long enough that the next look is far off.
    await sleep(1200);
    isAway = false;
    asked.length = 0;
    void press().catch(() => {});
    await sleep(40);
    if (!asked.length) late.push(name);
    ends.abort();
  }
  assert.deepEqual(late, []);
});
