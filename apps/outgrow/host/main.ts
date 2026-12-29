// Usage: npm run host -- [--gateway http://127.0.0.1:8787] [--dir data/local]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { signs } from "../../alive.ts";
import { tellBots, topUp } from "../../saved.ts";
import { WAYS_OUT } from "../src/game.ts";
import { startHost } from "./host.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/local" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));

const flyby = await openFlyby(values.gateway, { background: true });
const { hub, operator, network, tokens } = flyby.status;
const { stop, ...game } = await startHost(flyby, join(values.dir, `host-${flyby.status.port}.json`), log, signs(log));
// The page reads this to find the game, and Stellar when the session is away.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("game.json", page), JSON.stringify({ hub, operator, network, tokens, ...game, waysOut: WAYS_OUT }));
tellBots(values.dir, "outgrow", game.bots);
log({ kind: "ready", ...game });
const fill = () => void topUp(flyby, engineAddress(game.app)).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) }));
fill();
setInterval(fill, 600_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
