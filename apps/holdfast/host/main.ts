// Usage: npm run host -- [--gateway http://127.0.0.1:8787] [--dir data/local]

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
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
const { stop, ...game } = await open();

/** An arena of another contract would refuse all that the page and the computer players do, and it holds nobody's
 * money, so a new one takes its place. The old one's keys stay beside it. */
async function open(): ReturnType<typeof startHost> {
  let old: string | undefined;
  const game = await startHost(flyby, room, (event) => {
    // `start.ts` would leave the page as it is if it read of an old contract.
    if (event.kind !== "old contract") return log(event);
    old = String(event.app);
    throw new Error("It is not opened any more");
  }).catch((e) => {
    if (!old) throw e;
  });
  if (game) return game;
  // Each has an address of its own, so no kept file is written over.
  const kept = `${room}.${old}`;
  renameSync(room, kept);
  log({ kind: "new arena", note: "The contracts have changed, so a new arena opens, with no winners yet", kept });
  return startHost(flyby, room, log);
}

// The page reads this to find the game.
const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
writeFileSync(new URL("game.json", page), JSON.stringify({ hub: flyby.status.hub, operator: flyby.status.operator, ...game }));
log({ kind: "ready", ...game });
const fill = () => void topUp(flyby, engineAddress(game.app)).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) }));
fill();
setInterval(fill, 600_000);

/** The computer players come with the game's own page, as they think by its rules. */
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
if (existsSync(PLAYERS)) play();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    players?.kill();
    stop();
    process.exit(0);
  });
}
