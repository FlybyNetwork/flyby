// The session's side of the arena, for the page and for the computer players alike.

import { engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { past } from "../../past.ts";
import { decodeEvent, Engulf, engulf } from "./engulf.ts";
import type { Held, Kept } from "./life.ts";
import { type Dot, DOTS, type Piece, seatOf, SEATS, type Spot, STAKE, STOPPED_MS, type Wish } from "./rules.ts";

const { collect, endOf: ended, enter, ground, leave, owedTo: owed, round, seatOf: kept, sitters, standings, steer, wake } = Engulf.v0_1;
type Event = NonNullable<ReturnType<typeof decodeEvent>>;

/** A piece as a step tells it. `worth` is exact to a hundred of the smallest unit, as a radius is. */
export interface Seen extends Pick<Piece, "id" | "at" | "worth"> {
  joins: boolean;
}
/** One step of the arena. */
export interface Frame {
  /** The session's time in milliseconds. */
  time: number;
  /** By seat: the last call that counted, how long nobody can eat them, and how long they have been leaving. */
  players: Map<number, { call: number; safe: number; leaving?: number }>;
  pieces: Map<number, Seen>;
  lunges: Map<number, { way: Spot; left: number }>;
  viruses: { at: Spot; hits: number }[];
  shots: { from: Spot; way: Spot; left: number }[];
  dots: [number, Dot][];
}

/** Reads what the contract's `pack` wrote. */
export function unpack(time: number, bytes: Uint8Array): Frame {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const byte = () => view.getUint8(at++);
  const spot = () => ({ x: view.getInt16((at += 4) - 4), y: view.getInt16(at - 2) });
  const worth = () => view.getUint32((at += 4) - 4) * 100;
  const list = <T>(read: () => T) => Array.from({ length: byte() }, read);
  const players = new Map(list(() => {
    const [seat, call, safe, leaving] = [byte(), byte(), byte() * 100, byte()];
    return [seat, { call, safe, leaving: leaving === 255 ? undefined : leaving * 20 }] as const;
  }));
  const pieces = new Map(list(() => {
    const id = byte();
    return [id & 127, { id: id & 127, joins: id > 127, at: spot(), worth: worth() }] as const;
  }));
  const lunges = new Map(list(() => [byte(), { way: spot(), left: byte() * 2 }] as const));
  const viruses = list(() => ({ at: spot(), hits: byte() }));
  const shots = list(() => ({ from: spot(), way: spot(), left: byte() * 2 }));
  const dots = list(() => [byte(), { at: spot(), worth: worth() }] as [number, Dot]);
  return { time, players, pieces, lunges, viruses, shots, dots };
}

export interface Sitter { name: string; life: number; isIn: boolean }
export interface Round { number: number; ends: number; isOver: boolean }
/** The standings count in hundredths of an XLM. */
const CENT = 100_000;
/** An amount for people, rounded down as `xlm` does, but always as wide and quick enough for every cell in every frame. */
export const money = (worth: number) => (Math.floor(worth / CENT) / 100).toFixed(2);
/** What a life brought, to the hundredths that `money` shows. */
export const gain = (worth: number) => (Math.floor(worth / CENT) - STAKE / CENT) * CENT;

const WHYS = ["eaten", "left", "over", "back"] as const;
/** `back` is a stake that had waited for a round and was returned. */
export interface Gone { seat: number; name: string; why: (typeof WHYS)[number]; by: number; worth: number }

type Early = { event: Event; block: number }[];
export interface Watcher {
  step?(frame: Frame): void;
  out?(out: Gone): void;
  round?(round: Round, winner?: { name: string; worth: number }): void;
  seats?(): void;
  /** Everything was read afresh. */
  connected?(): void;
}

/** What goes on in the arena, as the session last said. */
export class Game {
  /** The latest steps, newest last. */
  readonly frames: Frame[] = [];
  readonly dots: Dot[] = Array.from({ length: DOTS }, () => ({ at: { x: 0, y: 0 }, worth: 0 }));
  sitters: (Sitter | undefined)[] = Array.from({ length: SEATS });
  round: Round = { number: 0, ends: 0, isOver: true };
  isRead = false;
  /** How much later than the quickest news a step comes at worst, lately. */
  late = 0;
  #ahead = Number.NEGATIVE_INFINITY;
  #heard = performance.now();
  #stepped = Number.POSITIVE_INFINITY;
  #held?: Early;
  #parts: Uint8Array[] = [];
  readonly #on: Watcher;

  constructor(on: Watcher = {}) {
    this.#on = on;
  }

  /** The session's clock, as of the news that came fastest. */
  now() {
    return performance.now() + (Number.isFinite(this.#ahead) ? this.#ahead : 0);
  }

  /** For how long the session has not shown that it goes on. */
  quiet() {
    return performance.now() - this.#heard;
  }

  /** Whether somebody sits there and yet no step comes, as in a session with no room left. */
  isStopped() {
    // A little longer than the contract asks, whose clock is the session's.
    return this.sitters.some(Boolean) && performance.now() - this.#stepped > STOPPED_MS + 500;
  }

  seatOf(name?: string) {
    return this.sitters.findIndex((one) => one && one.name === name);
  }

  /** What is in a seat: what its cell is worth, or the stake while it waits. */
  worthOf(seat: number) {
    const sitter = this.sitters[seat];
    if (!sitter?.isIn) return sitter ? STAKE : 0;
    return [...(this.frames.at(-1)?.pieces.values() ?? [])].reduce((sum, p) => (seatOf(p) === seat ? sum + p.worth : sum), 0);
  }

  follow(flyby: Flyby, app: ContractAddress) {
    const at = { client: flyby.client, address: app };
    return flyby.follow({
      contracts: [app],
      heard: () => void (this.#heard = performance.now()),
      connected: async () => {
        const held: Early = (this.#held = []);
        const halves = await Promise.all([0n, 1n].map((half) => ground.view({ ...at, args: { half } })));
        const [who, now] = [await sitters.view({ ...at, args: undefined }), await round.view({ ...at, args: undefined })];
        // A newer connection reads for itself.
        if (this.#held !== held) return;
        this.#held = undefined;
        this.#parts = [];
        for (const [n, half] of halves.entries()) {
          for (let i = 0; i < DOTS / 2; i++) this.dots[(n * DOTS) / 2 + i] = { at: { x: 0, y: 0 }, worth: 0 };
          const bytes = half.value as Uint8Array, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          for (let i = 0; i < bytes.length; i += 9) {
            this.dots[bytes[i]!] = { at: { x: view.getInt16(i + 1), y: view.getInt16(i + 3) }, worth: view.getUint32(i + 5) * 100 };
          }
        }
        this.sitters = who.value.map((s) => (s ? { name: toBase58(s.player), life: Number(s.life), isIn: s.is_in } : undefined));
        const [number, ends, isOver] = now.value as unknown as [bigint, bigint, boolean];
        this.round = { number: Number(number), ends: Number(ends), isOver };
        this.isRead = true;
        this.#stepped = performance.now();
        const first = Math.min(...halves.map((half) => Number(half.stateBlockHeight)));
        for (const { event, block } of held) if (block > first) this.#take(event);
        this.#on.seats?.();
        this.#on.connected?.();
      },
      take: (events) => {
        for (const { topics, data, block } of events) {
          const event = decodeEvent({ topics, data });
          if (!event) continue;
          if (this.#held) this.#held.push({ event, block });
          else this.#take(event);
        }
      },
    });
  }

  #take(event: Event) {
    if (event.name === "StepEvent") {
      const { time, is_last, data } = event.fields;
      this.#parts.push(data as Uint8Array);
      if (!is_last) return;
      const bytes = this.#parts.length > 1 ? Uint8Array.from(this.#parts.flatMap((part) => [...part])) : this.#parts[0]!;
      this.#parts = [];
      this.step(unpack(Number(time), bytes));
    } else if (event.name === "SeatEvent") {
      const { seat, life, player } = event.fields;
      // The first starts the steps.
      if (!this.sitters.some(Boolean)) this.#stepped = performance.now();
      this.sitters[Number(seat)] = { name: toBase58(player), life: Number(life), isIn: false };
      this.#on.seats?.();
    } else if (event.name === "OutEvent") {
      const { out, player } = event.fields, seat = Number(out.seat);
      this.sitters[seat] = undefined;
      this.#on.out?.({ seat, name: toBase58(player), why: WHYS[Number(out.why)]!, by: Number(out.by), worth: Number(out.worth) });
      this.#on.seats?.();
    } else if (event.name === "RoundEvent") {
      const { round, ends, is_over, winner } = event.fields;
      this.round = { number: Number(round), ends: Number(ends), isOver: is_over };
      this.#on.round?.(this.round, winner ? { name: toBase58(winner.player), worth: Number(winner.worth) * CENT } : undefined);
    }
  }

  /** Takes in a step, from the session or from a game that the page makes up. */
  step(frame: Frame) {
    this.#stepped = performance.now();
    const lead = frame.time - this.#stepped;
    // News is never early. What is lost of an old lead comes back slowly, as clocks drift.
    this.#ahead = Math.max(lead, Number.isFinite(this.#ahead) ? this.#ahead - 0.02 : lead);
    this.late = Math.max(this.#ahead - lead, this.late * 0.985);
    for (const [n, dot] of frame.dots) this.dots[n] = dot;
    let isNews = false;
    for (const seat of frame.players.keys()) {
      const one = this.sitters[seat];
      if (one && !one.isIn) isNews = one.isIn = true;
    }
    this.frames.push(frame);
    if (this.frames.length > 40) this.frames.shift();
    this.#on.step?.(frame);
    if (isNews) this.#on.seats?.();
  }
}

/** The calls of one who plays, with whatever key signs them. */
export const calls = {
  enter: (app: ContractAddress, seat: number) => enter.invocation(app, gas(), { seat: BigInt(seat) }),
  steer: (app: ContractAddress, { seat, life }: Held, call: number, { aim, splits, shots, leaves }: Wish) =>
    steer.invocation(app, gas(), {
      seat: BigInt(seat), life: BigInt(life), call: BigInt(call), aim: { x: BigInt(Math.round(aim.x)), y: BigInt(Math.round(aim.y)) }, splits: BigInt(splits), shots: BigInt(shots), leaves,
    }),
  collect: (app: ContractAddress, player: ContractAddress) => collect.invocation(app, gas(), { player }),
  leave: (app: ContractAddress) => leave.invocation(app, gas()),
  wake: (app: ContractAddress) => wake.invocation(app, gas()),
};
export const methods = { enter, steer, collect, leave, wake };
/** The calls that bring a player's money out of a session with no room left. */
export const WAYS_OUT = [leave, collect].map((method) => toBase58(method.entrypoint));

/** What the contract still owes a player, as a payment was refused. */
export async function owedTo(flyby: Flyby, app: ContractAddress, player: ContractAddress) {
  return (await owed.view({ client: flyby.client, address: app, args: { player } })).value as bigint;
}

/** What the contract has of a seat. */
export async function keptOf(flyby: Flyby, app: ContractAddress, seat: number): Promise<Kept | undefined> {
  const { value } = await kept.view({ client: flyby.client, address: app, args: { seat: BigInt(seat) } });
  if (!value) return;
  const { aim, leaves } = value;
  return { life: Number(value.life), call: Number(value.call), wish: { aim: { x: Number(aim.x), y: Number(aim.y) }, splits: Number(value.splits), shots: Number(value.shots), leaves } };
}

/** Whether one of `bots` is among the last eight who sat down: nothing else tells that whoever sends them is still there. */
export async function botsCame(flyby: Flyby, app: ContractAddress, bots: string[]) {
  const { SeatEvent } = engulf.v0_1;
  const last = await past(flyby.client, [SeatEvent.filter({ addresses: [app] })], (e) => SeatEvent.decode(e)?.fields.player, (seen) => seen.length >= 8, 6);
  return last.slice(0, 8).some((player) => bots.includes(toBase58(player)));
}

/** How a player's last life ended. */
export async function endOf(flyby: Flyby, app: ContractAddress, player: ContractAddress): Promise<(Gone & Held & { eater?: string }) | undefined> {
  const { value } = await ended.view({ client: flyby.client, address: app, args: { player } });
  if (!value) return;
  const { out, life, eater } = value;
  return {
    seat: Number(out.seat), life: Number(life), name: toBase58(player), why: WHYS[Number(out.why)]!, by: Number(out.by), worth: Number(out.worth), eater: eater ? toBase58(eater) : undefined,
  };
}

/** The best players, best first, as the session has them. */
export async function best(flyby: Flyby, app: ContractAddress) {
  const { value } = await standings.view({ client: flyby.client, address: app, args: undefined });
  return value.map((w) => ({ name: toBase58(w.player), worth: Number(w.worth) * CENT }));
}

/** Someone who plays with a session key and nothing else. */
export class Cell {
  readonly name: string;
  readonly address: ContractAddress;
  readonly wallet: ReturnType<Flyby["wallet"]>;
  readonly #app: ContractAddress;

  constructor(flyby: Flyby, app: string, key: Uint8Array) {
    this.#app = engineAddress(app);
    this.wallet = flyby.wallet(key);
    this.address = this.wallet.account.address;
    this.name = toBase58(this.address);
  }

  enter = (seat: number) => run(this.wallet, calls.enter(this.#app, seat), enter);
  steer = (life: Held, call: number, wish: Wish) => run(this.wallet, calls.steer(this.#app, life, call, wish), steer, 3000);
}
