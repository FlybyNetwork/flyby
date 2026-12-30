// Runs what puts best rounds into the table on Stellar. Usage: npm run table -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { signs } from "../../alive.ts";
import { load } from "../../saved.ts";
import { startTable } from "./table.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const flyby = await openFlyby(values.gateway, { background: true });
// Not from the page's file, which more than one setup writes.
const { home } = load<{ home?: string }>(join(values.dir, `app-${flyby.status.port}.json`), () => {
  throw new Error(`No dice in ${values.dir} for this session: run deploy.ts first`);
});
const stop = await startTable(flyby, home!, join(values.dir, `table-${flyby.status.port}.json`), log, signs(log));
log({ kind: "ready" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
