// The session's side of a match, for the page and for the computer players alike.

import { engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { playAs } from "../../names.ts";
import { fund } from "../../storage.ts";
import { decodeEvent, Holdfast } from "./holdfast.ts";

/** In whole centimetres from the middle of the dock: east, south and up. */
export interface Point { x: number; y: number; z: number }

type News = { event: NonNullable<ReturnType<typeof decodeEvent>>; block: number };

// As in the contract.
export const SEATS = 8;
export const KILLS = 20;
export const WINNERS = 20;
export const HEALTH = 100;
export const ARMOR = 60;
export const MAGAZINE = 30;
export const SHOT_MS = 90;
/** With rounds left in the gun, and with none. */
export const RELOAD_MS = 2000;
export const EMPTY_MS = 2600;
/** A reload counts from its time as told, but from so long before it was told at most, and never from before the last
 * shot that arrived. The gun is ready so much sooner than that says, as calls bunch up on their way. */
export const TOLD_MS = 1500;
export const BUNCH_MS = 150;
export const BACK_MS = 3500;
export const SHIELD_MS = 3000;
export const AWAY_MS = 15_000;
/** How long after a hit health starts to come back, and how much of it a second. */
export const HEAL_MS = 5000;
export const HEAL = 20;
/** The most corners a call takes, and how far back a shot looks. */
export const PATH = 16;
export const REWIND_MS = 500;
export const REST_MS = 8000;
export const GLIDE_MS = 100;
/** What a player is doing, added up. Only the first means anything to the contract. */
export const CROUCHED = 1;
export const AIMING = 2;
export const SPRINTING = 4;
export const RELOADING = 8;
export const eye = (stance: number) => (stance & CROUCHED ? 121 : 162);

const { join, leave, spawn, step, fire, end, fighters, round, standings } = Holdfast.v0_1;

export const TURN = 2 * Math.PI;
export const toYaw = (angle: number) => BigInt(Math.round((angle / TURN) * 65536) & 65535);
export const fromYaw = (yaw: bigint | number) => (Number(yaw) / 65536) * TURN;

const wide = (p: Point) => ({ x: BigInt(p.x), y: BigInt(p.y), z: BigInt(p.z) });
const narrow = (p: { x: bigint | number; y: bigint | number; z: bigint | number }): Point =>
  ({ x: Number(p.x), y: Number(p.y), z: Number(p.z) });

export interface Fighter {
  seat: number;
  name: string;
  alive: boolean;
  /** By this clock, as the contract heals them. */
  readonly health: number;
  /** What the last hit left, and when it was. */
  left: number;
  hurt: number;
  armor: number;
  rounds: number;
  kills: number;
  deaths: number;
  shield: number;
  /** When there was last news of them, by this clock. */
  heard: number;
  /** Radians: 0 looks along -y, and to the left and up are more. */
  yaw: number;
  pitch: number;
  stance: number;
  /** Newest last: block times in milliseconds, where they were and, of a step, how they stood and looked. A `shot`
   * tells where they were too, until the next step. */
  trail: { time: number; at: Point; shot?: true; look?: { yaw: number; pitch: number; stance: number } }[];
  /** How many corners of this life their steps have told. */
  told: number;
}

export interface Round { number: number; starts: number; ends: number }
/** Zones are head 0, chest 1, stomach 2, leg 4. */
export interface Hit { seat: number; zone: number; damage: number; health: number; armor: number }
export interface Shot { seat: number; time: number; block: number; from: Point; to: Point; hit?: Hit }

export interface Watcher {
  shot?(shot: Shot): void;
  spawned?(seat: number): void;
  round?(winner: string | undefined, block: number, played: boolean): void;
  seats?(): void;
  /** Everything was read afresh. */
  connected?(): void;
}

/** Where someone was at a moment, by the contract's own sum. */
export function placed({ trail }: Pick<Fighter, "trail">, then: number): Point {
  let i = trail.length - 1;
  while (i > 0 && trail[i]!.time > then) i--;
  const [a, b] = [trail[i]!, trail[i + 1]];
  if (!b) return a.at;
  const start = Math.max(a.time, b.time - GLIDE_MS);
  const part = Math.max(0, Math.min(1, (then - start) / Math.max(1, b.time - start)));
  const mix = (a: number, b: number) => a + (b - a) * part;
  return { x: mix(a.at.x, b.at.x), y: mix(a.at.y, b.at.y), z: mix(a.at.z, b.at.z) };
}

/** How someone stood and looked at a moment, between the steps on either side of it. */
export function looked({ trail, yaw, pitch, stance }: Pick<Fighter, "trail" | "yaw" | "pitch" | "stance">, then: number) {
  const steps = trail.filter((m) => m.look), i = steps.filter((m) => m.time <= then).length - 1;
  const [a, b] = [steps[Math.max(i, 0)], steps[i + 1]];
  if (!a) return { yaw, pitch, stance };
  if (!b || a === b) return a.look!;
  const start = Math.max(a.time, b.time - GLIDE_MS);
  const part = Math.max(0, Math.min(1, (then - start) / Math.max(1, b.time - start)));
  const [from, to] = [a.look!, b.look!], turn = Math.atan2(Math.sin(to.yaw - from.yaw), Math.cos(to.yaw - from.yaw));
  return { yaw: from.yaw + turn * part, pitch: from.pitch + (to.pitch - from.pitch) * part, stance: part * 2 < 1 ? from.stance : to.stance };
}

const healed = (since: number) => Math.floor((Math.max(0, since - HEAL_MS) * HEAL) / 1000);
/** Someone whose health is worked out whenever it is asked for, and who is out once they are away, as the contract has it. */
function fighter(now: () => number, known: Omit<Fighter, "health">): Fighter {
  let up = known.alive;
  return Object.defineProperties(known as Fighter, {
    alive: { enumerable: true, get: () => up && now() < known.heard + AWAY_MS, set: (is: boolean) => void (up = is) },
    health: { enumerable: true, get: () => (known.left ? Math.min(HEALTH, known.left + healed(now() - known.hurt)) : 0) },
  });
}

/** What everyone in the arena is doing, as the session last said. */
export class Match {
  readonly fighters = new Map<number, Fighter>();
  round: Round = { number: 0, starts: 0, ends: 0 };
  /** Whether it knows who sits where. */
  isRead = false;
  /** How far the session's clock is ahead of this one, in milliseconds. */
  #ahead = Number.NEGATIVE_INFINITY;
  /** When the session last showed that it goes on. */
  #news = performance.now();
  /** What happened while everything is read afresh. */
  #held?: News[];
  /** The round that the kills shown are from. */
  #scored = 0;
  readonly #on: Watcher;
  readonly placed = placed;

  constructor(on: Watcher = {}) {
    this.#on = on;
  }

  /** Everyone but those who closed the page: anybody may take their seat. */
  here() {
    return [...this.fighters.values()].filter((f) => this.now() < f.heard + AWAY_MS);
  }

  /** Who is on the score list, best first. Someone who went away can still win with the kills they have. */
  scores() {
    const here = this.here();
    return [...this.fighters.values()]
      .filter((f) => f.kills > 0 || here.includes(f))
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
      .map((f) => ({ ...f, away: !here.includes(f) }));
  }

  /** The seats to sit down in. Those of players who are away can be had once all are taken,
   * the longest away first. */
  free() {
    const seats = Array.from({ length: SEATS }, (_, n) => n);
    const taken = new Set(this.here().map((f) => f.seat));
    const away = [...this.fighters.values()].filter((f) => !taken.has(f.seat)).sort((a, b) => a.heard - b.heard);
    return { empty: seats.filter((n) => !this.fighters.has(n)), away: away.map((f) => f.seat) };
  }

  /** Whether somebody could win the round. */
  contested() {
    return this.#scored === this.round.number && [...this.fighters.values()].some((f) => f.kills > 0);
  }

  /** Whether nobody has more kills in the round. Whoever leaves like that takes its win away from everyone. */
  leads(seat: number) {
    const kills = this.fighters.get(seat)?.kills ?? 0;
    return this.contested() && this.now() < this.round.ends && kills > 0 && ![...this.fighters.values()].some((f) => f.kills > kills);
  }

  /** Whether a computer player in this seat had better keep it than leave: it leads, and nobody needs the place. */
  stays(seat: number) {
    const { empty, away } = this.free();
    return this.leads(seat) && empty.length + away.length > 0;
  }

  /** The session's clock, as of the news that came fastest. */
  now() {
    return performance.now() + (Number.isFinite(this.#ahead) ? this.#ahead : 0);
  }

  /** For how long the session has not shown that it goes on, in milliseconds. It does so twice a second or more. */
  quiet() {
    return performance.now() - this.#news;
  }

  #told(time: number) {
    // News is never early. What is lost of an old lead comes back slowly, as clocks drift.
    // Not by the time of day, which somebody can set.
    this.#ahead = Math.max(time - performance.now(), this.#ahead - 0.05);
  }

  #sit(known: Omit<Fighter, "health">) {
    this.fighters.set(known.seat, fighter(() => this.now(), known));
  }

  follow(flyby: Flyby, app: ContractAddress) {
    const at = { client: flyby.client, address: app, args: undefined };
    return flyby.follow({
      contracts: [app],
      heard: () => void (this.#news = performance.now()),
      connected: async () => {
        const held: News[] = [];
        this.#held = held;
        // A round can end between these: the kills are from the first one then, or none.
        const before = await round.view(at);
        const all = await fighters.view(at);
        const now = await round.view(at);
        // Before the first step or shot, which nobody makes if this clock says that no round is on.
        const { blockTimepoint } = (await flyby.client.getBlockByHeight({ blockHeight: now.stateBlockHeight - 1n }))!;
        // A newer connection reads for itself.
        if (this.#held !== held) return;
        this.#held = undefined;
        const time = Number(BigInt(blockTimepoint) / 1_000_000n);
        this.#ahead = Number.NEGATIVE_INFINITY;
        this.#told(time);
        // Between rounds the session has no kills any more, but those of the last one are still to be read.
        const rests = this.#scored < this.round.number && Number(before.value.number) === this.round.number && time < Number(now.value.starts);
        const last = new Map(rests ? [...this.fighters.values()].map((f) => [f.name, f]) : []);
        // One that ended after everyone was read is still to be told.
        const ends = held.some(({ event, block }) => event.name === "RoundEvent" && block > all.stateBlockHeight);
        this.#begin(ends ? before.value : now.value);
        if (!rests) this.#scored = Number(before.value.number);
        this.fighters.clear();
        for (const f of all.value) {
          const [health, since] = [Number(f.health), Number(f.hurt)];
          const fired = f.alive && f.shot ? [{ time: Number(f.shot.time), at: narrow(f.shot.at), shot: true as const }] : [];
          this.#sit({
            seat: Number(f.seat),
            name: toBase58(f.player),
            alive: f.alive,
            left: health > 0 && health < HEALTH ? health - healed(since) : health,
            hurt: time - since,
            armor: Number(f.armor),
            rounds: Number(f.rounds),
            kills: last.get(toBase58(f.player))?.kills ?? Number(f.kills),
            deaths: last.get(toBase58(f.player))?.deaths ?? Number(f.deaths),
            // Until when is not said.
            shield: f.safe ? this.now() + SHIELD_MS : 0,
            heard: this.now() - Number(f.away),
            yaw: fromYaw(f.pose.yaw),
            pitch: fromYaw(f.pose.pitch),
            stance: Number(f.pose.stance),
            trail: [{ time: 0, at: narrow(f.pose.at) }, ...fired],
            told: Number(f.told),
          });
        }
        this.isRead = true;
        for (const { event, block } of held) if (block > all.stateBlockHeight) this.#take(event, block);
        this.#on.seats?.();
        this.#on.connected?.();
      },
      take: (events) => {
        for (const { topics, data, block } of events) {
          const event = decodeEvent({ topics, data });
          if (!event) continue;
          if (this.#held) this.#held.push({ event, block });
          else this.#take(event, block);
        }
      },
    });
  }

  #begin({ number, starts, ends }: { number: bigint | number; starts: bigint | number; ends: bigint | number }) {
    this.round = { number: Number(number), starts: Number(starts), ends: Number(ends) };
  }

  #take(event: News["event"], block: number) {
    if (event.name === "StepEvent") {
      const { seat, time, pose, told } = event.fields;
      const f = this.fighters.get(Number(seat));
      this.#told(Number(time));
      if (!f) return;
      const last = f.trail.at(-1)!;
      if (last.shot) f.trail.pop();
      const look = { yaw: fromYaw(pose.yaw), pitch: fromYaw(pose.pitch), stance: Number(pose.stance) };
      f.trail.push({ time: Number(time), at: narrow(pose.at), look });
      // In one block, the contract has them where they fired.
      if (last.shot && last.time >= Number(time)) f.trail.push(last);
      if (f.trail.length > 24) f.trail.shift();
      f.heard = this.now();
      f.told = Number(told);
      f.yaw = fromYaw(pose.yaw);
      f.pitch = fromYaw(pose.pitch);
      f.stance = Number(pose.stance);
    } else if (event.name === "ShotEvent") {
      const { seat, time, from, stance, to, hit, rounds } = event.fields;
      this.#told(Number(time));
      const shooter = this.fighters.get(Number(seat));
      if (shooter) {
        shooter.shield = 0;
        shooter.rounds = Number(rounds);
        shooter.stance = Number(stance);
        const feet = narrow(from);
        const last = shooter.trail.at(-1)!;
        // As the contract has it: they are where they fired, until their next step.
        if (last.shot) shooter.trail.pop();
        if (Number(time) >= shooter.trail.at(-1)!.time) shooter.trail.push({ time: Number(time), at: { ...feet, z: feet.z - eye(shooter.stance) }, shot: true });
      }
      const struck = hit && {
        seat: Number(hit.seat), zone: Number(hit.zone), damage: Number(hit.damage), health: Number(hit.health), armor: Number(hit.armor),
      };
      const other = struck && this.fighters.get(struck.seat);
      if (struck && other) {
        Object.assign(other, { left: struck.health, hurt: Number(time), armor: struck.armor });
        if (!struck.health) {
          other.alive = false;
          other.deaths++;
        }
      }
      // Also of one who left in that block, and is gone here.
      if (struck && !struck.health && shooter) shooter.kills++;
      this.#on.shot?.({ seat: Number(seat), time: Number(time), block, from: narrow(from), to: narrow(to), hit: struck ?? undefined });
      if (struck && !struck.health) this.#on.seats?.();
    } else if (event.name === "SpawnEvent") {
      const { seat, time, at, yaw, round } = event.fields;
      const f = this.fighters.get(Number(seat));
      this.#told(Number(time));
      // One in the very block that ended their round came too late.
      if (!f || Number(round) !== this.round.number) return;
      if (this.#scored !== this.round.number) {
        this.#scored = this.round.number;
        for (const g of this.fighters.values()) Object.assign(g, { kills: 0, deaths: 0 });
        this.#on.seats?.();
      }
      Object.assign(f, {
        alive: true, left: HEALTH, hurt: 0, armor: ARMOR, rounds: MAGAZINE, shield: Number(time) + SHIELD_MS, heard: this.now(),
        yaw: fromYaw(yaw), pitch: 0, stance: 0, told: 0,
      });
      f.trail = [{ time: Number(time), at: narrow(at) }];
      this.#on.spawned?.(f.seat);
    } else if (event.name === "SeatEvent") {
      const seat = Number(event.fields.seat);
      const player = event.fields.player;
      if (!player) this.fighters.delete(seat);
      else {
        this.#sit({
          seat, name: toBase58(player), alive: false, left: 0, hurt: 0, armor: 0, rounds: 0, kills: 0, deaths: 0, shield: 0, heard: this.now(),
          yaw: 0, pitch: 0, stance: 0,
          trail: [{ time: 0, at: { x: 0, y: 0, z: 0 } }],
          told: 0,
        });
      }
      this.#on.seats?.();
    } else if (event.name === "RoundEvent") {
      const played = this.contested();
      this.#begin(event.fields.round);
      this.#told(this.round.starts - REST_MS);
      // The scores stay to be read until the next round has its first player.
      for (const f of this.fighters.values()) f.alive = false;
      this.#on.round?.(event.fields.winner ? toBase58(event.fields.winner) : undefined, block, played);
      this.#on.seats?.();
    }
  }
}

/** Someone who plays: a session key and nothing else. */
export class Shooter {
  readonly name: string;
  readonly #wallet: ReturnType<Flyby["wallet"]>;
  readonly #flyby: Flyby;
  readonly #app: ContractAddress;

  constructor(flyby: Flyby, app: string, key: Uint8Array) {
    this.#flyby = flyby;
    this.#app = engineAddress(app);
    this.#wallet = flyby.wallet(key);
    this.name = toBase58(this.#wallet.account.address);
    playAs(flyby, this.#wallet);
  }

  /** Engine tokens to pay for the storage a player uses. */
  fund() {
    return fund(this.#flyby, this.#wallet.account.address);
  }

  join(seat: number) {
    return run(this.#wallet, join.invocation(this.#app, gas(), { seat: BigInt(seat) }), join);
  }

  leave(seat: number) {
    return run(this.#wallet, leave.invocation(this.#app, gas(), { seat: BigInt(seat) }), leave);
  }

  spawn(seat: number) {
    return run(this.#wallet, spawn.invocation(this.#app, gas(), { seat: BigInt(seat) }), spawn, 3000);
  }

  /**
   * Moves along `path`, whose first corner is number `first` of this life. Several may be on their way
   * at once, each with the corners of those before it that have no answer yet and at least one of its
   * own at the end, also if they only turn: one with nothing new counts as told and changes nothing.
   * `loaded` is the session's time of the last reload in this life, or 0. A reload is no call of its
   * own: every step tells it, so it cannot be lost.
   */
  step(seat: number, first: number, path: Point[], yaw: number, pitch: number, stance: number, loaded: number) {
    const args = {
      seat: BigInt(seat), first: BigInt(first), path: path.map(wide), yaw: toYaw(yaw), pitch: BigInt(Math.round((pitch / TURN) * 65536)), stance: BigInt(stance),
      loaded: BigInt(Math.max(0, Math.round(loaded))),
    };
    return run(this.#wallet, step.invocation(this.#app, gas(), args), step, 3000);
  }

  /**
   * Fires from the end of `path`, whose corners may begin before a step that is still on its way.
   * `seen` is the session's time of what was on the screen.
   */
  fire(seat: number, path: Point[], ray: Point, seen: number, stance: number) {
    const args = { seat: BigInt(seat), path: path.map(wide), ray: wide(ray), seen: BigInt(Math.max(0, Math.round(seen))), stance: BigInt(stance) };
    return run(this.#wallet, fire.invocation(this.#app, gas(), args), fire, 3000);
  }

  /** How many rounds the session says are left. */
  async rounds(seat: number) {
    const { value } = await fighters.view({ client: this.#flyby.client, address: this.#app, args: undefined });
    const mine = value.find((f) => Number(f.seat) === seat);
    return mine && Number(mine.rounds);
  }

  /** How many wins of `name` go to Stellar. None of someone new while the table is full and the last has as many. */
  async winsOf(name = this.name) {
    return (await best(this.#flyby, this.#app)).winners.find((one) => one.name === name)?.wins ?? 0;
  }

  /** Milliseconds to the session and back. */
  async ping() {
    const start = performance.now();
    await this.#flyby.client.getChainTip();
    return performance.now() - start;
  }

  /** Ends a round whose time is up. */
  end() {
    return run(this.#wallet, end.invocation(this.#app, gas()), end);
  }
}

/** The best players, best first, as the session has them. */
export async function best(flyby: Flyby, app: ContractAddress) {
  const { value, stateBlockHeight } = await standings.view({ client: flyby.client, address: app, args: undefined });
  return { block: Number(stateBlockHeight), winners: value.map((w) => ({ name: toBase58(w.player), wins: Number(w.wins) })) };
}
