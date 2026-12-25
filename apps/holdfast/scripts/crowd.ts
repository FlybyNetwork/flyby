// Times an arena full of players who step and shoot as the page does, through a gateway.
// Needs a gateway and the host running. Usage: node scripts/crowd.ts [gateway] [players] [seconds]

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, openFlyby, refusal } from "@flyby/sdk";
import { Body } from "../src/body.ts";
import { Bot, Ways } from "../src/bot.ts";
import { BACK_MS, Match, Shooter } from "../src/game.ts";

const url = process.argv[2] ?? "http://127.0.0.1:8787";
const [players = 8, seconds = 30] = process.argv.slice(3).map(Number);
const flyby = await openFlyby(url);
const { app } = JSON.parse(readFileSync(new URL("../public/game.json", import.meta.url), "utf8"));
const match = new Match();
const unfollow = match.follow(flyby, engineAddress(app));
while (!match.isRead) await sleep(100);

const failed = new Map<string, number>();
const times: number[] = [];
async function timed(name: string, work: Promise<unknown>) {
  const from = performance.now();
  try {
    await work;
    times.push(performance.now() - from);
  } catch (e) {
    const why = `${name}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`;
    failed.set(why, (failed.get(why) ?? 0) + 1);
    throw e;
  }
}
class Timed extends Shooter {
  override async step(...args: Parameters<Shooter["step"]>) {
    const sent = super.step(...args);
    await timed("step", sent);
    return sent;
  }
  override async fire(...args: Parameters<Shooter["fire"]>) {
    const sent = super.fire(...args);
    await timed("fire", sent);
    return sent;
  }
}

const ways = new Ways(match.blocks);
const seatOf = (bot: Bot) => [...match.fighters.values()].find((f) => f.name === bot.player.name);
const bots: Bot[] = [];
for (let i = 0; i < players; i++) {
  const bot = new Bot(match, ways, new Timed(flyby, app, randomBytes(32)));
  await bot.player.fund();
  for (const end = Date.now() + 30_000; !seatOf(bot); await sleep(200)) {
    if (Date.now() > end) throw new Error("No seat in half a minute");
    const { empty, away } = match.free();
    const seat = [...empty, ...away][0];
    // The host's players leave as these come in, and may take a seat first.
    if (seat !== undefined) await bot.player.join(seat).catch((e) => { if (!refusal(e)) throw e; });
  }
  bots.push(bot);
}

const status = async () => (await fetch(`${url}/status`)).json();
const { block: first } = await status();
const from = performance.now();
const next = new Map<Bot, number>();
for (let last = from; performance.now() < from + seconds * 1000; await sleep(16)) {
  const now = performance.now();
  const passed = Math.min(0.2, (now - last) / 1000);
  last = now;
  for (const bot of bots) {
    const f = seatOf(bot);
    if (!f) continue;
    if (f.alive) {
      if (!bot.up) bot.body = new Body(match, bot.player, f.seat, f.trail.at(-1)!.at, f.rounds);
      bot.up = true;
      bot.play(passed, match.round);
      continue;
    }
    if (bot.up) next.set(bot, now + BACK_MS);
    bot.up = false;
    if (now > (next.get(bot) ?? 0) && match.now() >= match.round.starts) {
      next.set(bot, now + 500);
      void bot.player.spawn(f.seat).catch((e) => refusal(e) || console.warn(String(e)));
    }
  }
}
const took = (performance.now() - from) / 1000;
const { block } = await status();
await sleep(3500);

times.sort((a, b) => a - b);
const at = (q: number) => times[Math.floor(q * (times.length - 1))]?.toFixed(0);
console.log(`${players} players, ${((block - first) / took).toFixed(0)} blocks a second, ${(times.length / took).toFixed(0)} steps and shots a second`);
console.log(`median ${at(0.5)} ms, p95 ${at(0.95)} ms, p99 ${at(0.99)} ms, worst ${at(1)} ms`);
console.log("not taken:", Object.fromEntries(failed));
for (const bot of bots) {
  const f = seatOf(bot);
  if (f) await bot.player.leave(f.seat).catch(() => {});
}
unfollow();
process.exit(0);
