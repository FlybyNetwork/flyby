// A player's way into the arena from their browser: a key of their own, a seat, and a life.

import { engineAddress, NotTaken, openFlyby, pickRegion, refusal, type Region } from "@flyby/sdk";
import { whenMoved } from "../../moved.ts";
import { Match, SEATS, Shooter, type Watcher } from "./game.ts";

const KEY = "holdfast-test-key";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Kept in the browser: it can do nothing but play. */
function key() {
  const saved = localStorage.getItem(KEY);
  if (saved) return Uint8Array.from(JSON.parse(saved));
  const fresh = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(KEY, JSON.stringify([...fresh]));
  return fresh;
}

let release: (() => void) | undefined;
/** Held while this window plays, as another one with the same key would steer the same player. */
const alone = () => new Promise<boolean>((may) => {
  if (!navigator.locks || release) return may(true);
  void navigator.locks.request("holdfast", { ifAvailable: true }, (lock) => {
    may(Boolean(lock));
    return lock && new Promise<void>((done) => (release = done));
  });
});

export interface Game { hub: string; operator: number; app: string; home: string; bots: string[] }
/** An arena of its own. `site` has that region's copy of this page, which says what runs there. */
export interface Arena extends Region { site: string }
/** Those this page was built with, if there are several to choose from. */
export const ARENAS: Arena[] = JSON.parse(import.meta.env?.VITE_HOLDFAST_REGIONS || "[]");
/** `region` is the name of the one played in, if `enter` was given a list. */
interface Seated { match: Match; player: Shooter; seat: number; bots: string[]; region?: string; stop(): void }

const REGION = "holdfast-region";
/** Keeps the region for this visit, and in the page's address, so that whoever is sent it comes to the same arena. */
function keep(region?: string) {
  const here = new URL(location.href);
  if (region) {
    sessionStorage.setItem(REGION, region);
    here.searchParams.set("region", region);
  } else {
    sessionStorage.removeItem(REGION);
    here.searchParams.delete("region");
  }
  history.replaceState(history.state, "", here);
}

/** Opens the session at the one address, or that of the region asked for, kept or nearest. */
async function reach(where: string | Arena[]) {
  const several = typeof where !== "string";
  const { gateway, site, name } = several
    ? await pickRegion(where, [new URLSearchParams(location.search).get("region"), sessionStorage.getItem(REGION)])
    : { gateway: where, site: "" };
  const file = `${site}/game.json`;
  try {
    // Only the session this page was made for, whatever answers at the gateway's address.
    const game: Game = await fetch(file, { cache: "no-store", signal: AbortSignal.timeout(10_000) }).then((r) => r.json());
    const flyby = await openFlyby(gateway, { expect: game });
    if (several) keep(name);
    return { flyby, game, file, region: name };
  } catch (e) {
    // The next try may find another region that answers.
    if (several) keep();
    throw e;
  }
}

/** Lets another window play, and this one start afresh. */
function letGo() {
  opened = undefined;
  release?.();
  release = undefined;
}

/** Where the game now played is named. */
let watched: string | undefined;
let opened: Promise<{ match: Match; player: Shooter; bots: string[]; region?: string; on: Watcher; stop(): void }> | undefined;

/** The session and its news, once for as long as the page lives. */
const open = (where: string | Arena[]) => (opened ??= (async () => {
  if (!(await alone())) throw new Error("You are playing in another window.");
  const { flyby, game, file, region } = await reach(where);
  const on: Watcher = {};
  const player = new Shooter(flyby, game.app, key());
  const match = new Match({
    shot: (s) => on.shot?.(s), spawned: (n) => on.spawned?.(n), seats: () => on.seats?.(),
    round: (...now) => on.round?.(...now), connected: () => on.connected?.(),
  });
  const unfollow = match.follow(flyby, engineAddress(game.app));
  let stopped = false;
  const stop = () => {
    // Two who failed to get in share it, and by now another may be open.
    if (stopped) return;
    stopped = true;
    unfollow();
    letGo();
  };
  for (let i = 0; !match.isRead; i++) {
    if (i > 200) {
      stop();
      throw new Error("No news comes from the session. Try again.");
    }
    await wait(50);
  }
  if (watched !== file) whenMoved(file, () => watched === file && location.reload(), game.app);
  watched = file;
  return { match, player, bots: game.bots, region, on, stop };
})().catch((e) => {
  letGo();
  throw e;
}));

/** Takes a seat and stands up in the arena, of the one session or of the region that suits. `on` hears of everything from then on. */
export async function enter(where: string | Arena[], on: Watcher): Promise<Seated> {
  const session = await open(where);
  const seat = await stand(session).catch((e) => {
    session.stop();
    throw e;
  });
  Object.assign(session.on, on);
  const { match, player, bots, region, stop } = session;
  return { match, player, seat, bots, region, stop };
}

async function stand({ match, player }: { match: Match; player: Shooter }): Promise<number> {
  const mine = () => [...match.fighters.values()].find((f) => f.name === player.name);
  // One who was here before has funds, and `join` tells if not.
  await player.fund().catch((e) => console.warn("No new funds:", e));
  /** Whether they have a seat now. */
  const sit = (seat: number) => player.join(seat).then(() => true, (e) => {
    if (!refusal(e)) throw e;
    if (e.message === "WrongRoom") throw new Error("The arena is closed. Its winners went home to Stellar.");
    return e.message === "AlreadySeated";
  });
  // Nobody sits twice, so this only tells whether the arena still keeps wins.
  const before = mine()?.seat;
  if (before !== undefined) await sit((before + 1) % SEATS);
  const start = performance.now();
  while (!mine()?.alive) {
    const waited = performance.now() - start, seat = mine()?.seat, now = match.now();
    if (seat === undefined) {
      if (waited > 5000) throw new Error("All the places are taken.");
      // Others may be quicker, and a computer player makes way for whoever came in.
      const { empty, away } = match.free();
      for (const seat of [...empty, ...away]) if (await sit(seat)) break;
    } else if (waited > 30_000) throw new Error("The session does not let you in. Try again.");
    else if (now >= match.round.starts && now < match.round.ends) {
      await player.spawn(seat).catch((e) => {
        if (e instanceof NotTaken) throw e;
      });
    } else if (now > match.round.ends + 200) await player.end().catch(() => {});
    await wait(100);
  }
  return mine()!.seat;
}
