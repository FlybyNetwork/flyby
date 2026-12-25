// A player's way into the arena from their browser: a key of their own, a seat, and a life.

import { engineAddress, NotTaken, openFlyby, refusal } from "@flyby/sdk";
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

/** Held while this window plays, as another one with the same key would steer the same player. */
const alone = () => new Promise<boolean>((may) => {
  if (!navigator.locks) return may(true);
  void navigator.locks.request("holdfast", { ifAvailable: true }, (lock) => {
    may(Boolean(lock));
    return lock && new Promise<void>(() => {});
  });
});

export interface Game { hub: string; operator: number; app: string; home: string; bots: string[] }
interface Seated { match: Match; player: Shooter; seat: number; bots: string[]; stop(): void }

let opened: Promise<{ match: Match; player: Shooter; bots: string[]; on: Watcher; stop(): void }> | undefined;

/** The session and its news, once for as long as the page lives. */
const open = (gateway: string) => (opened ??= (async () => {
  if (!(await alone())) throw new Error("You are playing in another window.");
  // Only the session this page was made for, whatever answers at the gateway's address.
  const game: Game = await fetch("/game.json", { cache: "no-store" }).then((r) => r.json());
  const flyby = await openFlyby(gateway, { expect: game });
  const on: Watcher = {};
  const match = new Match({
    shot: (s) => on.shot?.(s), spawned: (n) => on.spawned?.(n), seats: () => on.seats?.(),
    round: (...now) => on.round?.(...now), connected: () => on.connected?.(),
  });
  const stop = match.follow(flyby, engineAddress(game.app));
  whenMoved("/game.json", () => location.reload(), game.app);
  while (!match.isRead) await wait(50);
  return { match, player: new Shooter(flyby, game.app, key()), bots: game.bots, on, stop };
})().catch((e) => {
  opened = undefined;
  throw e;
}));

/** Takes a seat and stands up in the arena. `on` hears of everything from then on. */
export async function enter(gateway: string, on: Watcher): Promise<Seated> {
  const { match, player, bots, on: told, stop } = await open(gateway);
  const mine = () => [...match.fighters.values()].find((f) => f.name === player.name);
  // One who was here before has funds, and `join` tells if not.
  await player.fund().catch((e) => console.warn("No new funds:", e));
  if (!mine()) {
    const { empty, away } = match.free();
    for (const seat of [...empty, ...away]) {
      const done = await player.join(seat).then(() => true, (e) => {
        if (!refusal(e) || e.message === "WrongRoom") throw e;
        return e.message === "AlreadySeated";
      });
      if (done) break;
    }
  }
  for (let i = 0; !mine()?.alive; i++) {
    if (i > 300) throw new Error("All the places are taken.");
    const seat = mine()?.seat;
    const now = match.now();
    if (seat !== undefined && now >= match.round.starts && now < match.round.ends) {
      await player.spawn(seat).catch((e) => {
        if (e instanceof NotTaken) throw e;
      });
    } else if (seat !== undefined && now > match.round.ends + 200) await player.end().catch(() => {});
    await wait(100);
  }
  Object.assign(told, on);
  return { match, player, seat: mine()!.seat, bots, stop };
}
