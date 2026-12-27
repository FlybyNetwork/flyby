// The computer players of a Holdfast session. Usage, once the host has opened its room:
//   node page/bots/main.ts --room <the host's file> [--gateway http://127.0.0.1:8787]
// The room's file has the game's address and the players' keys, which the host made and funded.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { engineAddress, NotTaken, openFlyby, refusal } from "@flyby/sdk";
import { Match, SEATS, Shooter } from "../../src/game.ts";
import { Company } from "./bots.ts";
import { Mind } from "./mind.ts";

const { values } = parseArgs({
  options: { gateway: { type: "string", default: "http://127.0.0.1:8787" }, room: { type: "string" } },
});
if (!values.room) throw new Error("--room says which session to play in");

const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const { app, bots }: { app: string; bots: string[] } = JSON.parse(readFileSync(values.room, "utf8"));
const flyby = await openFlyby(values.gateway, { background: true });
const match = new Match({ shot: (shot) => company.shot(shot) });
const shooters = bots.map((key) => new Shooter(flyby, app, Buffer.from(key, "hex")));
const company = new Company(match, new Mind(SEATS), shooters, {
  placed: match.placed,
  report: log,
  shut: (e) => e instanceof NotTaken,
  refused: refusal,
});
match.follow(flyby, engineAddress(app));
for (let i = 0; !match.isRead; i++) {
  if (i > 600) throw new Error("The session does not show the arena");
  await new Promise((done) => setTimeout(done, 100));
}
company.start();
log({ kind: "ready", app, bots: company.bots.length });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log({ kind: "stopped", losses: company.bots.map((b) => b.losses), cpu: process.cpuUsage() });
    process.exit(0);
  });
}
