// Someone's own body: walks at once, and tells the session about it as fast as it answers.

import type { Point } from "./arena.ts";
import { look, MAGAZINE, type Match, RELOAD_MS, type Shooter, SHOT_MS } from "./game.ts";
import { Path, whole } from "./path.ts";
import { type Keys, TICK, Walker } from "./walk.ts";

/** No faster than this, so that a step carries some way. */
const STEP_MS = 33;
/** One who stands still only says that they are there. */
const STILL_MS = 400;
/** The most corners the contract takes at once. */
const MOST = 16;

export class Body {
  readonly seat: number;
  readonly walker: Walker;
  yaw = 0;
  pitch = 0;
  rounds: number;
  /** Until when the gun is busy, by this clock. */
  busy = 0;
  reloading = false;
  /** Milliseconds the last shot took to be confirmed. */
  took = 0;
  #path: Path;
  #late: Point[] = [];
  #sending = false;
  #sentAt = 0;
  #spare = 0;
  #told = "";
  readonly #match: Match;
  readonly #player: Shooter;

  constructor(match: Match, player: Shooter, seat: number, at: Point, rounds: number) {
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
    if (performance.now() - this.#sentAt < (news === this.#told ? STILL_MS : STEP_MS)) return;
    this.#told = news;
    void this.#tell();
  }

  async #tell() {
    this.#sending = true;
    this.#sentAt = performance.now();
    const all = [...this.#late, ...this.#path.take()];
    this.#late = all.slice(MOST);
    try {
      await this.#player.step(this.seat, all.slice(0, MOST), this.yaw, this.pitch);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // Back to where the session has them.
      const at = this.me?.trail.at(-1)?.at;
      if (why === "BadStep" && at) this.#put(at);
      else if (why !== "Down" && why !== "RoundOver") console.warn("A step was lost:", e);
    } finally {
      this.#sending = false;
    }
  }

  #put(at: Point) {
    this.#late = [];
    this.walker.at = { ...at };
    this.walker.speed = { x: 0, y: 0, z: 0 };
    this.walker.landed = false;
    this.#path = new Path(this.#match.blocks, at);
  }

  /** Fires if the gun can; `seen` is the session's time of what is on the screen. */
  fire(seen: number, from = { yaw: this.yaw, pitch: this.pitch }) {
    const now = performance.now();
    if (now < this.busy) return false;
    this.reloading = false;
    if (!this.rounds) {
      this.reload();
      return false;
    }
    this.rounds--;
    this.busy = now + SHOT_MS;
    this.#player.fire(this.seat, whole(this.walker.at), look(from.yaw, from.pitch), seen).then(() => {
      this.took = performance.now() - now;
    }, (e) => {
      if (!["Down", "NotReady", "RoundOver"].includes(e.message)) console.warn("A shot was lost:", e);
    });
    return true;
  }

  reload() {
    const now = performance.now();
    if (now < this.busy || this.rounds === MAGAZINE) return false;
    this.reloading = true;
    this.busy = now + RELOAD_MS;
    this.rounds = MAGAZINE;
    this.#player.reload(this.seat).catch((e) => {
      // The session counts the rounds.
      this.busy = 0;
      this.rounds = this.me?.rounds ?? 0;
      if (!["Down", "NotReady", "RoundOver"].includes(e.message)) console.warn("Could not reload:", e);
    });
    return true;
  }
}
