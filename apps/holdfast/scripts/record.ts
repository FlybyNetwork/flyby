// Writes public/match.json, the match that the start page plays over and over. Somebody has to be in the arena for the
// computer players to fight, and only those are kept. Usage: node scripts/record.ts <gateway> <game.json's address> <seconds>
import { writeFileSync } from "node:fs";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { Match, SEATS } from "../src/game.ts";
import { EVERY_MS, Recorder, type Recorded } from "../src/replay.ts";

const [gateway, at, seconds] = process.argv.slice(2);
const game = await fetch(at!).then((r) => r.json()) as { app: string; bots: string[] };
const flyby = await openFlyby(gateway!, { background: true });
const match = new Match({ shot: (s) => recorder.shot(s) }), recorder: Recorder = new Recorder(match);
match.follow(flyby, engineAddress(game.app));
while (!match.isRead) await new Promise((done) => setTimeout(done, 50));
const timer = setInterval(() => recorder.look(), EVERY_MS);
await new Promise((done) => setTimeout(done, Number(seconds) * 1000));
clearInterval(timer);

const names = Array.from({ length: SEATS }, (_, seat) => match.fighters.get(seat)?.name ?? "").map((name) => (game.bots.includes(name) ? name : null));
const start = recorder.scenes[0]!.time, since = (time: number) => Math.round(time - start);
const recorded: Recorded = {
  // Pages from before the loop show this day.
  on: new Date().toISOString().slice(0, 10), names, ends: since(match.round.ends),
  scenes: recorder.scenes.map(({ time, places, kills }) => ({ kills, time: since(time), places: places.map((p, seat) => (names[seat] ? p : null)) })),
  shots: recorder.shots.filter((s) => names[s.seat] && (s.hit === undefined || names[s.hit])).map((s) => ({ ...s, time: since(s.time) })),
};
writeFileSync(new URL("../public/match.json", import.meta.url), JSON.stringify(recorded));
console.log(names, recorded.scenes.length, "scenes", recorded.shots.length, "shots", recorded.shots.filter((s) => s.isKill).length, "kills");
process.exit();
