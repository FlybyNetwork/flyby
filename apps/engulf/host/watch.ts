// Tells how evenly a session steps the arena and how fast its news comes: node host/watch.ts [--gateway …] [--seconds 20]

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { Game } from "../src/game.ts";

const { values } = parseArgs({ options: { gateway: { type: "string", default: "http://127.0.0.1:8787" }, seconds: { type: "string", default: "20" } } });
const { app } = JSON.parse(readFileSync(new URL("../public/game.json", import.meta.url), "utf8"));
const flyby = await openFlyby(values.gateway);
const steps: { time: number; at: number; dots: number }[] = [];
const game: Game = new Game({ step: ({ time, dots }) => steps.push({ time, at: performance.now(), dots: dots.length }) });
const stop = game.follow(flyby, engineAddress(app));
await new Promise((done) => setTimeout(done, 1000 * Number(values.seconds)));
stop();
const spread = (all: number[]) => {
  const at = (part: number) => Math.round(all.sort((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * part))]!);
  return all.length ? `${at(0.5)} in the middle, ${at(0.9)} at 90%, ${at(0.99)} at 99%, ${at(1)} at most` : "none";
};
const apart = steps.slice(1).map(({ time }, i) => time - steps[i]!.time), leads = steps.map(({ time, at }) => time - at), first = Math.max(...leads);
console.log(`${steps.length} steps of ${game.sitters.filter(Boolean).length} players`);
console.log(`milliseconds between two steps: ${spread(apart)}`);
console.log(`milliseconds that news came later than the quickest: ${spread(leads.map((lead) => first - lead))}`);
process.exit(0);
