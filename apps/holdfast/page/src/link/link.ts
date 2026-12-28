// The contract in the shape of a match server. The page speaks to this Link as it would to such a server: the
// player's own seat is stepped here on the game's rules, tick for tick as the page predicts it, and told to the
// contract as whole places and shots; what the contract says of everyone comes back as the server's messages. Where
// the two differ the contract is right, and the page is moved, hurt or put back as by a server.
import { HEAL_MS, WINNERS } from "../../../src/game.ts";
import { wonRound } from "./firstWin.ts";
import { called, machines } from "./names.ts";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import { playerViews } from "../../rules/js/host.ts";
import { PORT_KEYS } from "../core/loadouts.ts";
import { kitOfKeys } from "../play/playerSim.ts";
import type { Link } from "../net/client.ts";
import {
  ABNORMAL,
  CLOSE,
  decodeClient,
  encodeServer,
  FIT_DOT,
  FLAGS,
  inputTick,
  MOVE_LEN,
  type Other,
  type Score,
  type ServerMsg,
  SNAPSHOT_EVERY,
  TICK_RATE,
  yawU16,
  ZONES,
} from "../net/protocol.ts";
import { hashBlock, LIFE_SHOTS, type OwnRules, ownRules, putMove } from "../net/rules.ts";
import { WEAPONS } from "../sim/weapons.ts";
import { net, ruled, say } from "./chip.ts";
import { type Block, clear, floor, passes, type Point, rest, struck } from "./solid.ts";

interface Look {
  yaw: number;
  pitch: number;
  stance: number;
}
interface Mark {
  time: number;
  at: Point;
  shot?: true;
  look?: Look;
}
/** Someone in the arena, as the contract last said. */
export interface Fighter {
  seat: number;
  name: string;
  alive: boolean;
  health: number;
  armor: number;
  rounds: number;
  kills: number;
  deaths: number;
  shield: number;
  /** The session's time of the last hit they took in this life. */
  hurt: number;
  yaw: number;
  pitch: number;
  stance: number;
  trail: Mark[];
  /** How many corners of this life their steps have told. */
  told: number;
}
interface ShotSeen {
  seat: number;
  time: number;
  block: number;
  from: Point;
  to: Point;
  hit?: { seat: number; zone: number; damage: number; health: number; armor: number };
}
export interface Told {
  shot(shot: ShotSeen): void;
  spawned(seat: number): void;
  round(winner?: string): void;
  seats(): void;
  /** All of it was read afresh: what happened since the last news is told by nothing else. */
  connected(): void;
}
export interface Win {
  name: string;
  /** How many they have with it. */
  wins: number;
}
/** The contract, as the page's own client of it has it. */
export interface Field {
  /** The arena's, if the page knows more than one. */
  readonly region?: string;
  /** The page at an explorer of the contract on Stellar that keeps the wins. */
  readonly winners?: string;
  /** How many wins of this player that contract keeps. */
  winsOf(name: string): Promise<number>;
  /** The page of the transaction that brought a win there, once it did. */
  landed?(win: Win, isOver: () => boolean): Promise<string | undefined>;
  now(): number;
  /** For how long the session has not shown that it goes on, in milliseconds. It does so twice a second or more. */
  quiet?(): number;
  readonly round: { number: number; starts: number; ends: number };
  readonly fighters: ReadonlyMap<number, Fighter>;
  /** Everyone who is there. */
  here(): Fighter[];
  placed(fighter: Fighter, then: number): Point;
  tell(told: Told): void;
  /** This link needs no more news. */
  left?(): void;
}
export interface Player {
  readonly name: string;
  spawn(seat: number): Promise<unknown>;
  /** `loaded` is the session's time of the last reload in this life, or 0. */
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
  end(): Promise<unknown>;
  /** Milliseconds to the session and back. */
  ping?(): Promise<number>;
  leave?(seat: number): Promise<unknown>;
}

export const KILLS = 20,
  BACK_MS = 3500,
  REWIND_MS = 500,
  BUNCH_MS = 150,
  TOLD_MS = 1500,
  MAGAZINE = 30;
const REACH = 15_000,
  PATH = 16,
  ASTRAY = 150;
/** The least time between two steps, which leaves the contract each place, and how many may be on their way at once;
 *  one who stands still only says that they are there. With all of those out there is one more now and then: the
 *  line may have lost them. */
const STEP_MS = 40,
  FLYING = 8,
  STILL_MS = 400,
  PROBE_MS = 100,
  SPAWN_MS = 400;
/** How long the news of a win waits to hear whether Stellar keeps it. */
const KEPT_MS = 1000;
/** How long a page that is left waits for one answer that its player may go. */
const SOON_MS = 1000;
/** A shot is given up on after 3 s (the client's `fire`), and its ruling may still be on the way then. */
const GONE_MS = 4000;
/** A session that shows no sign of itself for this long is one the page is told no more of. It says that the link is lost 3 s after that (SILENT_MS). */
const QUIET_MS = 1500;
/** So is one that answers no call for this long, whatever else it tells. A call has 3 s until it counts as not answered. */
const DEAF_MS = 4000,
  UNSURE_MS = 1000,
  UNHEARD = ["NoAnswer", "NotTaken"];
const ONCE: ReadonlySet<ServerMsg["kind"]> = new Set(["hit", "damaged", "kill", "back", "shield"] as const);
/** A ruling this many cm off every shot on its way is about none of them: one given up on, ruled late. */
const ASIDE = 100;
/** How long steps may go on being refused, as the ones after may yet be taken, before the player is put back; and how
 *  long one of those may take. */
const LOST_MS = 250,
  LATE_MS = 500;
/** With no news for this long the line stands still, or the session does: it tells twice a second that it goes on. */
const STOOD_MS = 650,
  HEARD_MS = 200;
/** How far behind the news the others are shown to the page, which adds a few ticks of its own: as little as leaves
 *  most steps time to come before they are needed, so that nobody stops and jumps. */
const BEHIND_MS = 60,
  MOST_BEHIND_MS = 220;
/** The contract glides between two places for no longer than this (GLIDE_MS). */
const GLIDE_MS = 100;
/** Ticks waited for an input that has not come before the page is taken to have jumped over them. */
const PATIENCE = 24;
const LEVEL = [576, -9.6, 140] as const;
const toField = (x: number, y: number, z: number): Point => ({
  x: Math.round((x - LEVEL[0]) * 100),
  y: Math.round((z - LEVEL[2]) * 100),
  z: Math.round((y - LEVEL[1]) * 100),
});
export const toWorld = (p: Point): [number, number, number] => [
  LEVEL[0] + p.x / 100,
  LEVEL[1] + p.z / 100,
  LEVEL[2] + p.y / 100,
];
const toWay = (dx: number, dy: number, dz: number): Point => ({
  x: Math.round(dx * REACH),
  y: Math.round(dz * REACH),
  z: Math.round(dy * REACH),
});
const HEALTH = 33,
  ARMOR = 34,
  DEAD = 35,
  YAW = 37,
  PITCH = 38,
  STANCE = 6,
  SPRINTING = 9,
  ADS = 32,
  RELOADING = 45,
  CALM = 293,
  WHOLE = 294,
  CALM_MOST = 5 * TICK_RATE;
export const CROUCHED = 1,
  AIMING = 2,
  SPRINTS = 4,
  RELOADS = 8;
const WARDEN = WEAPONS.findIndex((w) => w.id === "warden");
/** From the address alone: a page that got in again knows its player by it, and by the arena's name whether it is the same one. */
const number = (name: string) => {
  let h = 0x811c9dc5;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return h >>> 0;
};
const pitchU16 = (p: number) => Math.round(((p + Math.PI / 2) / Math.PI) * 65535) & 0xffff;
const sameStart = (a: Point, b: Point) => a.x === b.x && a.y === b.y && a.z === b.z;

/** Turns the ticks' places into few that the contract takes, whole and in order. */
class Path {
  sent: Point;
  #last: Point;
  #high = false;
  #corners: Point[] = [];
  readonly #blocks: Block[];
  constructor(blocks: Block[], at: Point) {
    this.#blocks = blocks;
    this.sent = this.#last = at;
  }
  walked(at: Point) {
    for (const to of this.#way(at)) this.#to(to);
  }
  /** A climb leans into the wall before the feet are over it: to the contract it goes straight up, and then across. */
  #way(at: Point): Point[] {
    const last = this.#last,
      ok = (a: Point, b: Point) => passes(this.#blocks, a, b),
      up = { ...last, z: at.z },
      over = { ...at, z: last.z };
    if (ok(last, at)) return [at];
    if (ok(last, up)) {
      if (ok(up, at)) return [up, at];
      if (at.z > last.z) return [up];
    }
    return ok(last, over) && ok(over, at) ? [over, at] : [];
  }
  #to(at: Point) {
    const from = this.#corners.at(-1) ?? this.sent,
      high = at.z > floor(this.#blocks, at) + 1;
    // The contract measures each jump from where it left the ground, and sees a landing only at its own place.
    if (high && !this.#high) this.#corners.push(this.#last);
    else if (!passes(this.#blocks, from, at)) this.#corners.push(this.#last);
    if (!high && this.#high) this.#corners.push(at);
    this.#high = high;
    this.#last = at;
  }
  /** How far a player at `at` is from the last place that could be told. */
  astray(at: Point) {
    return Math.hypot(at.x - this.#last.x, at.y - this.#last.y, at.z - this.#last.z);
  }
  /** The corners not yet told, and the newest place. */
  peek() {
    return [...this.#corners, this.#last];
  }
  take() {
    const places = [...this.#corners.splice(0), this.#last];
    this.sent = this.#last;
    return places.filter((p, i) => !i || !sameStart(p, places[i - 1]!));
  }
}

/** A shot on its way: the time that was on the screen, and whom it hit there, if the contract is sure to see it the same. */
interface Flying {
  tick: number;
  at: number;
  sent: number;
  seen: number;
  ray: Point;
  way: Point[];
  hit?: number;
  eye?: Point;
  was?: Point;
  /** The most that it may take from each. */
  may?: Map<number, number>;
}

/** Whether it is known how someone stood at `then`, not only where they were last seen before they went on. */
export function known({ trail }: Pick<Fighter, "trail">, then: number): boolean {
  const last = trail.at(-1)!,
    since = then - last.time,
    [first, next] = trail;
  // A place read afresh says nothing of how they came there.
  if (next && !first!.look && !first!.shot && then < next.time) return false;
  // One on the move tells of it at every step; one who stands still, now and then. A shot's mark is where they were, not that they stand.
  return (
    since <= 0 ||
    since <
      (trail
        .filter((m) => m.look)
        .slice(-2)
        .every((m) => sameStart(m.at, last.at))
        ? STILL_MS + 100
        : STEP_MS / 2)
  );
}

/** Which of the shots on their way was ruled to go `from` here `to` there. Not simply the first: word that an earlier one was refused can come after. */
export function shotOf<T extends { eye?: Point; ray: Point }>(
  flying: T[],
  from: Point,
  to: Point,
  late: (shot: T) => number = () => 0,
): T | undefined {
  const way = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  const off = flying.map(({ eye = from, ray }) => {
    const long = Math.hypot(ray.x, ray.y, ray.z) || 1,
      along = (way.x * ray.x + way.y * ray.y + way.z * ray.z) / long;
    const aside = Math.hypot(
      way.x - (ray.x / long) * along,
      way.y - (ray.y / long) * along,
      way.z - (ray.z / long) * along,
    );
    return aside + Math.max(0, -along) + Math.hypot(eye.x - from.x, eye.y - from.y, eye.z - from.z);
  });
  // Of those that are as near as whole centimetres tell, the one that is due: one before it may have got lost.
  const near = flying.filter((_, i) => off[i]! < ASIDE && off[i]! <= Math.min(...off) + 2),
    least = Math.min(...near.map(late));
  return near.find((shot) => late(shot) === least);
}

/** Whether a shot that is ruled on at `then` can still hit someone, `owed` what shots before it that are on their way will take from them. */
export const standing = (f: Pick<Fighter, "alive" | "shield" | "health" | "armor">, then: number, owed: number) =>
  f.alive && f.shield <= then && f.health + f.armor > owed;

/** How far behind the others have to be shown for their steps to come in time. */
export class Delay {
  ms = BEHIND_MS;
  #late: { at: number; ms: number }[] = [];
  /** A step of time `time` came at `now`, on the session's clock, after one of `before`. */
  heard(now: number, time: number, before: number) {
    this.#late.push({ at: now, ms: now - time + Math.min(time - before, GLIDE_MS) });
  }
  /** Some ms have gone by. Slower or faster by no more than a tenth, which nobody sees. */
  passed(now: number, ms: number) {
    this.#late = this.#late.filter((l) => l.at > now - 4000);
    if (this.#late.length < 8) return;
    const sorted = this.#late.map((l) => l.ms).sort((a, b) => a - b),
      want = Math.max(BEHIND_MS, Math.min(MOST_BEHIND_MS, sorted[Math.floor(sorted.length * 0.95)]!));
    this.ms += Math.max(-ms / 40, Math.min(ms / 10, want - this.ms));
  }
}

/** How someone stood and looked at a moment, between the steps on either side of it. */
export function looked(
  { trail, yaw, pitch, stance }: Pick<Fighter, "trail" | "yaw" | "pitch" | "stance">,
  then: number,
): Look {
  const steps = trail.filter((m) => m.look),
    i = steps.filter((m) => m.time <= then).length - 1,
    a = steps[Math.max(i, 0)],
    b = steps[i + 1];
  if (!a) return { yaw, pitch, stance };
  if (!b || a === b) return a.look!;
  const start = Math.max(a.time, b.time - GLIDE_MS),
    part = Math.max(0, Math.min(1, (then - start) / Math.max(1, b.time - start)));
  const [from, to] = [a.look!, b.look!],
    turn = Math.atan2(Math.sin(to.yaw - from.yaw), Math.cos(to.yaw - from.yaw));
  return {
    yaw: from.yaw + turn * part,
    pitch: from.pitch + (to.pitch - from.pitch) * part,
    stance: part * 2 < 1 ? from.stance : to.stance,
  };
}

interface Counts {
  behind: number;
  stopped: number;
  seen: number;
  steps: number;
  refused: Record<string, number>;
  shots: number;
  hits: number;
  putBack: number;
  guessed: number;
  wrong: number;
  waited: number;
  tookMs: number;
  bad: object[];
}

export class ContractLink implements Link {
  onmessage: ((b: Uint8Array) => void) | null = null;
  onclose: ((code: number) => void) | null = null;
  /** The page has drawn everything once behind the door. Later stalls of up to half a second seldom do harm, as ticks are held for late inputs. */
  readonly settleMs = 300;
  readonly counts: Counts = {
    behind: 0,
    stopped: 0,
    seen: 0,
    steps: 0,
    refused: {},
    shots: 0,
    hits: 0,
    putBack: 0,
    guessed: 0,
    wrong: 0,
    waited: 0,
    tookMs: 0,
    bad: [],
  };
  #rules: OwnRules;
  readonly #out: () => Float64Array;
  #tick = 1000;
  readonly #t0 = performance.now();
  readonly #held = new Map<number, { input: Uint8Array; drawn: number }>();
  #newest: number | null = null;
  #applied: number | null = null;
  readonly #hist = new Map<number, Float64Array>();
  #edits: [number, number] = [0, 0];
  /** The page waits for its welcome. */
  #hello = false;
  #welcomed = false;
  #closed = false;
  static readonly #links = new Set<ContractLink>();
  #silent = false;
  #hushed = Number.NEGATIVE_INFINITY;
  /** When nothing had been heard for a while last. */
  #stood = Number.NEGATIVE_INFINITY;
  #owesBlock = false;
  #owed: ServerMsg[] = [];
  #path: Path;
  #late: Point[] = [];
  /** Whether those go out before anything else does. */
  #alone = false;
  /** Ticks since the player was last where the contract can have them. */
  #astray = 0;
  /** The corners told but not yet known to be taken, the number of the first in this life, and the steps on their way. */
  #open: Point[] = [];
  #first = 0;
  /** When each step went that has no answer yet. */
  #steps: number[] = [];
  /** Since when steps are refused, with none taken. */
  #lost = Infinity;
  /** The tick of a shot that was refused, until a later one is ruled on. */
  #dry = Infinity;
  /** Since when no step was answered, neither taken nor refused, and no way back in. */
  #asked = Infinity;
  #called = Infinity;
  #sentAt = 0;
  #said = "";
  /** Calls to come back that nobody answered yet. */
  #spawning = 0;
  /** Which life the page plays. */
  #lived = "";
  #backAt = 0;
  #ending = 0;
  #stated = 0;
  #pinged = 0;
  /** How long a shot takes to be ruled on, by the session's clock, and how long the last ones took. */
  #way = 40;
  #ways: number[] = [];
  /** The session's time of the last reload in this life. Every step tells it, so none can be lost on its way. */
  #loaded = 0;
  /** The last one that the contract is known to have heard of, and how long this one takes, in ms. */
  #heardOf = 0;
  #takes = 0;
  #pings: number[] = [];
  #life = 0;
  readonly #delay = new Delay();
  /** The newest step heard of each seat, and when all of them were last looked at. */
  readonly #heard = new Map<number, number>();
  #ran = performance.now();
  /** The session's time that the others were shown at, by tick. */
  readonly #shown = new Map<number, number>();
  /** Ticks of the player's shots on their way to the contract, oldest first. */
  #flying: Flying[] = [];
  readonly #others = new Map<
    number,
    {
      name: string;
      generation: number;
      shots: number;
      pulls: { time: number; yaw: number; pitch: number }[];
      last?: { yaw: number; pitch: number; tick: number };
      was?: Point;
      moved?: number;
    }
  >();
  readonly #kit: number;
  readonly #timer: ReturnType<typeof setInterval>;

  /** `sim` is an instance of its own with the world loaded, and `seat` one the player holds and is alive in. */
  constructor(
    private readonly sim: SimExports,
    private readonly field: Field,
    private readonly me: Player,
    readonly seat: number,
    private readonly blocks: Block[],
  ) {
    ContractLink.#links.add(this);
    this.#rules = ownRules(sim, 11);
    this.#out = playerViews(sim).out;
    this.#kit = kitOfKeys(sim, PORT_KEYS);
    this.#path = new Path(blocks, this.#mine!.trail.at(-1)!.at);
    this.#begin(0);
    field.tell({
      shot: (s) => this.#shot(s),
      spawned: (n) => this.#spawned(n),
      round: (winner) => {
        this.#won = this.#score(winner);
        this.#state();
        if (winner) void this.#sayWon(winner);
        if (winner === this.me.name) wonRound(winner);
      },
      seats: () => this.#seats(),
      connected: () => this.#reread(),
    });
    this.#timer = setInterval(() => this.#run(), 8);
  }

  async #sayWon(winner: string) {
    const who = `${called(winner)} wins the round.`;
    if (machines.has(winner)) return say(`${who} The table on Stellar is for players only.`);
    const { winners } = this.field,
      { number } = this.field.round;
    // The link that heard of the round may have been replaced since, by one that hears of the next.
    const isOver = () => [this, ...ContractLink.#links].some((l) => l.field.round.number !== number);
    const answer = this.field.winsOf(winner).catch(() => undefined);
    const textOf = (wins?: number) =>
      `${who}${wins ? " The win goes to Stellar." : wins === 0 ? ` Stellar keeps the ${WINNERS} players with the most wins.` : ""}`;
    // Without an answer nothing is said of Stellar yet.
    const soon = await Promise.race([answer, new Promise<undefined>((done) => setTimeout(done, KEPT_MS))]);
    if (isOver()) return;
    say(textOf(soon), soon && winners ? { href: winners, text: "See it on Stellar" } : undefined);
    const wins = soon ?? (await answer);
    if (!wins) return;
    const href = await this.field.landed?.({ name: winner, wins }, isOver).catch((e) => void console.warn("Could not find the win's transaction:", e));
    if (href && !isOver()) say(textOf(wins), { href, text: "See the transaction" });
  }

  /** Where the player is and looks, for the camera. */
  look() {
    const b = this.#rules.block();
    return { at: this.#here(), yaw: b[YAW]!, pitch: b[PITCH]! };
  }

  get #mine() {
    return this.field.fighters.get(this.seat);
  }
  /** Nothing is said while the session is silent, so that the page finds its link lost and gets in again. What is told
   *  once only waits for it to go on: after a line that stood still, the news may come before the first answer. */
  #say(m: ServerMsg) {
    if (this.#closed) return;
    if (this.#hush()) {
      if (ONCE.has(m.kind)) this.#owed.push(m);
      return;
    }
    for (const owed of [...this.#owed.splice(0), m]) this.onmessage?.(encodeServer(owed));
  }
  #wall() {
    return 1000 + ((performance.now() - this.#t0) * TICK_RATE) / 1000;
  }
  /** The session's time that the others are shown at on tick `t`. */
  #time(t: number) {
    return this.field.now() - ((this.#wall() - t) * 1000) / TICK_RATE - this.#delay.ms;
  }

  /** What `#time` was for tick `t`, which may be between two that were shown. */
  #then(t: number) {
    const low = Math.floor(t / SNAPSHOT_EVERY) * SNAPSHOT_EVERY,
      a = this.#shown.get(low),
      b = this.#shown.get(low + SNAPSHOT_EVERY);
    return a === undefined || b === undefined ? this.#time(t) : a + ((b - a) * (t - low)) / SNAPSHOT_EVERY;
  }

  /** As hurt as the contract has them, and healing as it does: the rules take any loss for a hit, after which nothing heals for a while. */
  #hurt() {
    const { alive, health, armor, hurt } = this.#mine!;
    this.#rules.hurt({ health: alive ? health : 0, armor, carrier: 3, state: alive ? 0 : 1 });
    const b = this.#rules.save();
    b[CALM] = Math.max(0, Math.min(CALM_MOST, Math.floor(((this.field.now() - hurt) * TICK_RATE) / 1000)));
    b[WHOLE] = b[HEALTH]! + b[ARMOR]!;
    this.#rules.load(b);
  }

  /** Puts the player down where the contract has them and as it has them: the life may be one they got back into. */
  #begin(shots: number) {
    const mine = this.#mine!,
      at = mine.trail.at(-1)!.at,
      [x, y, z] = toWorld(at);
    if (this.sim.hf_port_life(0, this.seat, x, y + 0.001, z, mine.yaw, shots, mine.rounds) !== 0)
      throw new Error("the rules refused a life");
    if (mine.alive) this.#hurt();
    this.#path = new Path(this.blocks, at);
    this.#late = [];
    this.#alone = false;
    this.#life++;
    this.#lost = Infinity;
    this.#open = [];
    this.#first = mine.told;
    this.#lived = this.#which();
    this.#loaded = this.#heardOf = 0;
    this.#asked = Infinity;
    this.#dry = Infinity;
    this.#steps = [];
    this.#flying = [];
  }

  send(b: Uint8Array) {
    if (this.#closed) return;
    const m = decodeClient(b);
    if (m.kind === "hello") {
      this.#hello = true;
    } else if (m.kind === "ping") {
      const reply: ServerMsg = {
        kind: "pong",
        id: m.id,
        clientTime: m.clientTime,
        tick: Math.floor(this.#wall()),
        newest: this.#newest,
      };
      queueMicrotask(() => this.#say(reply));
    } else if (m.kind === "blockRequest") this.#owesBlock = true;
    else if (m.kind === "inputs") {
      m.inputs.forEach((input, i) => {
        const t = inputTick(input);
        if (t >= this.#tick && !this.#held.has(t)) this.#held.set(t, { input: input.slice(), drawn: m.drawn[i]! });
        this.#newest = Math.max(this.#newest ?? 0, t);
      });
    }
  }

  close(code = 1000) {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#timer);
    ContractLink.#links.delete(this);
    this.field.left?.();
    // The page may have got in again, or twice: another of its links has the same seat then, by news of its own.
    if (![...ContractLink.#links].some((l) => l.seat === this.seat && l.field.region === this.field.region))
      this.#leave();
    this.onclose?.(code);
  }

  #leave() {
    const ask = () => this.me.leave?.(this.seat).then(() => "", String);
    let answer = ask();
    // Whoever was just hit has to stay for a while.
    const again = async (goesOn: () => boolean, waits?: (why: string) => void) => {
      let says = "";
      for (let heard = performance.now(); goesOn(); ) {
        const why = await Promise.race([answer, new Promise<null>((done) => setTimeout(done, SOON_MS, null))]),
          isHit = !!why?.includes("TooSoon"),
          [, kind, reason] = /^(NoAnswer|NotTaken)\b:? ?(.*)/s.exec(why ?? "") ?? [];
        // Another hit can come at any time, and only the contract knows when they may go. A line that is down is not waited for.
        if (isHit) heard = performance.now();
        else if ((why !== null && !kind) || performance.now() - heard >= HEAL_MS) return;
        if (isHit) says = "You were hit just now, so your soldier has to stay a few seconds longer.";
        else if (kind === "NotTaken") says = `The session didn't take it: ${reason}.`;
        else says ||= "The session hasn't answered yet. This can take a few seconds.";
        waits?.(says);
        if (why === null) continue;
        await new Promise((done) => setTimeout(done, SOON_MS / 4));
        if (goesOn()) answer = ask();
      }
    };
    let stays = true;
    void again(() => stays);
    net.keep = () => (stays = false);
    net.leave = (waits) => {
      stays = false;
      return again(() => true, waits);
    };
  }

  #run() {
    if (this.#closed) return;
    const silent = this.#hush();
    if (this.#hello && !silent) this.#welcome();
    if (!this.#welcomed) return;
    for (let owed = Math.floor(this.#wall()) + 1 - this.#tick; owed > 0; owed--) {
      if (!this.#held.has(this.#tick) && this.#applied !== null) {
        const next = [...this.#held.keys()].filter((t) => t > this.#tick).sort((a, b) => a - b)[0];
        if (next === undefined || owed < PATIENCE) {
          this.counts.waited++;
          break;
        }
        this.#say({ kind: "skipped", from: this.#tick, count: next - this.#tick });
        this.#tick = next;
        this.#owesBlock = true;
      }
      this.#step();
    }
    this.#listen();
    this.#tell();
    this.#keep();
  }

  /** Later than it was asked for, as over a wire. Said once, so not into a silence. */
  #welcome() {
    this.#hello = false;
    this.#welcomed = true;
    this.#tick = Math.floor(this.#wall());
    this.#say({
      kind: "welcome",
      seat: this.seat,
      tick: this.#tick,
      seed: 11,
      run: BigInt(number(this.field.region ?? "")),
      block: this.#rules.save(),
    });
    this.#seats();
    this.#shielded();
  }

  /** Whether the session is silent, or deaf. */
  #hush() {
    const was = this.#silent;
    const quiet = this.field.quiet?.() ?? 0;
    if (quiet > STOOD_MS) this.#stood = performance.now();
    this.#silent = quiet > QUIET_MS || performance.now() - Math.min(this.#asked, this.#called) > DEAF_MS;
    if (this.#silent) this.#hushed = performance.now();
    else if (was) this.#owesBlock = true;
    return this.#silent;
  }

  /** Finds how late the others' steps come. */
  #listen() {
    const now = this.field.now(),
      clock = performance.now();
    for (const f of this.field.fighters.values()) {
      if (f.seat === this.seat) continue;
      const steps = f.trail.filter((m) => m.look),
        before = this.#heard.get(f.seat) ?? Infinity;
      steps.forEach((step, i) => {
        const last = steps[i - 1];
        if (last && step.time > before && !sameStart(last.at, step.at)) this.#delay.heard(now, step.time, last.time);
      });
      if (steps.length) this.#heard.set(f.seat, steps.at(-1)!.time);
    }
    this.#delay.passed(now, clock - this.#ran);
    this.#ran = clock;
    this.counts.behind = Math.round(this.#delay.ms);
  }

  #step() {
    const t = this.#tick++,
      own = this.#held.get(t);
    this.#held.delete(t);
    if (own) {
      this.#rules.step(own.input);
      this.#applied = t;
      const out = this.#out(),
        b = this.#rules.block();
      if (!b[DEAD] && this.#mine?.alive) {
        const here = this.#here();
        this.#path.walked(here);
        // Over the fence, or anywhere else that the contract knows no way to.
        this.#astray = this.#path.astray(here) > ASTRAY ? this.#astray + 1 : 0;
        if (this.#astray > TICK_RATE / 2) {
          this.#astray = 0;
          this.#putBack();
        }
        if (out[0]! > 0) this.#fire(t, own.drawn, out);
        if (out[2]) {
          this.#loaded = Math.round(this.field.now());
          this.#takes = b[RELOADING]! * 1000;
        }
        // It is not over while the contract may not know of it.
        if (this.#heardOf !== this.#loaded && b[RELOADING]! > 0 && b[RELOADING]! < 0.1) this.#longer(0.3);
      }
      this.#hist.set(t, this.#rules.save());
      this.#hist.delete(t - 64);
    }
    if (this.#owesBlock && this.#hist.has(t)) {
      this.#owesBlock = false;
      this.#say({ kind: "block", tick: t, block: this.#rules.save() });
    }
    if (t % SNAPSHOT_EVERY || this.#applied === null) return;
    const edited = this.#edits[1] <= t ? this.#edits[1] : this.#edits[0];
    this.#say({ kind: "snapshot", tick: t, hash: hashBlock(this.#rules.block()), edited, others: this.#seen(t) });
  }

  #here() {
    const b = this.#rules.block(),
      p = toField(b[0]!, b[1]!, b[2]!);
    // The yard is land, a hair off level.
    return Math.abs(p.z) <= 3 ? { ...p, z: 0 } : p;
  }

  #stance() {
    const b = this.#rules.block();
    return (
      (b[STANCE]! > 0 ? CROUCHED : 0) |
      (b[ADS]! > 0.5 ? AIMING : 0) |
      (b[SPRINTING] ? SPRINTS : 0) |
      (b[RELOADING]! > 0 ? RELOADS : 0)
    );
  }

  #edited() {
    if (this.#edits[1] !== this.#tick) this.#edits = [this.#edits[1], this.#tick];
  }

  #fire(tick: number, drawn: number, out: Float64Array) {
    const seen = this.#then(Number.isFinite(drawn) ? drawn : tick - 4),
      shot: Flying = {
        tick,
        at: performance.now(),
        sent: this.field.now(),
        seen,
        ray: toWay(out[10]!, out[11]!, out[12]!),
        way: [...this.#open, ...this.#late, ...this.#path.peek()].slice(-PATH),
      },
      life = this.#life;
    // One whose ruling never came is no longer on its way.
    this.#flying = [...this.#flying.filter((s) => shot.at - s.at < GONE_MS), shot];
    this.counts.shots++;
    this.#guess(shot);
    this.me.fire(this.seat, shot.way, shot.ray, seen, this.#stance()).then(
      () => {},
      (e) => {
        if (life === this.#life && (e as Error).name !== "NoAnswer") {
          this.#flying = this.#flying.filter((s) => s !== shot);
          this.#dry = tick;
        }
        this.#refused("fire", e);
      },
    );
  }

  /** Shows a hit that is as good as sure before the contract has ruled on it. Harm and kills are the contract's word alone. */
  #guess(shot: Flying) {
    const slowest = Math.max(this.#way, ...this.#ways),
      quickest = Math.min(this.#way, ...this.#ways);
    // Fired from the place that is told, which can be off the page's own where the contract knows no way.
    const at = this.#path.peek().at(-1)!,
      low = !!(this.#stance() & CROUCHED),
      others = this.field.here().filter((f) => f.seat !== this.seat && f.trail.length);
    const most = (seat: number) => this.#flying.reduce((sum, s) => sum + (s.may?.get(seat) ?? 0), 0);
    const eye = (shot.eye = { ...at, z: at.z + (low ? 121 : 162) });
    // The contract looks back no further than REWIND_MS from when the shot gets there.
    const after = (way: number) => {
      const seen = Math.max(shot.seen, shot.sent + way - REWIND_MS);
      const hit = struck(
        this.blocks,
        eye,
        shot.ray,
        others
          .filter((f) => standing(f, shot.sent + way, 0))
          .map((f) => ({ seat: f.seat, feet: this.field.placed(f, seen), low: !!(looked(f, seen).stance & CROUCHED) })),
      );
      if (!hit) return;
      const { seat } = hit.who,
        f = this.field.fighters.get(seat)!;
      return { ...hit, seat, sure: known(f, seen) && standing(f, shot.sent + way, most(seat)) };
    };
    // As sure only if it hits the same one in the same place should it take as long as the slowest of late, or as short as the quickest.
    const hits = [this.#way, slowest, quickest].map(after),
      [hit] = hits;
    const may = new Map<number, number>();
    for (const h of hits) if (h) may.set(h.seat, Math.max(may.get(h.seat) ?? 0, h.damage));
    shot.may = may;
    if (!hit || hits.some((h) => !h?.sure || h.seat !== hit.seat || h.zone !== hit.zone)) return;
    // Until one was ruled on, nobody knows how long they take from here. And while steps or shots are refused, or it may not know of a reload, so may this one be; or not get there, while no step is answered.
    if (
      !this.#ways.length ||
      this.#lost !== Infinity ||
      this.#dry !== Infinity ||
      this.#heardOf !== this.#loaded ||
      performance.now() - this.#asked > UNSURE_MS ||
      shot.sent + slowest >= this.field.round.ends
    )
      return;
    shot.hit = hit.who.seat;
    shot.was = hit.who.feet;
    this.counts.guessed++;
    this.#say({
      kind: "hit",
      victim: hit.who.seat,
      zone: ZONES[hit.zone] ?? "chest",
      damage: hit.damage,
      killed: false,
      fired: shot.tick,
    });
  }

  #refused(what: string, e: unknown) {
    const why = `${what} ${e instanceof Error ? e.message : String(e)}`;
    this.counts.refused[why] = (this.counts.refused[why] ?? 0) + 1;
  }

  /** Tells the contract where the player went, as fast as it answers. */
  #tell() {
    const mine = this.#mine,
      b = this.#rules.block();
    if (!mine?.alive || b[DEAD]) {
      this.#asked = Infinity;
      return;
    }
    this.#taken(mine.told);
    const clock = performance.now();
    if (clock - this.#lost > LOST_MS) {
      // A line that stood still may have held steps that land yet, and going on from another place would clash with them.
      if (
        (this.field.quiet?.() ?? 0) < HEARD_MS &&
        this.#steps.every((at) => clock - Math.max(at, this.#stood) > LATE_MS)
      )
        this.#putBack();
      return;
    }
    // A full path that got no answer is told again as it is, or nothing would ever go out after a line that broke.
    const room = PATH - this.#open.length,
      full = this.#steps.length >= (room ? FLYING : 1);
    const at = this.#here(),
      yaw = b[YAW]!,
      pitch = b[PITCH]!,
      stance = this.#stance(),
      said = [at.x, at.y, at.z, yaw, pitch, stance, this.#loaded].join();
    if (clock - this.#sentAt < Math.max(full ? PROBE_MS : STEP_MS, said === this.#said ? STILL_MS : 0)) return;
    const all = room && !this.#alone ? [...this.#late, ...this.#path.take()] : this.#late,
      life = this.#life,
      first = this.#first;
    this.#open.push(...all.slice(0, room));
    const told = [...this.#open];
    this.#steps.push(clock);
    this.#said = said;
    this.#sentAt = clock;
    this.#late = all.slice(room);
    this.#alone = false;
    this.counts.steps++;
    const loaded = this.#loaded;
    this.#asked = Math.min(this.#asked, clock);
    this.me
      .step(this.seat, first, told, yaw, pitch, stance, loaded)
      .then(
        () => {
          if (life !== this.#life) return;
          this.#lost = this.#asked = Infinity;
          // It had the corners of those before it too.
          this.#steps = this.#steps.filter((at) => at > clock);
          this.#taken(first + told.length);
          if (loaded <= this.#heardOf) return;
          this.#heardOf = loaded;
          // No news tells it, and another link of this page to the session starts from here.
          if (this.#mine) this.#mine.rounds = MAGAZINE;
          if (loaded === this.#loaded) this.#reloads(this.field.now() - TOLD_MS);
        },
        (e) => {
          if (life === this.#life && !UNHEARD.includes((e as Error).name)) this.#asked = Infinity;
          if ((e as Error).message === "BadStep")
            if (this.counts.bad.length < 40)
              this.counts.bad.push({
                at: Math.round(this.field.now()),
                first,
                has: this.#mine?.told,
                trail: this.#mine?.trail.slice(-4),
                told,
                took: Math.round(performance.now() - clock),
                steps: this.#steps.length,
                shots: this.#flying.map((s) => Math.round(performance.now() - s.at)),
              });
          this.#refused("step", e);
          if (life === this.#life && (e as Error).message === "BadStep")
            this.#lost = Math.min(this.#lost, performance.now());
        },
      )
      .finally(() => {
        this.#steps = this.#steps.filter((at) => at !== clock);
      });
  }

  /** The contract has the first `told` corners of this life. */
  #taken(told: number) {
    const more = told - this.#first;
    if (more <= 0) return;
    this.#open.splice(0, more);
    this.#first = told;
  }

  /** Back to where the contract has the player. */
  #putBack() {
    // Where they last fired, if that is newer than their last step: the next has to go on from there.
    const last = this.#mine?.trail.at(-1),
      home = last?.at;
    // Not before the news is as new as the answers.
    if (!home || this.#mine!.told < this.#first) return;
    const at = clear(this.blocks, { ...home, z: rest(this.blocks, home) }),
      b = this.#rules.save(),
      mv = [...b.subarray(0, MOVE_LEN)],
      [x, y, z] = toWorld(at);
    [mv[0], mv[1], mv[2], mv[3], mv[4], mv[5]] = [x, y + 0.001, z, 0, 0, 0];
    mv[17] = 0;
    putMove(b, mv);
    this.#rules.load(b);
    this.#edited();
    this.#path = new Path(this.blocks, at);
    this.#lost = Infinity;
    this.#open = [];
    // Told to the centimetre and by itself, as the way to a shot may have taken all that the contract allows at once.
    this.#alone = !!last?.shot;
    // On the floor below, though: the contract lets nobody stay in the air for as long as this took.
    this.#late = [this.#alone ? { ...home, z: rest(this.blocks, home) } : at];
    this.counts.putBack++;
    this.#say({ kind: "rescued", seat: this.seat, tick: this.#tick, mv });
  }

  /** What the player's page does on its own: coming back, and ending a round that is over. */
  #keep() {
    const now = this.field.now(),
      { round } = this.field,
      mine = this.#mine,
      clock = performance.now();
    // The seat of one who was away goes to whoever comes. One whose line was down may come in again.
    if (mine?.name !== this.me.name) return this.close(clock - this.#hushed < 5000 ? ABNORMAL : CLOSE.IDLE);
    const plays = now >= round.starts && now < round.ends;
    if (mine.alive || !plays) this.#called = Infinity;
    // One that got lost is not waited for: the contract takes the first that comes and refuses the rest.
    if (!mine.alive && this.#spawning < FLYING && plays && clock >= this.#backAt) {
      this.#spawning++;
      this.#backAt = clock + SPAWN_MS;
      this.#called = Math.min(this.#called, clock);
      this.me
        .spawn(this.seat)
        .then(
          () => {
            this.#called = Infinity;
          },
          (e) => {
            if (!UNHEARD.includes((e as Error).name)) this.#called = Infinity;
            this.#refused("spawn", e);
          },
        )
        .finally(() => {
          this.#spawning--;
        });
    }
    if (round.ends && now > round.ends + 200 && clock > this.#ending) {
      this.#ending = clock + 1500 + Math.random() * 1500;
      this.me.end().catch((e) => this.#refused("end", e));
    }
    if (clock > this.#stated + 1000) this.#state();
    if (clock > this.#pinged + 2000) {
      this.#pinged = clock;
      // The least of a few: the page itself may be late to look.
      this.me.ping?.().then(
        (ms) => {
          this.#pings = [...this.#pings.slice(-4), ms];
          net.ping = Math.round(Math.min(...this.#pings));
        },
        () => {},
      );
    }
  }

  /** Who won the round that is over, as the contract says: null for nobody, undefined while the page has not heard. */
  #won: Score | null | undefined;
  #score(name?: string): Score | null {
    const f = [...this.field.fighters.values()].find((f) => f.name === name);
    return f ? this.#line(f) : null;
  }
  #line(f: Fighter, seat: number | null = null): Score {
    return {
      who: number(f.name),
      seat,
      kills: f.kills,
      deaths: f.deaths,
      assists: 0,
      team: null,
      number: null,
      bot: false,
      ping: (f.seat === this.seat && net.ping) || null,
      finish: null,
      inPlay: false,
      name: called(f.name),
    };
  }

  #state() {
    this.#stated = performance.now();
    const { round } = this.field,
      now = this.field.now(),
      rests = now < round.starts;
    const here = new Set(this.field.here().map((f) => f.seat));
    const scores: Score[] = [...this.field.fighters.values()]
      .filter((f) => f.kills || here.has(f.seat))
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
      .map((f) => this.#line(f, here.has(f.seat) ? f.seat : null));
    if (rests) {
      const won = this.#won;
      // The winner may have left since.
      if (won && !scores.some((s) => s.who === won.who)) scores.unshift(won);
      for (const s of scores) s.won = won === undefined ? null : s.who === won?.who;
    } else this.#won = undefined;
    this.#say({
      kind: "matchState",
      over: rests,
      ticksLeft: Math.max(0, Math.round((((rests ? round.starts : round.ends) - now) * TICK_RATE) / 1000)),
      scores,
      teams: null,
      killLimit: KILLS,
      matchNumber: rests ? round.number - 1 : round.number,
    });
  }

  #seats() {
    if (!this.#welcomed) return;
    for (const f of this.field.fighters.values()) {
      const known = this.#others.get(f.seat);
      if (known?.name === f.name) continue;
      this.#others.set(f.seat, { name: f.name, generation: ((known?.generation ?? 0) + 1) & 255, shots: 0, pulls: [] });
    }
    this.#state();
  }

  #which() {
    return `${this.field.round.number} ${this.#mine!.deaths}`;
  }

  #reread() {
    this.#seats();
    const mine = this.#mine,
      dead = !!this.#rules.block()[DEAD],
      { round } = this.field;
    if (!mine) return;
    // One who was away gets up again without having died: the contract then has none of their steps.
    if (mine.alive && (this.#which() !== this.#lived || (!mine.told && this.#first))) return this.#spawned(this.seat);
    // Whoever is up when a round ends lies down for no shot.
    if (dead || (!mine.alive && !(this.#lived.startsWith(`${round.number} `) && this.field.now() < round.ends))) return;
    this.#hurt();
    this.#edited();
    this.#owesBlock = true;
    if (!mine.alive) this.#flying = [];
  }

  #spawned(seat: number) {
    const f = this.field.fighters.get(seat)!,
      at = f.trail.at(-1)!.at;
    if (seat !== this.seat) {
      const tick = this.#tick + Math.ceil(((this.#delay.ms + 20) * TICK_RATE) / 1000);
      this.#say({ kind: "back", seat, tick, at: toWorld(at), yaw: yawU16(f.yaw) });
      return;
    }
    const shots = this.#rules.block()[LIFE_SHOTS]!;
    this.#begin(shots);
    this.#edited();
    this.#owesBlock = true;
    this.#say({ kind: "back", seat, tick: this.#tick, at: toWorld(at), yaw: yawU16(f.yaw) });
    this.#shielded();
  }

  #shielded() {
    const left = this.#mine!.shield - this.field.now();
    if (this.#mine!.alive && left > 0)
      this.#say({ kind: "shield", until: this.#tick + Math.round((left * TICK_RATE) / 1000) });
  }

  #shot({ seat, time, block, from, to, hit }: ShotSeen) {
    if (seat === this.seat) net.block = block;
    const way = [to.x - from.x, to.z - from.z, to.y - from.y] as const,
      long = Math.hypot(...way) || 1;
    const yaw = Math.atan2(-way[0], -way[2]),
      pitch = Math.asin(way[1] / long);
    this.#others.get(seat)?.pulls.push({ time, yaw, pitch });
    const mine =
      seat === this.seat ? shotOf(this.#flying, from, to, (s) => Math.abs(time - s.sent - this.#way)) : undefined;
    this.#flying = this.#flying.filter((s) => s !== mine);
    if (mine) {
      this.#way += (time - mine.sent - this.#way) / 4;
      this.#ways = [...this.#ways.slice(-19), time - mine.sent];
    }
    if (mine && mine.tick > this.#dry) this.#dry = Infinity;
    // Once it has heard of the reload, the contract takes no shot before the gun is ready, and one after that is of the new magazine.
    if (
      mine &&
      mine.sent < this.#loaded &&
      (this.#heardOf !== this.#loaded || time < this.#loaded + this.#takes - BUNCH_MS)
    )
      this.#reloads(time);
    if (mine) ruled(Math.round((this.counts.tookMs = performance.now() - mine.at)));
    if (mine?.hit !== undefined && mine.hit !== hit?.seat) {
      this.counts.wrong++;
      const them = this.field.fighters.get(mine.hit),
        at = them && this.field.placed(them, mine.seen);
      if (this.counts.bad.length < 40)
        this.counts.bad.push({
          wrong: mine.hit,
          hit: hit?.seat,
          ago: Math.round(time - mine.seen),
          from,
          to,
          eye: mine.eye,
          was: mine.was,
          at,
          alive: them?.alive,
          shield: them && them.shield - time,
          trail: them?.trail.slice(-5),
        });
    }
    if (!hit) return;
    const zone = ZONES[hit.zone] ?? "chest",
      killed = hit.health <= 0;
    if (seat === this.seat) {
      this.counts.hits++;
      if (killed || mine?.hit !== hit.seat)
        this.#say({ kind: "hit", victim: hit.seat, zone, damage: hit.damage, killed, fired: mine?.tick ?? this.#tick });
    }
    if (hit.seat === this.seat) {
      const left = { health: hit.health, armor: hit.armor, carrier: 3, state: killed ? 1 : 0 };
      this.#rules.hurt(left);
      this.#edited();
      this.#say({
        kind: "damaged",
        attacker: seat,
        zone,
        damage: hit.damage,
        from: yawU16(Math.atan2(way[0], way[2])),
        tick: this.#tick,
        ...left,
      });
      if (killed) {
        this.#owesBlock = true;
        this.#backAt = performance.now() + time - this.field.now() + BACK_MS + 50;
        this.#flying = [];
      }
    }
    if (killed) {
      this.#state();
      this.#say({
        kind: "kill",
        killer: seat,
        victim: hit.seat,
        weapon: WARDEN,
        fit: FIT_DOT | this.#kit,
        head: zone === "head",
        fired: mine?.tick ?? this.#tick,
        shot: (this.#others.get(seat)?.shots ?? 0) & 0xffff,
        ammo: this.field.fighters.get(seat)?.rounds ?? 0,
        back: Math.round((BACK_MS * TICK_RATE) / 1000),
        tick: this.#tick,
      });
    }
  }

  /** The contract counts the reload from `began` at the earliest. If that is later than the page did, the player sees it take as much longer. */
  #reloads(began: number) {
    this.#longer((began + this.#takes - BUNCH_MS - Math.min(this.#way, ...this.#ways) - this.field.now()) / 1000);
  }

  #longer(left: number) {
    const b = this.#rules.save();
    if (left <= b[RELOADING]! || b[DEAD]) return;
    b[RELOADING] = left;
    this.#rules.load(b);
    this.#edited();
    this.#owesBlock = true;
  }

  /** Everyone else as the page is to see them on tick `t`. */
  #seen(t: number): Other[] {
    const then = this.#time(t),
      list: Other[] = [];
    this.#shown.set(t, then);
    this.#shown.delete(t - 64 * SNAPSHOT_EVERY);
    for (const f of this.field.here()) {
      const known = this.#others.get(f.seat);
      if (f.seat === this.seat || !known || !f.trail.length || (!f.alive && !f.deaths)) continue;
      const at = this.field.placed(f, then),
        was = known.was ?? at,
        gone = Math.hypot(at.x - was.x, at.y - was.y);
      known.was = at;
      if (f.alive && gone > 2) known.moved = then;
      // Someone on the move is stopped for want of news.
      if (f.alive && then - (known.moved ?? 0) < 200) {
        this.counts.seen++;
        if (then > f.trail.at(-1)!.time) this.counts.stopped++;
      }
      const look = looked(f, then);
      while (known.pulls.length && known.pulls[0]!.time <= then) {
        known.last = { ...known.pulls.shift()!, tick: t };
        known.shots++;
      }
      const yaw = yawU16(look.yaw),
        pitch = pitchU16(look.pitch),
        low = look.stance & CROUCHED,
        pace = (gone * TICK_RATE) / SNAPSHOT_EVERY;
      const flags =
        (at.z <= floor(this.blocks, at) + 5 ? FLAGS.grounded : 0) |
        (look.stance & SPRINTS ? FLAGS.sprinting : 0) |
        (f.alive ? 0 : FLAGS.dead) |
        (look.stance & AIMING ? FLAGS.ads : 0) |
        (look.stance & RELOADS ? FLAGS.reloading : 0) |
        (pace > 40 ? FLAGS.pushing : 0);
      const fresh = known.last && t - known.last.tick < 8 ? known.last : undefined;
      list.push({
        seat: f.seat,
        pos: toWorld(at),
        yaw,
        pitch,
        stance: low ? 1 : 0,
        flags,
        weapon: WARDEN,
        fit: FIT_DOT | this.#kit,
        health: Math.ceil(f.health),
        shots: known.shots & 0xffff,
        generation: known.generation,
        eye: Math.round((low ? 1.21 : 1.62) * 128),
        carrier: 3,
        armor: Math.ceil(f.armor),
        ...(fresh
          ? {
              miss: [((yawU16(fresh.yaw) - yaw + 32768) & 0xffff) - 32768, pitchU16(fresh.pitch) - pitch] as [
                number,
                number,
              ],
            }
          : {}),
      });
    }
    return list;
  }
}
