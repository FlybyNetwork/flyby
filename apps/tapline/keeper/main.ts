// Usage: npm run keeper -- [--gateway http://127.0.0.1:8787] [--dir data/local] [--pool 40000]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { Tapline } from "../src/tapline.ts";
import { XLM } from "../src/market.ts";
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
const keeper = await startKeeper(flyby, {
  file: join(values.dir, `keeper-${flyby.status.port}.json`),
  pool: BigInt(values.pool) * XLM,
  leastStake: XLM / 10n,
  report: log,
});
// The page reads this to find the market.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("market.json", page), JSON.stringify({ hub, operator, app: toBase58(keeper.app), waysOut: [toBase58(Tapline.v0_1.settle.entrypoint)] }));
log({ kind: "ready", app: toBase58(keeper.app) });
const fill = () => void topUp(flyby, keeper.app).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) }));
fill();
setInterval(fill, 600_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await keeper.stop();
    process.exit(0);
  });
}
