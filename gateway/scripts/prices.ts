// Posts the live Bitcoin price to a real node and times it coming back as events.
// Usage: node scripts/prices.ts [blockMs] [seconds]

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { FlybyFeed, flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { connect, deploy, gas, openWallet, TOKEN } from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";
import { engine, startNode } from "../src/node.ts";
import { exchanges } from "../src/exchanges.ts";
import { postPrices } from "../src/prices.ts";
import { allOf, tail } from "../src/tail.ts";

const blockMs = Number(process.argv[2] ?? 10);
const seconds = Number(process.argv[3] ?? 20);

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9614, blockMs });
console.log(await engine());
const markets = exchanges(["BTC"]);
const source = markets.of("BTC");
try {
  const client = await connect(node.url);
  const wallet = openWallet(client, key);
  const feed = await deploy(wallet, engineCode("flyby_feed"), 100n * TOKEN, (at) =>
    FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }),
  );
  while (!source.latest()) await sleep(50);

  // A different price each time, so every post is timed and none is skipped.
  const sent = new Map<bigint, number>();
  let step = 0;
  const varied = {
    stop: source.stop,
    latest: () => {
      const now = source.latest();
      if (!now) return;
      const price = now.price + ++step / 1e6;
      sent.set(BigInt(Math.round(price * 1e8)), performance.now());
      return { ...now, price };
    },
  };
  const errors: unknown[] = [];
  const delays: number[] = [];
  const blocks = new Set<bigint>();
  const stopTail = tail(
    client,
    () => allOf([feed]),
    5,
    (events) => {
      for (const { event, blockHeight } of events) {
        const price = flyby_engine.v0_1.PriceEvent.decode(event)?.fields.price;
        const at = price === undefined ? undefined : sent.get(price);
        if (at === undefined) continue;
        delays.push(performance.now() - at);
        blocks.add(blockHeight);
      }
    },
    (e) => errors.push(e),
  );
  const start = (await client.getChainTip()).blockHeight;
  const stopPosting = postPrices(wallet, feed, varied, { blockMs: () => blockMs }, (e) => errors.push(e));
  await sleep(seconds * 1000);
  stopPosting();
  const made = Number((await client.getChainTip()).blockHeight - start);
  await sleep(500);
  await stopTail();

  delays.sort((a, b) => a - b);
  const at = (q: number) => delays[Math.floor(q * (delays.length - 1))]?.toFixed(1);
  console.log(
    `${sent.size} prices sent, ${delays.length} landed; ${blocks.size} of ${made} blocks (${(made / seconds).toFixed(0)}/s) carry one`,
  );
  console.log(`sent to seen as an event: median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms`);
  if (errors.length) console.log(`${errors.length} errors, first:`, errors[0]);
} finally {
  markets.stop();
  await node.stop();
  rmSync(dir, { recursive: true, force: true });
}
