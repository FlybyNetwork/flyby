// Runs the computer that evens out the two sides. Usage: npm run house -- [--gateway http://127.0.0.1:8787] [--dir data/dev]

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { tell } from "../../bring.ts";
import { load } from "../../saved.ts";
import { startHouse } from "./house.ts";

/** Between two signs of life. It looks every 15 seconds, and the page believes one for 45. */
const EVERY_MS = 10_000;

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
  throw new Error(`No market in ${values.dir} for this session: run deploy.ts first`);
});
// The page reads this to say which bets are its own, and to count on it only while it runs. Not in app.json, which every setup writes anew.
const page = new URL("../public/", import.meta.url).pathname, file = join(page, "house.json");
mkdirSync(page, { recursive: true });
let bot: string | undefined, last = 0;
function sign(at: number) {
  writeFileSync(`${file}.new`, JSON.stringify({ app, bot, at }));
  renameSync(`${file}.new`, file);
  // A live page is served from where it was built.
  tell(join("../../dist", basename(process.cwd())), file);
}
function alive() {
  if (!bot || Date.now() - last < EVERY_MS) return;
  sign((last = Date.now()));
}
const stop = await startHouse(flyby, app!, join(values.dir, `house-${flyby.status.port}.json`), log, alive);
bot = stop.address;
// Before the page is built, which takes the file along.
sign(0);
void stop.act();
log({ kind: "ready" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stop();
    process.exit(0);
  });
}
