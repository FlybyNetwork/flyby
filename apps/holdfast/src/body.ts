// Someone's own body: walks at once, and tells the session about it as fast as it answers.

import { NotTaken } from "@flyby/sdk";
import { COST, cost, floor, LEASH, passes, type Point } from "./arena.ts";
import { look, MAGAZINE, type Match, PATH, RELOAD_MS, type Shooter, SHOT_MS } from "./game.ts";
import { Path, whole } from "./path.ts";
import { type Keys, TICK, Walker } from "./walk.ts";

/** One who stands still only says that they are there. */
const STILL_MS = 400;

/** More unanswered shots than this only keep a slow session busy. */
const FLYING = 8;
/** About a frame of a slow screen. */
const LATE_MS = 35;

export class Body {
  readonly seat: number;
  readonly walker: Walker;
  yaw = 0;
  pitch = 0;
  rounds: number;
  /** Until when the gun is busy, by this clock. */
  busy = 0;
  reloading = false;
  /** Why the session takes no more steps, once it is full. */
  turnedAway?: NotTaken;
  /** Milliseconds the last shot took to be confirmed. */
  took = 0;
  #path: Path;
  #late: Point[] = [];
  #sending = false;
  #sentAt = 0;
  #spare = 0;
  #told = "";
  /** Shots on their way to the session. */
  #flying = 0;
  /** Where shots were fired since the last step that the session took. */
  #shots: Point[] = [];
  readonly #stepMs: number;
  readonly #match: Match;
  readonly #player: Shooter;

  /** `stepMs` is the least time between two steps, so that each carries some way. */
  constructor(match: Match, player: Shooter, seat: number, at: Point, rounds: number, stepMs = 33) {
    this.#stepMs = stepMs;
    this.#match = match;
    this.#player = player;
    this.seat = seat;
    this.rounds = rounds;
    this.walker = new Walker(match.blocks, at);
    this.#path = new Path(match.blocks, at);
  }

  get me() {
    return this.#match.fighters.get(this.seat);
  }

  /** The end of the last step that the session took. */
  get #home() {
    return this.me?.trail.findLast((mark) => !mark.shot)?.at;
  }

  /** Whether a shot from here is one the session takes, and leaves them a way home past every shot,
   * as the next step may have to go. */
  #near(at: Point) {
    const home = this.#home ?? at;
    if (!passes(this.#match.blocks, home, at)) return false;
    const way = [...this.#shots, at, home];
    return way.reduce((sum, to, i) => sum + cost(way[i - 1] ?? home, to), 0) < 0.95 * LEASH * COST;
  }

  /** Moves on by some seconds, and says so to the session if it is time. */
  move(seconds: number, keys: Keys) {
    this.#spare = Math.min(0.25, this.#spare + seconds);
    for (; this.#spare >= TICK; this.#spare -= TICK) {
      this.walker.tick(keys, this.yaw);
      this.#path.walked(this.walker.at, this.walker);
    }
    if (this.#sending) return;
    const { at } = this.walker;
    const news = [at.x, at.y, at.z, this.yaw, this.pitch].join();
    if (performance.now() - this.#sentAt < (news === this.#told ? STILL_MS : this.#stepMs)) return;
    this.#told = news;
    void this.#tell();
  }

  /** Runs once in a life, as a later one may already be under way. */
  #silent?: NodeJS.Timeout | number;
  async #tell() {
    this.#sending = true;
    this.#sentAt = performance.now();
    const [before, me, life] = [this.#shots, this.me, this.me?.trail];
    const all = [...this.#late, ...this.#path.take()];
    this.#late = all.slice(PATH);
    try {
      await this.#player.step(this.seat, all.slice(0, PATH), this.yaw, this.pitch);
      this.#shots = this.#shots.filter((shot) => !before.includes(shot));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // Back to where the session has them.
      if (why === "BadStep" && this.#home) this.#put(this.#home);
      else if (e instanceof NotTaken) this.turnedAway = e;
      // Silent for too long to still be there, if no shot says so in a moment: `spawn` brings them back.
      else if (why === "Down" && me) {
        this.#silent ??= setTimeout(() => {
          this.#silent = undefined;
          // They may be back in a new life, or the session was read again.
          if (this.me === me && me!.trail === life) me!.alive = false;
        }, 300);
      }
      else if (why !== "RoundOver") console.warn("A step was lost:", e);
    } finally {
      this.#sending = false;
    }
  }

  #put(last: Point) {
    // On the floor below, where the contract puts whoever was in the air for too long.
    const at = { ...last, z: floor(this.#match.blocks, last) };
    this.#late = [at];
    this.walker.at = { ...at };
    this.walker.speed = { x: 0, y: 0, z: 0 };
    this.walker.landed = true;
    this.#path = new Path(this.#match.blocks, at);
  }

  /** Fires if the gun can; `seen` is the session's time of what is on the screen. */
  fire(seen: number) {
    const now = performance.now();
    if (now < this.busy || this.#flying >= FLYING) return false;
    this.reloading = false;
    if (!this.rounds) {
      this.reload();
      return false;
    }
    const at = whole(this.walker.at);
    if (!this.#near(at)) return false;
    this.rounds--;
    // What a slow screen was late by, so that every gun fires as fast.
    this.busy = Math.max(this.busy, now - LATE_MS) + SHOT_MS;
    this.#flying++;
    this.#shots = [...this.#shots, at];
    this.#player.fire(this.seat, at, look(this.yaw, this.pitch), seen).then(() => {
      this.#flying--;
      this.took = performance.now() - now;
    }, (e) => {
      this.#flying--;
      this.#shots = this.#shots.filter((shot) => shot !== at);
      return this.#refused("A shot was lost:", e);
    });
    return true;
  }

  reload() {
    const now = performance.now();
    if (now < this.busy || this.rounds === MAGAZINE) return false;
    this.reloading = true;
    this.busy = now + RELOAD_MS;
    this.rounds = MAGAZINE;
    this.#player.reload(this.seat).then(() => {
      // The session does not announce it, and who comes back to this seat reads it there.
      const mine = this.#match.fighters.get(this.seat);
      if (mine) mine.rounds = MAGAZINE;
    }, (e) => {
      this.reloading = false;
      this.busy = 0;
      return this.#refused("Could not reload:", e);
    });
    return true;
  }

  /** The session counts the rounds, and a call it refused changed nothing. */
  async #refused(what: string, e: Error) {
    if (e.message === "Down" || e.message === "RoundOver") return;
    if (e.message !== "NotReady" && e.message !== "BadStep") console.warn(what, e);
    const left = await this.#player.rounds(this.seat).catch(() => undefined);
    // The count may be from before a reload that is under way.
    if (left !== undefined && !this.reloading) this.rounds = Math.max(0, left - this.#flying);
  }
}
