// Runs what opens the bids, the seller, and the bots that bid. Usage: npm run house -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { signs } from "../../alive.ts";
import { endAfter } from "../../ending.ts";
import { watchRest } from "../../rest.ts";
import { load, sameCode, tellBots } from "../../saved.ts";
import { leave, startHouse } from "./house.ts";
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
const deployed = load<{ app?: string; home?: string; engine: string; hash?: string }>(join(values.dir, `app-${flyby.status.port}.json`), () => {
  throw new Error(`No auctions in ${values.dir} for this session: run deploy.ts first`);
});
const { app, home, engine } = deployed;
const [engineFile, stellarFile] = ["auction.rv32a", "flyby_auction"];
const code = [`engine/${engineFile}`, `stellar/${stellarFile}.wasm`].map((path) => readFileSync(new URL(`../../../contracts/${path}`, import.meta.url)));
let isOld = false;
sameCode(deployed, code, () => { isOld = true; });
if (isOld) {
  leave(app!, ["../public/house.json", "../../../dist/auction/house.json"].map((file) => new URL(file, import.meta.url)));
  log({ kind: "ready", app, note: "A changed auction contract needs --replace. Let the running lots end first. Nobody opens their bids any more, and nobody asks a contract that has a refund call for the money of those that were never opened" });
  // One that ends would only be started again. It has no jobs, so none goes wrong.
  setInterval(signs(log).alive, 10_000);
  await new Promise(() => {});
}
// Whoever deployed the contract.
const wallet = flyby.wallet(Buffer.from(engine, "hex"));
let isDue = () => false;
// Opening takes a second, for which the session has to be awake.
const rest = watchRest(values.gateway, () => isDue());
const opener = await startOpener(flyby, app!, wallet, join(values.dir, `opener-${flyby.status.port}.json`), log, rest.rests, signs(log));
({ isDue } = opener);
const stop = await startHouse(flyby, { app: app!, home: home! }, join(values.dir, `house-${flyby.status.port}.json`), log, rest.rests);
// The page reads this to label them. Not in app.json, which every setup writes anew.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("house.json", page), JSON.stringify({ app, seller: stop.seller, bots: stop.bots }));
tellBots(values.dir, "auction", stop.bots);
log({ kind: "ready", app, seller: stop.seller, bots: stop.bots, buyers: stop.buyers });

endAfter(() => {
  stop();
  rest.stop();
  return opener.leave();
}, "pages may still count on it to open the bids");
