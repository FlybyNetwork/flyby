// A player's way into the arena from their browser: a key of their own, a seat, and a life.

import { engineAddress, NoAnswer, NotTaken, openFlyby, pickRegion, refusal, type Region } from "@flyby/sdk";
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
let freed: Promise<unknown> | undefined;
/** Held while this window plays, as another one with the same key would steer the same player. */
const alone = async () => {
  if (!navigator.locks || release) return true;
  // The browser takes a moment to free what this page let go of.
  await freed;
  return new Promise<boolean>((may) => (freed = navigator.locks.request("holdfast", { ifAvailable: true }, (lock) => {
    may(Boolean(lock));
    return lock && new Promise<void>((done) => (release = done));
  })));
};

export interface Game { hub: string; operator: number; app: string; home: string; bots: string[] }
/** An arena of its own. `site` has that region's copy of this page, which says what runs there. */
export interface Arena extends Region { site: string }
/** Those this page was built with. */
export const ARENAS: Arena[] = JSON.parse(import.meta.env?.VITE_HOLDFAST_REGIONS || "[]");
/** `region` is the name of the one played in, if `enter` was given a list. `unhear` ends the news to its `on`, and that of no other. */
interface Seated { match: Match; player: Shooter; seat: number; bots: string[]; region?: string; stop(): void; unhear(): void }

const REGION = "holdfast-region";
/** Those that did not let the player in, for the next try to find another. */
const failed = new Set<string>();
/** Keeps the region for this visit, and in the page's address, so that whoever is sent it comes to the same arena. */
function keep(region: string) {
  failed.clear();
  sessionStorage.setItem(REGION, region);
  const here = new URL(location.href);
  here.searchParams.set("region", region);
  history.replaceState(history.state, "", here);
}

const answers = ({ site }: Arena) => fetch(`${site}/game.json`, { cache: "no-store", signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
/** Leaves `region` out of the next try, unless none of the others answers either: then it is the player's own line that is down. */
async function giveUp(where: string | Arena[], region?: string) {
  if (typeof where === "string" || !region) return;
  const others = await Promise.all(where.filter((r) => r.name !== region).map(answers));
  if (others.includes(true)) failed.add(region);
}

/** Opens the session at the one address, or that of the region asked for, kept or nearest. */
async function reach(where: string | Arena[]) {
  const { gateway, site, name } = await pick(where);
  const file = `${site}/game.json`;
  try {
    // Only the session this page was made for, whatever answers at the gateway's address.
    const game: Game = await fetch(file, { cache: "no-store", signal: AbortSignal.timeout(10_000) }).then((r) => r.json());
    const flyby = await openFlyby(gateway, { expect: game });
    return { flyby, game, file, region: name };
  } catch (e) {
    await giveUp(where, name);
    throw e;
  }
}

async function pick(where: string | Arena[]): Promise<{ gateway: string; site: string; name?: string }> {
  if (typeof where === "string") return { gateway: where, site: "" };
  // With nowhere else to go, this page is that of the one there is.
  if (where.length === 1) return { gateway: where[0]!.gateway, site: "" };
  if (where.every((r) => failed.has(r.name))) failed.clear();
  const left = where.filter((r) => !failed.has(r.name));
  return pickRegion(left, [new URLSearchParams(location.search).get("region"), sessionStorage.getItem(REGION)]);
}

/** Lets another window play, and this one start afresh. */
function letGo() {
  opened = undefined;
  release?.();
  release = undefined;
}

/** A page that asks to get in again after this long without news has lost its session. */
const SILENT_MS = 3000;
/** Where the game now played is named. */
let watched: string | undefined;
type Opened = Promise<{ match: Match; player: Shooter; fund(): Promise<void>; bots: string[]; region?: string; hear: Set<Watcher>; since: number; isUsed: boolean; stop(): void }>;
let opened: Opened | undefined;

/** Opens the session as the player presses play, for the `enter` that follows once the page is ready, which tells what goes wrong. */
export function ready(where: string | Arena[]) {
  if (opened) return;
  const before = [...failed];
  // The same region is asked again then, as the player has not been told of anything.
  open(where).catch(() => {
    failed.clear();
    before.forEach((region) => failed.add(region));
  });
}

/** The session and its news, once for as long as the page lives. */
function open(where: string | Arena[]): Opened {
  if (opened) return opened;
  const mine: Opened = begin(where).catch((e) => {
    // One that stopped by itself may have made room for another already.
    if (opened === mine) letGo();
    throw e;
  });
  return (opened = mine);
}

async function begin(where: string | Arena[]) {
  if (!(await alone())) throw new Error("You are playing in another window.");
  const { flyby, game, file, region } = await reach(where);
  const hear = new Set<Watcher>();
  const player = new Shooter(flyby, game.app, key());
  // While the match is read.
  let first: Promise<void> | undefined = player.fund();
  first.catch(() => {});
  const fund = () => {
    // Asked for again if that failed.
    const asked = first?.catch(() => player.fund()) ?? player.fund();
    first = undefined;
    return asked;
  };
  const match = new Match({
    shot: (s) => hear.forEach((on) => on.shot?.(s)), spawned: (n) => hear.forEach((on) => on.spawned?.(n)), seats: () => hear.forEach((on) => on.seats?.()),
    round: (...now) => hear.forEach((on) => on.round?.(...now)), connected: () => hear.forEach((on) => on.connected?.()),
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
  for (let waited = 0, last = performance.now(); !match.isRead; ) {
    const now = performance.now();
    // The time that a phone had the page stopped is none in which news could come.
    waited += Math.min(1000, now - last);
    last = now;
    if (waited > 10_000) {
      stop();
      await giveUp(where, region);
      throw new Error("No news comes from the session. Try again.");
    }
    await wait(10);
  }
  if (watched !== file) whenMoved(file, () => watched === file && location.reload(), game.app);
  watched = file;
  return { match, player, fund, bots: game.bots, region, hear, since: performance.now(), isUsed: false, stop };
}

/** Takes a seat and stands up in the arena, of the one session or of the region that suits. `on` hears of everything from then on, as do those of earlier calls. */
export async function enter(where: string | Arena[], on: Watcher): Promise<Seated> {
  // One that has gone silent is opened again, and given up for another region if it does not answer, or never went on since it was opened.
  const old = await opened?.catch(() => undefined);
  // A page that was busy for that long has yet to hear what came meanwhile.
  if (old && old.match.quiet() > SILENT_MS) await wait(50);
  if (old && old.match.quiet() > SILENT_MS) {
    const region = typeof where === "string" ? undefined : where.find((r) => r.name === old.region), stood = old.isUsed && performance.now() - old.since - old.match.quiet() < 1000;
    // Asked at once, or a line that comes back between the two would tell of one region and not of the other.
    const [answered] = region ? await Promise.all([answers(region), giveUp(where, region.name)]) : [];
    if (region && answered && !stood) failed.delete(region.name);
    // Not before that: another window may take its place, or a second try open the same one.
    // The line may have come back while they were asked.
    if (old.match.quiet() > SILENT_MS) old.stop();
    else if (region) failed.delete(region.name);
  }
  const session = await open(where);
  session.isUsed = true;
  const { match, player, bots, region, stop } = session;
  const seat = await stand(session).catch(async (e) => {
    stop();
    await giveUp(where, region);
    throw e;
  });
  if (region) keep(region);
  session.hear.add(on);
  return { match, player, seat, bots, region, stop, unhear: () => void session.hear.delete(on) };
}

async function stand({ match, player, fund }: { match: Match; player: Shooter; fund(): Promise<void> }): Promise<number> {
  const mine = () => [...match.fighters.values()].find((f) => f.name === player.name);
  // One who was here before has funds, and `join` tells if not.
  let unfunded: unknown;
  await fund().catch((e) => (unfunded = e, console.warn("No new funds:", e)));
  /** Whether they have a seat now. */
  const sit = (seat: number) => player.join(seat).then(() => true, (e) => {
    if (!refusal(e)) throw unfunded instanceof NotTaken && /session tokens/.test(e.message)
      ? new Error(unfunded.message.startsWith("Too many faucet") ? "Too many new players from your network. Try again in a few minutes." : `${unfunded.message}.`)
      : e;
    if (e.message === "WrongRoom") throw new Error("The arena is closed. Its winners went home to Stellar.");
    return e.message === "AlreadySeated";
  });
  // Nobody sits twice, so this only tells whether the arena still keeps wins.
  const before = mine()?.seat;
  if (before !== undefined) await sit((before + 1) % SEATS).catch((e) => {
    // A line that is down for a moment, or a crowd, costs whoever has a seat nothing, here and below.
    if (!(e instanceof NoAnswer || e instanceof NotTaken)) throw e;
  });
  const start = performance.now();
  /** Since when nothing they sent was taken. */
  let since: number | undefined;
  /** Sends a call, and tells what keeps it from being taken once that lasted long enough for them to read it. */
  const send = async (call: Promise<unknown>) => {
    const sent = performance.now();
    await call.then(() => (since = undefined), (e) => {
      // Whether this one was taken, nobody knows.
      if (e instanceof NoAnswer) return;
      if (!(e instanceof NotTaken)) return void (since = undefined);
      since ??= sent;
      if (performance.now() - since > 10_000) throw e;
    });
  };
  while (!mine()?.alive) {
    const was = mine()?.alive, waited = performance.now() - start, seat = mine()?.seat, now = match.now();
    if (seat === undefined) {
      if (waited > 5000) throw new Error("All the places are taken.");
      // Others may be quicker, and a computer player makes way for whoever came in.
      const { empty, away } = match.free();
      for (const seat of [...empty, ...away]) if (await sit(seat)) break;
    } else if (waited > 30_000) throw new Error("The session does not let you in. Try again.");
    else if (now >= match.round.starts && now < match.round.ends) await send(player.spawn(seat));
    else if (now > match.round.ends + 200) await send(player.end());
    // Between rounds there is nothing to send.
    else if (now < match.round.starts) since = undefined;
    // Less if the news of it is there.
    let isOver = false;
    void wait(100).then(() => (isOver = true));
    while (!isOver && mine()?.alive === was) await wait(10);
  }
  return mine()!.seat;
}
