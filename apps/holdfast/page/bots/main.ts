// The computer players of a Holdfast session. Usage, once the host has opened its room:
//   node page/bots/main.ts --room <the host's file> [--gateway http://127.0.0.1:8787]
// The room's file has the game's address and the players' keys, which the host made and funded.

import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { read } from "../../../saved.ts";
import { Shooter } from "../../src/game.ts";
import { play } from "./play.ts";

const { values } = parseArgs({
  options: { gateway: { type: "string", default: "http://127.0.0.1:8787" }, room: { type: "string" } },
});
if (!values.room) throw new Error("--room says which session to play in");

const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const { app, bots }: { app: string; bots: string[] } = read(values.room, "It holds keys, so put it back from a copy");
const flyby = await openFlyby(values.gateway, { background: true });
const shooters = bots.map((key) => new Shooter(flyby, app, Buffer.from(key, "hex")));
const { company } = await play(flyby, app, shooters, log);
log({ kind: "ready", app, bots: company.bots.length });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log({ kind: "stopped", losses: company.bots.map((b) => b.losses), cpu: process.cpuUsage() });
    process.exit(0);
  });
}
