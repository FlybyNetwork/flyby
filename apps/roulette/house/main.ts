// Runs the bank and the computer players. Usage: npm run house -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { signs } from "../../alive.ts";
import { watchRest } from "../../rest.ts";
import { load, tellBots } from "../../saved.ts";
import { startHouse } from "./house.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const flyby = await openFlyby(values.gateway, { background: true });
// Not from the page's file, which more than one setup writes.
const { app } = load<{ app?: string }>(join(values.dir, `app-${flyby.status.port}.json`), () => {
  throw new Error(`No table in ${values.dir} for this session: run deploy.ts first`);
});
const stop = await startHouse(flyby, app!, join(values.dir, `house-${flyby.status.port}.json`), log, watchRest(values.gateway).rests, signs(log));
// The page reads this to label them. Not in app.json, which every setup writes anew.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("house.json", page), JSON.stringify({ app, bots: stop.bots }));
tellBots(values.dir, "roulette", stop.bots);
// A faucet that is low fills the bank later, and the other apps do not wait for that.
await Promise.race([stop.opened, sleep(60_000)]);
log({ kind: "ready", app, bots: stop.bots });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
