// Runs the bot that takes the other side when nobody waits. Usage: npm run house -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { signs } from "../../alive.ts";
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
  throw new Error(`No coin in ${values.dir} for this session: run deploy.ts first`);
});
const stop = await startHouse(flyby, app!, join(values.dir, `house-${flyby.status.port}.json`), log, signs(log));
tellBots(values.dir, "coinflip", stop.bots);
log({ kind: "ready" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
