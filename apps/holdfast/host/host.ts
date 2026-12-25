// Runs a Holdfast arena through a public Flyby gateway: deploys the game once and opens its room. After that the
// game needs no host; this only adds a few computer players while a person is playing.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, NotTaken, refusal } from "@flyby/sdk";
import { openRoom, type Room } from "../../room.ts";
import { load, save } from "../../saved.ts";
import { Body } from "../src/body.ts";
import { Bot, Ways } from "../src/bot.ts";
import { BACK_MS, Match, Shooter } from "../src/game.ts";
import { Holdfast } from "../src/holdfast.ts";

const CODE = new URL("../../../contracts/engine/holdfast.rv32a", import.meta.url);
/** Bots fill the arena up to this many players. */
const COMPANY = 4;
const BEAT_MS = 25;
/** Bots tell where they are half as often as people. */
const STEP_MS = 66;

export async function startHost(flyby: Flyby, file: string, report: (event: Record<string, unknown>) => void) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Room>(file, () => ({ stellar: seed(), engine: seed(), bots: [seed(), seed(), seed()] }));
  const { home, app } = await openRoom(flyby, saved, () => save(file, saved), report, {
    code: CODE,
    start: (home) => (at) =>
      Holdfast.v0_1.initialize.invocation(at, gas(), { config: { port: engineAddress(flyby.status.port), home } }),
  });

  const match = new Match();
  const unfollow = match.follow(flyby, engineAddress(app));
  // Whoever started this waits for it, and can only start it again once it is over.
  for (let i = 0; !match.isRead; i++) {
    if (i > 600) throw new Error("The session does not show the arena");
    await new Promise((done) => setTimeout(done, 100));
  }
  const ways = new Ways(match.blocks);
  const bots = saved.bots.map((key) => new Bot(match, ways, new Shooter(flyby, app, Buffer.from(key, "hex"))));
  const leave = keepCompany(match, bots, report);
  const stop = () => {
    leave();
    unfollow();
  };
  return { app, home, bots: bots.map((b) => b.player.name), stop };
}

/** Has them play while people do, in the seats those leave empty. */
export function keepCompany(match: Match, bots: Bot[], report: (event: Record<string, unknown>) => void) {
  const names = bots.map((b) => b.player.name);
  const busy = new Set<Bot>();
  const next = new Map<Bot, number>();
  const seatOf = (name: string) => [...match.fighters.values()].find((f) => f.name === name)?.seat;
  /** One of these at a time for each bot; a refused one is simply made again. */
  async function act(bot: Bot, work: Promise<unknown>) {
    busy.add(bot);
    let wait = 500;
    try {
      await work;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // The room went home to Stellar, and only a restart opens it again. Or the session is full.
      const shut = why === "WrongRoom" || e instanceof NotTaken;
      if (shut) wait = 60_000;
      if (shut || !refusal(e)) report({ kind: "retrying", bot: bot.player.name, why });
    } finally {
      next.set(bot, performance.now() + wait);
      busy.delete(bot);
    }
  }

  let last = performance.now();
  let ending = 0;
  const beat = setInterval(() => {
    const seconds = Math.min(0.2, (performance.now() - last) / 1000);
    last = performance.now();
    const people = match.here().filter((f) => !names.includes(f.name)).length;
    const wanted = people ? Math.max(0, COMPANY - people) : 0;
    const { round } = match;
    const now = match.now();
    // A win is kept even if its winner closed the page.
    if ((people || match.contested()) && now > round.ends + 500 && performance.now() > ending) {
      ending = performance.now() + 2000;
      void act(bots[0]!, bots[0]!.player.end());
    }
    const { empty, away } = match.free();
    const waiting = bots.slice(0, wanted).filter((bot) => seatOf(bot.player.name) === undefined);
    bots.forEach((bot, i) => {
      const seat = seatOf(bot.player.name);
      const idle = !busy.has(bot) && (next.get(bot) ?? 0) < performance.now();
      if (seat === undefined) {
        bot.body = undefined;
        // Each its own: of the empty ones from the last, as people sit down from the first.
        const nth = waiting.indexOf(bot);
        const mine = empty.length ? empty.at(-1 - nth) : away[nth];
        if (idle && i < wanted && mine !== undefined) void act(bot, bot.player.fund().then(() => bot.player.join(mine)));
        return;
      }
      if (i >= wanted) {
        const stays = people > 0 && match.stays(seat);
        if (idle && !stays) void act(bot, bot.player.leave(seat));
        if (!stays) return;
      }
      const me = match.fighters.get(seat)!;
      if (me.alive) {
        if (bot.body?.seat !== seat || !bot.up) {
          bot.body = new Body(match, bot.player, seat, me.trail.at(-1)!.at, me.rounds, STEP_MS);
          bot.up = true;
        }
        bot.play(seconds, round);
      } else {
        if (bot.up !== false) next.set(bot, performance.now() + BACK_MS);
        bot.up = false;
        if (idle && now >= round.starts && now < round.ends) void act(bot, bot.player.spawn(seat));
      }
    });
  }, BEAT_MS);
  return () => clearInterval(beat);
}
