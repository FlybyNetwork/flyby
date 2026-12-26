// Usage: npm run host -- [--gateway http://127.0.0.1:8787] [--dir data/local]

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { ORPHANED } from "../../orphaned.ts";
import { topUp } from "../../saved.ts";
import { startHost } from "./host.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/local" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));

const flyby = await openFlyby(values.gateway, { background: true });
const room = join(values.dir, `host-${flyby.status.port}.json`);
let old = false;
const { stop, ...game } = await startHost(flyby, room, (event) => {
  old ||= event.kind === "old contract";
  log(event);
});
// The page reads this to find the game.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("game.json", page), JSON.stringify({ hub: flyby.status.hub, operator: flyby.status.operator, ...game }));
log({ kind: "ready", ...game });
const fill = () => void topUp(flyby, engineAddress(game.app)).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) }));
fill();
setInterval(fill, 600_000);

/** The computer players come with the game's own page, as they think by its rules. They call the contract by the code
 * here, so an older one would refuse all they do. */
const PLAYERS = fileURLToPath(new URL("../game/bots/port/bots/main.ts", import.meta.url));
let players: ChildProcess | undefined;
let stopping = false;
function play() {
  // It finds the SDK and the app's code from here.
  process.env.FLYBY = fileURLToPath(new URL("../../../", import.meta.url));
  players = spawn(process.execPath, ["--import", ORPHANED, PLAYERS, "--room", resolve(room), "--gateway", values.gateway], { stdio: ["pipe", "inherit", "inherit"] });
  players.once("exit", (code) => {
    if (stopping) return;
    log({ kind: "retrying", job: "computer players", why: `stopped (${code})` });
    setTimeout(play, 5000);
  });
}
if (existsSync(PLAYERS) && !old) play();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    players?.kill();
    stop();
    process.exit(0);
  });
}
