// Usage: npm run host -- [--gateway http://127.0.0.1:8787] [--dir data/local]

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { signs } from "../../alive.ts";
import { ORPHANED } from "../../orphaned.ts";
import { tellBots, topUp } from "../../saved.ts";
import { openArena } from "./arena.ts";
import { startHost } from "./host.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/local" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));

const sign = signs(log);
const flyby = await openFlyby(values.gateway, { background: true });
const room = join(values.dir, `host-${flyby.status.port}.json`);
const { stop, ...game } = await openArena(room, (report) => startHost(flyby, room, report, false, sign), log);
setInterval(sign.alive, 10_000);

// The page reads this to find the game.
const { hub, operator, network, tokens } = flyby.status;
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("game.json", page), JSON.stringify({ hub, operator, network, tokens, ...game }));
tellBots(values.dir, "holdfast", game.bots);
log({ kind: "ready", ...game });
const fill = () => void topUp(flyby, engineAddress(game.app)).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) }));
fill();
setInterval(fill, 600_000);

const PLAYERS = fileURLToPath(new URL("../page/bots/main.ts", import.meta.url));
let players: ChildProcess;
let stopping = false;
function play() {
  players = spawn(process.execPath, ["--import", ORPHANED, PLAYERS, "--room", resolve(room), "--gateway", values.gateway], { stdio: ["pipe", "inherit", "inherit"] });
  players.once("exit", (code) => {
    if (stopping) return;
    log({ kind: "retrying", job: "computer players", why: `stopped (${code})` });
    setTimeout(play, 5000);
  });
}
play();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    players.kill();
    stop();
    process.exit(0);
  });
}
