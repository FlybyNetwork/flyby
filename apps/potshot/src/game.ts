// The session's side of a match, for the page and for the computer players alike.

import { engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import type { Block, Point } from "./arena.ts";
import { decodeEvent, Potshot } from "./potshot.ts";

// As in the contract.
export const SEATS = 8;
export const KILLS = 15;
export const HEALTH = 100;
export const MAGAZINE = 30;
export const SHOT_MS = 110;
export const RELOAD_MS = 1500;
export const BACK_MS = 2000;
export const SHIELD_MS = 1500;
export const AWAY_MS = 15_000;
export const GLIDE_MS = 100;
/** How far behind the newest news the others are drawn, so that there is always a next place to draw them towards. */
export const DELAY_MS = 120;
/** How far a shot flies. */
export const REACH = 6000;

const { join, leave, spawn, step, fire, reload, end, fighters, round, arena, standings } = Potshot.v0_1;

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
  health: number;
  rounds: number;
  kills: number;
  deaths: number;
  shield: number;
  /** When there was last news of them, by this clock. */
  heard: number;
  yaw: number;
  pitch: number;
  /** Newest last: block times in milliseconds, and where they were. */
  trail: { time: number; at: Point }[];
}

export interface Round { number: number; starts: number; ends: number }
export interface Shot { seat: number; from: Point; to: Point; hit?: { seat: number; head: boolean; health: number } }

export interface Watcher {
  shot?(shot: Shot): void;
  spawned?(seat: number): void;
  round?(winner: string | undefined, block: number): void;
  seats?(): void;
  /** Everything was read afresh. */
  connected?(): void;
}

/** What everyone in the arena is doing, as the session last said. */
export class Match {
  readonly fighters = new Map<number, Fighter>();
  round: Round = { number: 0, starts: 0, ends: 0 };
  blocks: Block[] = [];
  /** How far the session's clock is ahead of this one, in milliseconds. */
  #ahead = Number.NEGATIVE_INFINITY;
  readonly #on: Watcher;

  constructor(on: Watcher = {}) {
    this.#on = on;
  }

  /** Everyone but those who closed the page: anybody may take their seat. */
  here() {
    return [...this.fighters.values()].filter((f) => Date.now() < f.heard + AWAY_MS);
  }

  /** A seat to sit down in, if there is one. */
  free() {
    const taken = new Set(this.here().map((f) => f.seat));
    return Array.from({ length: SEATS }, (_, n) => n).filter((n) => !taken.has(n));
  }

  /** The session's clock, as of the news that came fastest. */
  now() {
    return Date.now() + (Number.isFinite(this.#ahead) ? this.#ahead : 0);
  }

  #told(time: number) {
    // News is never early. What is lost of an old lead comes back slowly, as clocks drift.
    this.#ahead = Math.max(time - Date.now(), this.#ahead - 0.05);
  }

  /** Where someone was at a moment, by the contract's own sum. */
  static placed(fighter: Fighter, then: number): Point {
    const { trail } = fighter;
    let i = trail.length - 1;
    while (i > 0 && trail[i]!.time > then) i--;
    const [a, b] = [trail[i]!, trail[i + 1]];
    if (!b) return a.at;
    const start = Math.max(a.time, b.time - GLIDE_MS);
    const part = Math.max(0, Math.min(1, (then - start) / Math.max(1, b.time - start)));
    const mix = (a: number, b: number) => a + (b - a) * part;
    return { x: mix(a.at.x, b.at.x), y: mix(a.at.y, b.at.y), z: mix(a.at.z, b.at.z) };
  }

  follow(flyby: Flyby, app: ContractAddress) {
    const at = { client: flyby.client, address: app, args: undefined };
    let moves = 0;
    return flyby.follow({
      contracts: [app],
      connected: async () => {
        if (!this.blocks.length) {
          this.blocks = (await arena.view(at)).value.map(({ low, high }) => ({ low: narrow(low), high: narrow(high) }));
        }
        this.#begin((await round.view(at)).value);
        // Someone who sits down during the read may be missing from it.
        for (let before = -1; before !== moves; ) {
          before = moves;
          const all = (await fighters.view(at)).value;
          this.fighters.clear();
          for (const f of all) {
            const seat = Number(f.seat);
            this.fighters.set(seat, {
              seat,
              name: toBase58(f.player),
              alive: f.alive,
              health: Number(f.health),
              rounds: Number(f.rounds),
              kills: Number(f.kills),
              deaths: Number(f.deaths),
              shield: 0,
              heard: Date.now(),
              yaw: fromYaw(f.pose.yaw),
              pitch: fromYaw(f.pose.pitch),
              trail: [{ time: 0, at: narrow(f.pose.at) }],
            });
          }
        }
        this.#on.seats?.();
        this.#on.connected?.();
      },
      take: (events) => {
        for (const { topics, data, block } of events) {
          const event = decodeEvent({ topics, data });
          if (event?.name === "SeatEvent") moves++;
          if (event) this.#take(event, block);
        }
      },
    });
  }

  #begin({ number, starts, ends }: { number: bigint | number; starts: bigint | number; ends: bigint | number }) {
    this.round = { number: Number(number), starts: Number(starts), ends: Number(ends) };
  }

  #take(event: NonNullable<ReturnType<typeof decodeEvent>>, block: number) {
    if (event.name === "StepEvent") {
      const { seat, time, pose } = event.fields;
      const f = this.fighters.get(Number(seat));
      this.#told(Number(time));
      if (!f) return;
      f.trail.push({ time: Number(time), at: narrow(pose.at) });
      if (f.trail.length > 24) f.trail.shift();
      f.heard = Date.now();
      f.yaw = fromYaw(pose.yaw);
      f.pitch = fromYaw(pose.pitch);
    } else if (event.name === "ShotEvent") {
      const { seat, from, to, hit } = event.fields;
      const shooter = this.fighters.get(Number(seat));
      if (shooter) {
        shooter.shield = 0;
        shooter.rounds = Math.max(0, shooter.rounds - 1);
      }
      const struck = hit && { seat: Number(hit.seat), head: hit.head, health: Number(hit.health) };
      const other = struck && this.fighters.get(struck.seat);
      if (struck && other) {
        other.health = struck.health;
        if (!struck.health && other.alive) {
          other.alive = false;
          other.deaths++;
          if (shooter) shooter.kills++;
        }
      }
      this.#on.shot?.({ seat: Number(seat), from: narrow(from), to: narrow(to), hit: struck ?? undefined });
      if (struck && !struck.health) this.#on.seats?.();
    } else if (event.name === "SpawnEvent") {
      const { seat, time, at } = event.fields;
      const f = this.fighters.get(Number(seat));
      this.#told(Number(time));
      if (!f) return;
      Object.assign(f, { alive: true, health: HEALTH, rounds: MAGAZINE, shield: Number(time) + SHIELD_MS, heard: Date.now() });
      f.trail = [{ time: Number(time), at: narrow(at) }];
      this.#on.spawned?.(f.seat);
    } else if (event.name === "SeatEvent") {
      const seat = Number(event.fields.seat);
      const player = event.fields.player;
      if (!player) this.fighters.delete(seat);
      else {
        this.fighters.set(seat, {
          seat, name: toBase58(player), alive: false, health: 0, rounds: 0, kills: 0, deaths: 0, shield: 0, heard: Date.now(), yaw: 0, pitch: 0,
          trail: [{ time: 0, at: { x: 0, y: 0, z: 0 } }],
        });
      }
      this.#on.seats?.();
    } else if (event.name === "RoundEvent") {
      this.#begin(event.fields.round);
      for (const f of this.fighters.values()) Object.assign(f, { kills: 0, deaths: 0, alive: false });
      this.#on.round?.(event.fields.winner ? toBase58(event.fields.winner) : undefined, block);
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
  }

  /** Engine tokens to pay for the storage a player uses. */
  fund() {
    return this.#flyby.faucet(this.#wallet.account.address);
  }

  join(seat: number) {
    return run(this.#wallet, join.invocation(this.#app, gas(), { seat: BigInt(seat) }), join);
  }

  leave(seat: number) {
    return run(this.#wallet, leave.invocation(this.#app, gas(), { seat: BigInt(seat) }), leave);
  }

  spawn(seat: number) {
    return run(this.#wallet, spawn.invocation(this.#app, gas(), { seat: BigInt(seat) }), spawn);
  }

  step(seat: number, path: Point[], yaw: number, pitch: number) {
    const args = { seat: BigInt(seat), path: path.map(wide), yaw: toYaw(yaw), pitch: BigInt(Math.round((pitch / TURN) * 65536)) };
    return run(this.#wallet, step.invocation(this.#app, gas(), args), step, 3000);
  }

  /** `seen` is the session's time of what was on the screen. */
  fire(seat: number, at: Point, ray: Point, seen: number) {
    const args = { seat: BigInt(seat), at: wide(at), ray: wide(ray), seen: BigInt(Math.round(seen)) };
    return run(this.#wallet, fire.invocation(this.#app, gas(), args), fire, 3000);
  }

  reload(seat: number) {
    return run(this.#wallet, reload.invocation(this.#app, gas(), { seat: BigInt(seat) }), reload);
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

/** Which way a player looks, as a ray of `REACH`. */
export function look(yaw: number, pitch: number): Point {
  const flat = Math.cos(pitch) * REACH;
  return { x: Math.round(Math.sin(yaw) * flat), y: Math.round(Math.cos(yaw) * flat), z: Math.round(Math.sin(pitch) * REACH) };
}
