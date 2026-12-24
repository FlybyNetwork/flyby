// Plays as one more player until somebody wins a round, and finds the win on Stellar.
// Needs a gateway and the host running. Usage: node scripts/round.ts [gateway]

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, openFlyby, readOptions, refusal } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import { Body } from "../src/body.ts";
import { Bot, Ways } from "../src/bot.ts";
import { BACK_MS, Match, Shooter } from "../src/game.ts";

const flyby = await openFlyby(process.argv[2] ?? "http://127.0.0.1:8787");
const { app, home } = JSON.parse(readFileSync(new URL("../public/game.json", import.meta.url), "utf8"));
const onStellar = new Standings({ ...readOptions(flyby.status.network), contractId: home });
const standings = async () => {
  const { result } = await onStellar.standings();
  return new Map(result.unwrap().map((w) => [toBase58(w.player), Number(w.wins)]));
};

let winner: string | undefined;
let shots = 0;
const match = new Match({ round: (name) => (winner ??= name), shot: () => shots++ });
const unfollow = match.follow(flyby, engineAddress(app));
while (!match.blocks.length) await sleep(100);
const me = new Shooter(flyby, app, randomBytes(32));
await me.fund();
const { empty, away } = match.free();
await me.join([...empty, ...away][0]!);
const bot = new Bot(match, new Ways(match.blocks), me);
const before = await standings();
const mine = () => [...match.fighters.values()].find((f) => f.name === me.name);

let [last, busy, next] = [performance.now(), false, 0];
const begun = Date.now();
for (let told = 0; !winner; await sleep(25)) {
  const now = performance.now();
  const seconds = Math.min(0.2, (now - last) / 1000);
  last = now;
  if (now > told + 20_000) {
    told = now;
    console.log(Math.round((Date.now() - begun) / 1000), "s,", shots, "shots;", [...match.fighters.values()].map((f) => f.kills).join(" "), "kills");
  }
  assert(Date.now() - begun < 900_000, "Nobody won a round in fifteen minutes");
  const f = mine();
  if (!f) continue;
  if (f.alive) {
    if (!bot.up) bot.body = new Body(match, me, f.seat, f.trail.at(-1)!.at, f.rounds);
    bot.up = true;
    bot.play(seconds, match.round);
  } else {
    if (bot.up) next = now + BACK_MS;
    bot.up = false;
    if (!busy && now > next && match.now() >= match.round.starts) {
      busy = true;
      void me.spawn(f.seat).catch((e) => refusal(e) || console.warn(String(e))).finally(() => {
        busy = false;
        next = performance.now() + 500;
      });
    }
  }
}
const { number } = match.round;
console.log(`${winner} won a round after ${shots} shots; round ${number} follows`);
const had = before.get(winner) ?? 0;
assert(had || before.size < 20, "The standings are full, so a first win is not written. Run this against a new session.");
for (const end = Date.now() + 180_000; ((await standings()).get(winner) ?? 0) <= had; await sleep(3000)) {
  assert(Date.now() < end, "The win did not reach Stellar in three minutes");
}
console.log(`Stellar has it: ${home}`);
const f = mine();
if (f) await me.leave(f.seat).catch(() => {});
unfollow();
process.exit(0);
