// Usage: npm run maker -- [--gateway http://127.0.0.1:8787] [--dir data/local] [--app <book>]
// Settings in <dir>/settings.json win over the defaults in quotes.ts. With --app it
// quotes on somebody else's book.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { Exchange } from "../src/exchange.ts";
import { holdFolder } from "../../../gateway/src/node.ts";
import { endAfter } from "../../ending.ts";
import { watchRest } from "../../rest.ts";
import { topUp } from "../../saved.ts";
import { startMaker } from "./maker.ts";
import { DEFAULTS, STOCK } from "./quotes.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/local" },
    app: { type: "string" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));

const own = join(values.dir, "settings.json");
const settings = { ...DEFAULTS, ...(existsSync(own) ? JSON.parse(readFileSync(own, "utf8")) : {}) };
for (const [name, value] of Object.entries(settings)) {
  if (!(name in DEFAULTS) || typeof value !== "number" || !(value > 0)) throw new Error(`${own}: bad "${name}"`);
}

const flyby = await openFlyby(values.gateway, { background: true });
const { hub, operator } = flyby.status;
mkdirSync(values.dir, { recursive: true, mode: 0o700 });
// Two with one key would take back each other's offers.
process.once("exit", holdFolder(values.dir, "maker"));
const maker = await startMaker(flyby, {
  file: join(values.dir, `maker-${flyby.status.port}.json`),
  app: values.app,
  settings,
  stock: STOCK,
  isAlone: watchRest(values.gateway).rests,
  report: log,
});
if (!values.app) {
  // The page reads this to find the book, and to tell our trades from everyone else's.
  const page = new URL("../public/", import.meta.url);
  mkdirSync(page, { recursive: true });
  writeFileSync(new URL("market.json", page), JSON.stringify({ hub, operator, app: toBase58(maker.app), home: maker.home, maker: toBase58(maker.me), waysOut: [toBase58(Exchange.v0_1.cancel.entrypoint)] }));
}
log({ kind: "ready", app: toBase58(maker.app), maker: toBase58(maker.me) });
const fill = () =>
  void Promise.all([maker.app, maker.me].map((who) => topUp(flyby, who)))
    .catch((e) => log({ kind: "retrying", job: "top up", why: String(e) }));
fill();
setInterval(fill, 600_000);

endAfter(() => {
  log({ kind: "taking its offers out" });
  return maker.stop().catch((e) => log({ kind: "left offers behind", why: String(e) }));
}, "its last offers may stay for up to ten seconds, and a deposit on its way is seen through at the next start");
