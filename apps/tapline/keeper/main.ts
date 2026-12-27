// Usage: npm run keeper -- [--gateway http://127.0.0.1:8787] [--dir data/local] [--pool 40000]

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { lasting, openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { Tapline } from "../src/tapline.ts";
import { DOLLAR, PAIRS } from "../src/market.ts";
import { topUp } from "../../saved.ts";
import { startKeeper } from "./keeper.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/local" },
    pool: { type: "string", default: "40000" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));

const flyby = await openFlyby(values.gateway, { background: true });
const { hub, operator } = flyby.status;
// The game was played in XLM before. Bets that are open there still have to be settled,
// whether or not the new market gets its pool.
let last: Awaited<ReturnType<typeof startKeeper>> | undefined;
const old = join(values.dir, `keeper-${flyby.status.port}.json`);
if (existsSync(old) && JSON.parse(readFileSync(old, "utf8")).app) {
  const ended = (last = await startKeeper(flyby, { file: old, pool: 0n, leastStake: 0n, pair: PAIRS.btc, ending: true, report: log }));
  const end = async () => {
    // The last settlement may still be undone, and nobody looks again after this.
    await lasting(flyby);
    await ended.stop();
    // Its keys stay, as the old pool is theirs.
    renameSync(old, `${old}.${toBase58(ended.app)}.ended`);
    // Stopping it once more would write the file anew.
    last = undefined;
    log({ kind: "ended", app: toBase58(ended.app) });
  };
  const look = async () => {
    try {
      if (ended.isDone()) return await end();
    } catch (e) {
      log({ kind: "retrying", job: "end", why: String(e) });
    }
    setTimeout(look, 1000);
  };
  void look();
}

const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
const keepers: Awaited<ReturnType<typeof startKeeper>>[] = [];
// One after the other, as both pools come from the same faucet.
for (const [name, pair] of Object.entries(PAIRS)) {
  const keeper = await startKeeper(flyby, {
    file: join(values.dir, `market-${name === "btc" ? "" : `${name}-`}${flyby.status.port}.json`),
    pool: BigInt(values.pool) * DOLLAR,
    leastStake: DOLLAR / 10n,
    pair,
    report: (event) => log({ ...event, market: name }),
  });
  keepers.push(keeper);
  // The page reads this to find the market.
  writeFileSync(new URL(pair.file, page), JSON.stringify({ hub, operator, app: toBase58(keeper.app), waysOut: [toBase58(Tapline.v0_1.settle.entrypoint)] }));
}
log({ kind: "ready", apps: keepers.map(({ app }) => toBase58(app)) });
const fill = () => keepers.forEach(({ app }) => void topUp(flyby, app).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) })));
fill();
setInterval(fill, 600_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await Promise.all([...keepers, last].map((keeper) => keeper?.stop()));
    process.exit(0);
  });
}
