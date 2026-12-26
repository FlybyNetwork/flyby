// Runs an Overgrow room through a public Flyby gateway: deploys the game on
// both sides once and opens its room. After that the game needs no host; this
// only adds a few computer players while a person is playing.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas } from "@flyby/sdk";
import { openRoom, type Room } from "../../room.ts";
import { load, save } from "../../saved.ts";
import { around, type Board, Gardener, type Players, ROUND, SEED_MS, SIDE, watch } from "../src/garden.ts";
import { Overgrow } from "../src/overgrow.ts";

const CODE = new URL("../../../contracts/engine/overgrow.rv32a", import.meta.url);
/** Bots fill the garden up to this many players. */
const COMPANY = 4;

export async function startHost(
  flyby: Flyby,
  file: string,
  report: (event: Record<string, unknown>) => void,
) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Room>(file, () => ({
    stellar: seed(),
    engine: seed(),
    bots: [seed(), seed(), seed()],
  }));
  const { port, tasks, random } = flyby.status;
  const { home, app } = await openRoom(flyby, saved, () => save(file, saved), report, {
    code: CODE,
    both: true,
    start: (home) => (at) =>
      Overgrow.v0_1.initialize.invocation(at, gas(), {
        config: { port: engineAddress(port), home, tasks: engineAddress(tasks), random: engineAddress(random) },
      }),
  });

  const bots = saved.bots.map((key) => new Gardener(flyby, app, Buffer.from(key, "hex")));
  const names = bots.map((b) => b.name);
  let players: Players = [];
  const busy = new Set<string>();
  const next = new Map<string, number>();

  /** One attempt at a time for each bot; a refused one is simply made again. */
  async function act(bot: Gardener, work: Promise<unknown>) {
    busy.add(bot.name);
    try {
      await work;
    } catch (e) {
      report({ kind: "retrying", bot: bot.name, why: e instanceof Error ? e.message : String(e) });
    } finally {
      next.set(bot.name, Date.now() + SEED_MS + Math.random() * 1500);
      busy.delete(bot.name);
    }
  }

  function play(board: Board) {
    const people = players.filter((p) => p && !names.includes(p)).length;
    if (!people) return;
    const wanted = Math.max(0, COMPANY - people);
    bots.slice(0, wanted).forEach((bot, i) => {
      if (busy.has(bot.name) || (next.get(bot.name) ?? 0) > Date.now()) return;
      const seat = players.indexOf(bot.name);
      if (seat < 0) {
        const free = players.flatMap((p, n) => (p ? [] : [n]));
        // From the far end, each its own, away from where people sit down.
        const mine = free.at(-1 - i);
        if (mine !== undefined) void act(bot, bot.join(mine));
      } else if (board.step < ROUND - 2) {
        void act(bot, bot.plant(seat, choose(board.cells, seat)));
      }
    });
  }

  const stop = watch(flyby, engineAddress(app), {
    grow: play,
    seats: (now) => {
      players = now;
    },
  });
  return { app, home, bots: names, stop };
}

/** The best of a few random spots: near its own plants, and full of others'. */
function choose(cells: Uint8Array, seat: number) {
  const spot = () => Math.floor(Math.random() * SIDE * SIDE);
  const worth = (cell: number) => {
    const near = around(cell, 2).map((c) => cells[c]);
    const own = near.filter((plant) => plant === seat + 1).length;
    return own > 5 ? near.length - own : 0;
  };
  return Array.from({ length: 12 }, spot).reduce((a, b) => (worth(b) > worth(a) ? b : a));
}
