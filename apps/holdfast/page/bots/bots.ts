// The computer players of a Holdfast session: Holdfast's own minds, playing through the calls and the news people have.

import { CROUCHED, Mind, type Now, type Point, TICK } from "./mind.ts";
import { COMPANY } from "../../src/arenas.ts";
import { cost, Dock, EYE, EYE_CROUCHED, LEASH, Path, PATH, whole } from "./rules.ts";

/** How good they are, 0 to 1: Holdfast draws its own from the whole range, 0.5 is their middle. */
const DIFFICULTY = 0.25;
const BEAT_MS = 15;
/** The least time between two steps of one bot. */
const STEP_MS = 50;
/** One who stands still only says that they are there. */
const STILL_MS = 400;
/** How far behind the newest news a person sees the others. */
const DELAY_MS = 120;
/** From death to coming back. */
export const BACK_MS = 3500;
/** More unanswered shots than this only keep a slow session busy. */
const FLYING = 8;
/** Without a home of their own, bots with nobody about would all roam the middle. */
const HOME = 2500;
/** How far a shot flies, and where Holdfast's bullet starts to need time: 420 metres a second from 50 metres on. */
const REACH = 18_000,
  INSTANT = 50,
  FLIGHT = 420;

interface Mark {
  time: number;
  at: Point;
  shot?: true;
}
/** Someone in the arena, as the session last said (Match in src/game.ts). */
export interface Fighter {
  seat: number;
  name: string;
  alive: boolean;
  health: number;
  armor: number;
  rounds: number;
  kills: number;
  shield: number;
  yaw: number;
  pitch: number;
  stance: number;
  trail: Mark[];
  /** How many corners of this life its steps have told. */
  told: number;
}
interface Arena {
  readonly fighters: ReadonlyMap<number, Fighter>;
  readonly round: { starts: number; ends: number };
  now(): number;
  here(): { name: string }[];
  free(): { empty: number[]; away: number[] };
  contested(): boolean;
  stays(seat: number): boolean;
}
interface Shot {
  seat: number;
  from: Point;
  hit?: { seat: number; health: number };
}
/** One player's calls (Shooter in src/game.ts). */
export interface Caller {
  readonly name: string;
  fund(): Promise<unknown>;
  join(seat: number): Promise<unknown>;
  leave(seat: number): Promise<unknown>;
  spawn(seat: number): Promise<unknown>;
  step(
    seat: number,
    first: number,
    path: Point[],
    yaw: number,
    pitch: number,
    stance: number,
    loaded: number,
  ): Promise<unknown>;
  fire(seat: number, path: Point[], ray: Point, seen: number, stance: number): Promise<unknown>;
  rounds(seat: number): Promise<number | undefined>;
  end(): Promise<unknown>;
}
export interface Options {
  /** Where someone was at a moment, by the contract's own sum (Match.placed). */
  placed(fighter: Fighter, then: number): Point;
  report(event: Record<string, unknown>): void;
  /** Whether a call failed because nothing more is taken for a while. */
  shut?(e: unknown): boolean;
  /** Whether the contract itself said no, which is part of the game. */
  refused?(e: unknown): boolean;
  /** Milliseconds, by a clock that only goes on. */
  clock?(): number;
  company?: number;
  difficulty?: number;
  /** All of them play, with nobody else there. */
  isAlone?: boolean;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One life of one bot: what its mind does, told to the session. */
class Body {
  readonly seat: number;
  /** The fighter it is, and the life. */
  readonly me: Fighter;
  readonly life: Mark[];
  #path: Path;
  #late: Point[] = [];
  /** The number in this life of the first corner not known to be taken. */
  #first = 0;
  #sending = false;
  #sentAt = 0;
  #told = "";
  #flying = 0;
  /** Where shots were fired since the last step that the session took. */
  #shots: Point[] = [];
  /** The session's time of the last reload in this life, which every step tells. */
  #loaded = 0;
  /** That of the last step that was taken: the session knows of no later reload. */
  #known = 0;
  readonly #bot: Bot;
  readonly #mind: Mind;
  readonly #dock: Dock;
  readonly #clock: () => number;

  constructor(bot: Bot, me: Fighter, mind: Mind, dock: Dock, clock: () => number) {
    [this.seat, this.me, this.life] = [me.seat, me, me.trail];
    this.#first = me.told;
    [this.#bot, this.#mind, this.#dock, this.#clock] = [bot, mind, dock, clock];
    const { at } = me.trail.at(-1)!;
    const home = { x: (Math.random() - 0.5) * 2 * HOME * 1.4, y: (Math.random() - 0.5) * 2 * HOME, z: 0 };
    mind.place(this.seat, { ...at, z: at.z + 5 }, me.yaw, home);
    this.#path = new Path(dock, at);
  }

  /** The end of the last step that the session took. */
  get #home() {
    return this.me.trail.findLast((mark) => !mark.shot)?.at;
  }

  /** After each tick of its mind; `seen` is the session's time of what it saw. */
  ticked(now: Now, seen: number) {
    this.#path.walked(now.at, now.grounded);
    if (this.#path.lost > 16) {
      this.#bot.losses.wall++;
      this.#path.lost = 0;
      this.#mind.put(this.seat, this.#path.last);
      return;
    }
    if (now.shot && !this.#fire(now, now.shot, seen)) this.#mind.rounds(this.seat, now.rounds + 1);
    if (now.reloads) this.#loaded = Math.round(seen);
  }

  /** Says where it is, if it is time. */
  tell({ yaw, pitch, stance }: Now) {
    if (this.#sending) return;
    const { x, y, z } = this.#path.last;
    const news = [x, y, z, yaw.toFixed(3), pitch.toFixed(3), stance].join();
    if (this.#clock() - this.#sentAt < (news === this.#told ? STILL_MS : STEP_MS)) return;
    this.#told = news;
    void this.#step(yaw, pitch, stance);
  }

  async #step(yaw: number, pitch: number, stance: number) {
    this.#sending = true;
    this.#sentAt = this.#clock();
    const before = this.#shots;
    // Those of one with no answer are told again, and the session leaves out what it has.
    const all = [...this.#late, ...this.#path.take()],
      told = all.slice(0, PATH),
      loaded = this.#loaded;
    this.#late = all;
    try {
      await this.#bot.caller.step(this.seat, this.#first, told, yaw, pitch, stance, loaded);
      this.#known = loaded;
      this.#late = all.slice(PATH);
      this.#first += told.length;
      this.#shots = this.#shots.filter((shot) => !before.includes(shot));
    } catch (e) {
      // It has another life since, or none.
      if (this.#bot.body !== this) return;
      if (why(e) === "BadStep" && this.#home) {
        this.#bot.losses.step++;
        this.#put(this.#home);
      } else if (why(e) === "Down") this.#bot.down(this);
      else if (why(e) !== "NotAllowed" && why(e) !== "RoundOver") this.#bot.lost("step", e);
    } finally {
      this.#sending = false;
    }
  }

  /** Back to where the session has it, on the floor below. */
  #put(last: Point) {
    const at = { ...last, z: this.#dock.floor(last) };
    this.#mind.put(this.seat, at);
    this.#first = Math.max(this.#first, this.me.told);
    this.#late = [at];
    this.#path = new Path(this.#dock, at);
  }

  /** Whether a shot from here is one the session takes, and leaves a way home past every shot, as the next step may have to go. */
  #near(at: Point) {
    const home = this.#home ?? at;
    if (!this.#dock.passes(home, at)) return false;
    const way = [...this.#shots, at, home];
    return way.reduce((sum, to, i) => sum + cost(way[i - 1] ?? home, to), 0) < 0.95 * LEASH;
  }

  #fire({ stance, far }: Now, { eye, way }: { eye: Point; way: Point }, seen: number) {
    const at = this.#path.last;
    if (this.#flying >= FLYING || !this.#near(at)) {
      this.#bot.losses.shot++;
      return false;
    }
    // The session's shot leaves from right over the feet: it meets the bot's own line where its target is.
    const from = { ...at, z: at.z + (stance & CROUCHED ? EYE_CROUCHED : EYE) },
      off = far ? far * 100 : REACH;
    const to = { x: eye.x + way.x * off - from.x, y: eye.y + way.y * off - from.y, z: eye.z + way.z * off - from.z };
    const long = REACH / Math.hypot(to.x, to.y, to.z);
    const ray = whole({ x: to.x * long, y: to.y * long, z: to.z * long });
    this.#flying++;
    this.#shots = [...this.#shots, at];
    // It led its target by the bullet's flight.
    this.#bot.caller.fire(this.seat, [at], ray, seen + (Math.max(0, far - INSTANT) / FLIGHT) * 1000, stance).then(
      () => {
        this.#flying--;
      },
      (e) => {
        this.#flying--;
        this.#shots = this.#shots.filter((shot) => shot !== at);
        return this.#refused(e);
      },
    );
    return true;
  }

  /** The session counts the rounds, and a call it refused changed nothing. */
  async #refused(e: unknown) {
    if (["Down", "NotAllowed", "RoundOver"].includes(why(e))) return;
    this.#bot.losses.shot++;
    if (why(e) !== "NotReady" && why(e) !== "BadStep") this.#bot.lost("shot", e);
    const left = await this.#bot.caller.rounds(this.seat).catch(() => undefined);
    if (left !== undefined && this.#known === this.#loaded && this.#bot.body === this)
      this.#mind.rounds(this.seat, Math.max(0, left - this.#flying));
  }
}

class Bot {
  readonly caller: Caller;
  body?: Body;
  /** Whether it was alive when last looked at. */
  up?: boolean;
  /** Calls refused, shots not sent, and walls that Holdfast and the session differ on. */
  readonly losses = { step: 0, wall: 0, shot: 0 };
  seat?: number;
  busy = false;
  /** Not before this does it make another call to sit, come back or leave. */
  next = 0;
  #deadSince?: { body: Body; at: number };
  #quiet = 0;
  readonly #clock: () => number;
  readonly #report: Options["report"];

  constructor(caller: Caller, clock: () => number, report: Options["report"]) {
    [this.caller, this.#clock, this.#report] = [caller, clock, report];
  }

  /** The session says that it is dead, though no shot did: it was silent for too long. */
  down(body: Body) {
    if (this.#deadSince?.body !== body) this.#deadSince = { body, at: this.#clock() };
  }

  /** A shot that says so may still be on its way, or it is back in a new life. */
  settle() {
    const { body, at } = this.#deadSince ?? {};
    if (!body || this.#clock() < at! + 300) return;
    this.#deadSince = undefined;
    if (this.body === body && body.me.trail === body.life) body.me.alive = false;
  }

  /** Told once in a while, as a session in trouble loses every call. */
  lost(what: string, e: unknown) {
    if (this.#clock() < this.#quiet) return;
    this.#quiet = this.#clock() + 10_000;
    this.#report({ kind: "lost", what, bot: this.caller.name, why: why(e) });
  }
}

/** Has the bots play while people do, in the seats those leave empty. */
export class Company {
  readonly bots: Bot[];
  readonly #arena: Arena;
  readonly #mind: Mind;
  readonly #dock: Dock;
  readonly #o: Options;
  readonly #clock: () => number;
  /** Shots as they came, until a person would see them. */
  #news: { at: number; shot: Shot }[] = [];
  /** Who each seat was last seen held by. */
  readonly #names = new Map<number, string>();
  #last: number;
  #owed = 0;
  #ending = 0;

  constructor(arena: Arena, mind: Mind, callers: Caller[], options: Options) {
    [this.#arena, this.#mind, this.#o] = [arena, mind, options];
    this.#dock = new Dock(mind.solids);
    this.#clock = options.clock ?? (() => performance.now());
    this.#last = this.#clock();
    this.bots = callers.map((c) => new Bot(c, this.#clock, options.report));
  }

  /** Runs until the function it gives back is called. */
  start() {
    const beat = setInterval(() => this.beat(), BEAT_MS);
    return () => clearInterval(beat);
  }

  /** To be told of every shot, as a page is. */
  shot(shot: Shot) {
    this.#news.push({ at: this.#clock() + DELAY_MS, shot });
  }

  beat() {
    const now = this.#clock();
    this.#owed = Math.min(0.25, this.#owed + (now - this.#last) / 1000);
    this.#last = now;
    this.#seats();
    const playing = this.bots.some((b) => b.body);
    for (; this.#owed >= TICK; this.#owed -= TICK)
      if (playing) this.#tick(this.#arena.now() - DELAY_MS - (this.#owed - TICK) * 1000);
    for (const { body } of this.bots) if (body) body.tell(this.#mind.read(body.seat));
  }

  #tick(seen: number) {
    const mind = this.#mind;
    for (const f of this.#arena.fighters.values()) {
      // Nobody can hurt them yet, and they come in unseen.
      if (!f.alive || this.#arena.now() < f.shield) mind.see(f.seat);
      else {
        const [at, was] = [this.#o.placed(f, seen), this.#o.placed(f, seen - 100)];
        mind.see(f.seat, {
          at,
          speed: { x: (at.x - was.x) * 10, y: (at.y - was.y) * 10, z: (at.z - was.z) * 10 },
          yaw: f.yaw,
          pitch: f.pitch,
          stance: f.stance,
        });
      }
    }
    while (this.#news.length && this.#news[0]!.at <= this.#clock()) this.#tell(this.#news.shift()!.shot);
    mind.tick();
    for (const { body } of this.bots) if (body) body.ticked(mind.read(body.seat), seen);
  }

  #tell({ seat, from, hit }: Shot) {
    this.#mind.shot(seat);
    if (!hit) return;
    const at = (n: number) => this.bots.find((b) => b.body?.seat === n);
    if (at(hit.seat)) this.#mind.struck(hit.seat, seat, from);
    if (!hit.health && at(seat)) this.#mind.killed(seat, hit.seat);
  }

  /** One of these at a time for each bot; a refused one is simply made again. */
  async #act(bot: Bot, work: Promise<unknown>) {
    bot.busy = true;
    let wait = 500;
    try {
      await work;
    } catch (e) {
      // The room went home to Stellar, or the session is full.
      const shut = why(e) === "WrongRoom" || this.#o.shut?.(e);
      if (shut) wait = 60_000;
      if (shut || !this.#o.refused?.(e)) this.#o.report({ kind: "retrying", bot: bot.caller.name, why: why(e) });
    } finally {
      bot.next = Math.max(bot.next, this.#clock() + wait);
      bot.busy = false;
    }
  }

  /** Who sits, lives and leaves. */
  #seats() {
    const arena = this.#arena,
      clock = this.#clock();
    const names = this.bots.map((b) => b.caller.name);
    const people = arena.here().filter((f) => !names.includes(f.name)).length;
    const { isAlone } = this.#o;
    const wanted = isAlone ? this.bots.length : people ? Math.max(0, (this.#o.company ?? COMPANY) - people) : 0;
    const { round } = arena,
      now = arena.now();
    const seats = new Map([...arena.fighters.values()].map((f) => [f.name, f.seat]));
    for (const seat of new Set([...this.#names.keys(), ...arena.fighters.keys()])) {
      const name = arena.fighters.get(seat)?.name;
      if (this.#names.get(seat) === name) continue;
      if (name) this.#names.set(seat, name);
      else this.#names.delete(seat);
      this.#mind.see(seat);
      this.#mind.forget(seat);
    }
    // A win is kept even if its winner closed the page.
    if ((people || isAlone || arena.contested()) && now > round.ends + 500 && clock > this.#ending && this.bots[0]) {
      this.#ending = clock + 2000;
      void this.#act(this.bots[0], this.bots[0].caller.end());
    }
    const { empty, away } = arena.free();
    const waiting = this.bots.slice(0, wanted).filter((b) => !seats.has(b.caller.name));
    this.bots.forEach((bot, i) => {
      const seat = seats.get(bot.caller.name);
      const idle = !bot.busy && bot.next < clock;
      if (bot.seat !== seat) {
        if (bot.seat !== undefined) this.#mind.gone(bot.seat);
        [bot.seat, bot.body, bot.up] = [seat, undefined, undefined];
        if (seat !== undefined) {
          const skill = Math.max(0, Math.min(1, (this.#o.difficulty ?? DIFFICULTY) + (Math.random() - 0.5) / 2));
          // The ranges Bot::new draws from: SKILL in rules/src/bot/character.rs, and 0.6 to 1 in rules/src/bot.rs.
          this.#mind.bot(seat, Math.floor(Math.random() * 2 ** 32), 0.25 + 0.35 * skill, 0.6 + 0.4 * skill);
        }
      }
      if (seat === undefined) {
        // Each its own: of the empty ones from the last, as people sit down from the first.
        const nth = waiting.indexOf(bot);
        const mine = empty.length ? empty.at(-1 - nth) : away[nth];
        if (idle && i < wanted && mine !== undefined)
          void this.#act(
            bot,
            bot.caller.fund().then(() => bot.caller.join(mine)),
          );
        return;
      }
      if (i >= wanted) {
        const stays = people > 0 && arena.stays(seat);
        if (idle && !stays) void this.#act(bot, bot.caller.leave(seat));
      }
      bot.settle();
      const me = arena.fighters.get(seat)!;
      const on = now >= round.starts && now < round.ends;
      if (me.alive && on) {
        if (bot.body?.me !== me || bot.body.life !== me.trail)
          bot.body = new Body(bot, me, this.#mind, this.#dock, this.#clock);
        bot.up = true;
        this.#mind.vitals(seat, true, me.health, me.armor);
      } else {
        if (bot.up) {
          bot.next = Math.max(bot.next, clock + BACK_MS);
          this.#mind.vitals(seat, false, 0, 0);
        }
        [bot.up, bot.body] = [false, undefined];
        if (idle && bot.next < clock && !me.alive && on && i < wanted) void this.#act(bot, bot.caller.spawn(seat));
      }
    });
  }
}
