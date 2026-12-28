// Runs what opens the bids, the seller, and the computers that bid. Usage: npm run house -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { isThruputError } from "@thruputchain/client";
import { watchRest } from "../../rest.ts";
import { load } from "../../saved.ts";
import { Auction } from "../src/auction.ts";
import { startHouse } from "./house.ts";
import { startOpener } from "./opener.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const flyby = await openFlyby(values.gateway, { background: true });
// Not from the page's file, which more than one setup writes.
const { app, home, engine } = load<{ app?: string; home?: string; engine: string }>(join(values.dir, `app-${flyby.status.port}.json`), () => {
  throw new Error(`No auctions in ${values.dir} for this session: run deploy.ts first`);
});
// Whoever deployed the contract.
const wallet = flyby.wallet(Buffer.from(engine, "hex"));
const houseFile = join(values.dir, `house-${flyby.status.port}.json`);
const { lots }: { lots: { app: string }[] } = existsSync(houseFile) ? JSON.parse(readFileSync(houseFile, "utf8")) : { lots: [] };
// Where the house still sells, others may too.
const replaced = new Set(lots.map((lot) => lot.app).filter((other) => other !== app));
const stopOpener = await startOpener(flyby, [app!, ...replaced], wallet, join(values.dir, `opener-${flyby.status.port}.json`), log);
// It opens all within a second, for which the session has to be awake.
const rest = watchRest(values.gateway, stopOpener.isDue);
const isOld = await Auction.v0_1.bidders.view({ client: flyby.client, address: engineAddress(app!), args: { auction: 0n, page: 0n } }).then(() => false, (e) => {
  if (isThruputError(e, "contractViewFailed")) return true;
  throw e;
});
if (isOld) log({ kind: "old contract", app, note: "It is from before this code. Bids on it are still opened, but no computer bids. To use the new one: node deploy.ts --replace" });
const stop = await startHouse(flyby, { app: app!, home: home!, isOld }, houseFile, log, rest.rests);
// The page reads this to label them. Not in app.json, which every setup writes anew.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("house.json", page), JSON.stringify({ app, seller: stop.seller, bots: stop.bots }));
log({ kind: "ready", app, seller: stop.seller, bots: stop.bots });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    stopOpener();
    rest.stop();
    process.exit(0);
  });
}
