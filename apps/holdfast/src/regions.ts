// Who plays in each region and how far away it is, read while a list of them is on the screen.

import { engineAddress, openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { type Arena, COMPANY, type Look, type Looks } from "./arenas.ts";
import { AWAY_MS } from "./game.ts";
import { Holdfast } from "./holdfast.ts";
import type { Game } from "./session.ts";

const { fighters } = Holdfast.v0_1;
/** The least time between two looks at a region. */
export const EVERY_MS = 2000;
/** How long a region may take to answer. */
const LATE_MS = 5000;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const late = () => wait(LATE_MS).then(() => Promise.reject(new Error("The region does not answer")));

/** Opens a region's session, and then reads its seats. */
function reader({ gateway, site }: Arena) {
  const open = async () => {
    const game: Game = await fetch(`${site}/game.json`, { cache: "no-store" }).then((r) => r.json());
    // In the background, so that a look keeps no far-off session at full speed.
    const { client } = await openFlyby(gateway, { background: true, expect: game });
    return { game, client };
  };
  let opened: ReturnType<typeof open> | undefined;
  const status = `${gateway}/status`;
  let ms = Number.POSITIVE_INFINITY;
  // By the browser's own clock, as a page that loads the game is late to hear of an answer.
  const timed = new PerformanceObserver((list) => {
    for (const { duration } of list.getEntriesByName(status)) ms = Math.min(ms, duration);
  });
  timed.observe({ type: "resource" });
  const read = async (): Promise<Look> => {
    try {
      const { game, client } = await (opened ??= open());
      const start = performance.now();
      const { full, closing } = await fetch(status, { cache: "no-store" }).then((r) => r.json());
      if (ms === Number.POSITIVE_INFINITY) ms = performance.now() - start;
      const { value } = await fighters.view({ client, address: engineAddress(game.app), args: undefined });
      const here = value.filter((f) => Number(f.away) < AWAY_MS).map((f) => toBase58(f.player));
      const people = here.filter((name) => !game.bots.includes(name));
      const isShut = Boolean(full || closing);
      // They come and go with the people, so this is how many whoever comes first would meet.
      const bots = isShut ? 0 : Math.min(game.bots.length, COMPANY - 1);
      return { people, bots, ms: Math.round(ms), isShut };
    } catch (e) {
      // It may be another session by now.
      opened = undefined;
      throw e;
    }
  };
  return { read, stop: () => timed.disconnect() };
}

/** Tells how each region stands until it is stopped, which is what it returns. A page that is hidden asks nothing. */
export function watch(arenas: Arena[], told: (looks: Looks) => void) {
  const looks = new Map<string, Look | null>();
  const stops: (() => void)[] = [];
  let stopped = false;
  for (const arena of arenas) {
    const { read, stop } = reader(arena);
    stops.push(stop);
    void (async () => {
      for (let missed = 0; !stopped; await wait(EVERY_MS)) {
        if (globalThis.document?.hidden) continue;
        const look = await Promise.race([read(), late()]).catch(() => null);
        if (stopped) return;
        missed = look ? 0 : missed + 1;
        // One lost answer of a region that is there says nothing.
        if (missed === 1 && looks.get(arena.name)) continue;
        looks.set(arena.name, look);
        told(looks);
      }
    })();
  }
  return () => {
    stopped = true;
    for (const stop of stops) stop();
  };
}
