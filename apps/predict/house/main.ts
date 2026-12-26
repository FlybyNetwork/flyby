// Runs the computer that takes the empty side. Usage: npm run house -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby, TOKEN } from "@flyby/sdk";
import { MOST, startHouse } from "./house.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const page = new URL("../public/", import.meta.url);
const { app } = JSON.parse(readFileSync(new URL("app.json", page), "utf8")) as { app: string };
const flyby = await openFlyby(values.gateway, { background: true });
const stop = await startHouse(flyby, app, join(values.dir, `house-${flyby.status.port}.json`), log);
// The page tells of it while it has something to play with.
writeFileSync(new URL("house.json", page), JSON.stringify({ app, player: stop.player, most: Number(MOST / TOKEN) }));
log({ kind: "ready" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
