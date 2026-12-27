// The messages between the page and its link (src/link/link.ts): binary, little-endian, one byte of kind first.
import { INPUT_BYTES } from "../sim/input.ts";

/** A clock further than this from the server's tick is moved at once. */
export const WINDOW = 64;
/** The most inputs one message may carry. */
export const RING = 32;
/** Ticks the server may fall behind and still step each one (1.25 s). */
export const SKIP_LIMIT = 80;
/** The server sends a snapshot every this many ticks. */
export const SNAPSHOT_EVERY = 2;
/** The rules step with yaw wrapped. */
export const WRAP_YAW = true;
export const TICK_RATE = 64;
export { INPUT_BYTES };
export const PLAYER_LEN = 303;
/** A block's movement slots, the state a Rescued carries. */
export const MOVE_LEN = 31;

export const KIND = {
  hello: 0x01,
  inputs: 0x02,
  ping: 0x03,
  blockRequest: 0x05,
  welcome: 0x81,
  snapshot: 0x83,
  pong: 0x84,
  block: 0x86,
  skipped: 0x87,
  hit: 0x89,
  damaged: 0x8a,
  kill: 0x8b,
  matchState: 0x8c,
  back: 0x8d,
  rescued: 0x8f,
  shield: 0x9d,
} as const;
/** Hit zones by their wire byte. */
export const ZONES = ["head", "chest", "stomach", "arm", "leg"] as const;
type Zone = (typeof ZONES)[number];
/** A gun's fittings in a fit; its kit bits sit above them. */
export const FIT_SUPPRESSOR = 1,
  FIT_DOT = 2;
/** A gun block's dot slot from a fit: the dot (1) plus twice the kit, as the wasm's fit calls take it. */
export const dotSlot = (fit: number) => (fit & FIT_DOT ? 1 : 0) + 2 * (fit & ~(FIT_SUPPRESSOR | FIT_DOT));
/** Kill's weapon for a death no bullet made. */
export const NO_WEAPON = 0xff;
/** A score's seat once its player has gone, and its ping when none is measured. */
const GONE_SEAT = 0xff,
  NO_PING = 0xffff;
const UTF8 = new TextEncoder(),
  TEXT = new TextDecoder();
/** Characters a name may not hold: ones not drawn as themselves (controls, direction overrides, zero-width and other format
 *  characters) and ones drawn blank though read as letters. */
export const HIDDEN =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u115F-\u1160\u17B4-\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{110BD}\u{110CD}\u{13430}-\u{1343F}\u{16FE4}\u{1BCA0}-\u{1BCA3}\u{1D159}\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
/** The flat swimmer's pitch at most, rad. */
export const SWIM_PITCH_MAX = 1;
/** The wire's "no tick" in Pong's `newest`. */
const NONE = 0xffffffff;

/** `ads`: past half way into the sights; `pushing`: a movement key held on the tick; `working`, `ladder` and `empty`: a
 *  record's own, never on the wire. */
export const FLAGS = {
  grounded: 1,
  sprinting: 2,
  dead: 8,
  ads: 32,
  reloading: 64,
  pushing: 128,
  working: 256,
  ladder: 512,
  empty: 1024,
} as const;
/** An Inputs message's drawn u16 for none known, and its steps to a tick. */
const DRAWN_NONE = 0xffff,
  DRAWN_STEPS = 256;
/** The drawn u16 for an input of tick `tick` made with others drawn at `drawn`: never ahead of the input, held at the
 *  farthest it can say behind; none for a value not finite. */
const drawnBack = (tick: number, drawn: number) =>
  Number.isFinite(drawn) ? Math.min(DRAWN_NONE - 1, Math.max(0, Math.round((tick - drawn) * DRAWN_STEPS))) : DRAWN_NONE;
export const CLOSE = { BAD_MESSAGE: 4003, IDLE: 4014 } as const;
/** The close code of a link that ended without one. */
export const ABNORMAL = 1006;

/** One player's line of the scoreboard: `who` is their number in the match, `seat` null once gone. */
export interface Score {
  who: number;
  seat: number | null;
  kills: number;
  deaths: number;
  assists: number;
  /** 0 or 1 in a match of teams. */ team: 0 | 1 | null;
  /** In their side, from 1, held while they stay on it; null for a leaver or no teams. */ number: number | null;
  /** A bot's seat. */ bot: boolean;
  /** Round trip in ms, for a seated person; null for a bot or a leaver. */ ping: number | null;
  /** The battle royale place, 1 the best, once given; null before and in any other match. */ finish: number | null;
  /** Still in the battle royale; false in any other match. */ inPlay: boolean;
  name: string;
  /** Where a contract names the winner of a match that is over: whether it is this one, or null while the page has not heard. */ won?:
    boolean | null;
}
export type ClientMsg =
  | { kind: "hello" }
  /** `drawn`: for each input, the tick other players were drawn at on the frame on screen when it was made (NaN: not
   *  known); sent as ticks behind the input's own, in 1/DRAWN_STEPS ticks. */
  | { kind: "inputs"; inputs: Uint8Array[]; drawn: number[] }
  | { kind: "ping"; id: number; clientTime: number }
  | { kind: "blockRequest"; tick: number };

/** Another player as a snapshot has them, or the player's own past for the death cam, which alone has the parts left out. */
export interface Other {
  seat: number;
  pos: [number, number, number];
  yaw: number;
  pitch: number;
  stance: number;
  knocked?: boolean;
  ladder?: boolean;
  flags: number;
  weapon: number;
  /** The gun in hand's fit (FIT_*); read as 0 when absent. */ fit?: number;
  health: number;
  shots: number;
  generation: number;
  /** 0 for none, else the climb or vault's kind + 1; its time in 1/128 s; its heading as a wire yaw; the ticks since the
   *  tick it began and to the tick it ends (the first without it). */
  climb?: number;
  climbT?: number;
  climbHeading?: number;
  climbFrom?: number;
  climbLeft?: number;
  working?: boolean;
  /** The reload under way began on an empty magazine. */
  empty?: boolean;
  /** The newest pull's first shot off the record's yaw and pitch, in their wire steps; absent for none. */
  miss?: [number, number];
  /** The body's lean in 1/127 (-127 left to 127 right) and its eye height above the feet in 1/128 m. */
  lean?: number;
  eye: number;
  /** The swim posture in 1/255 (0 treading to 255 flat) and the flat body's pitch in SWIM_PITCH_MAX/127 (up positive). */
  swim?: number;
  swimPitch?: number;
  /** The way its hips face and the turn step under way (hipsU16); square to its view when absent. */
  hips?: number;
  /** The plate carrier's slots (1, 3 or 5), the plates' health in it rounded up, and the ticks a plate's hold has run. */
  carrier?: number;
  armor?: number;
  insert?: number;
  plate?: number;
  using?: number;
}
export type ServerMsg =
  | { kind: "welcome"; seat: number; tick: number; seed: number; run: bigint; block: Float64Array }
  /** `edited`: the newest tick up to `tick` stepped from the receiver's player as the match changed it between steps
   *  (damage, a placing), 0 for none. */
  | { kind: "snapshot"; tick: number; hash: number; edited: number; others: Other[] }
  | { kind: "pong"; id: number; clientTime: number; tick: number; newest: number | null }
  | { kind: "block"; tick: number; block: Float64Array }
  | { kind: "skipped"; from: number; count: number }
  /** To the shooter: their bullet fired on tick `fired` struck `victim`. In hit and damaged, `damage` is the bullet's, before armour and the health left. */
  | { kind: "hit"; victim: number; zone: Zone; damage: number; killed: boolean; fired: number }
  /** To the one struck: `from` is the way to where the bullet was fired, as a wire yaw. `health`, `armor`, `carrier` (vest
   *  slots) and `state` (0 up, 1 dead) are what the receiver is left, stepped from `tick` on. */
  | {
      kind: "damaged";
      attacker: number;
      zone: Zone;
      damage: number;
      from: number;
      tick: number;
      health: number;
      armor: number;
      carrier: number;
      state: number;
    }
  /** To everyone. */
  | {
      kind: "kill";
      killer: number;
      victim: number;
      weapon: number;
      /** The gun's fit as the fatal round was fired (FIT_*). */ fit: number;
      head: boolean;
      /** The tick the fatal round was fired, and the killer's `shots` with its pull (wrapping at 16 bits). */ fired: number;
      shot: number;
      /** The rounds left in the killer's magazine after that round; ticks from the death to the victim's Back. */ ammo: number;
      back: number;
      /** The tick the death was stepped on, the victim's last living tick. */ tick: number;
    }
  /** To everyone, on a change and at least once a second: every player's score in the match, leavers too, best first. */
  | {
      kind: "matchState";
      over: boolean;
      ticksLeft: number;
      scores: Score[];
      teams: [number, number] | null;
      /** The kills that end the match. */ killLimit: number;
      /** A new number is a new match, with or without a break. */ matchNumber: number;
    }
  /** `seat` comes back at `at`, stepped from there from `tick`, facing `yaw` (wire yaw, as a record's). */
  | { kind: "back"; seat: number; tick: number; at: [number, number, number]; yaw: number }
  /** The server put `seat` back in movement state `mv` (a block's first MOVE_LEN slots, exact: its own client makes the
   *  same change), stepped from there from `tick`. */
  | { kind: "rescued"; seat: number; tick: number; mv: number[] }
  /** `until`: the first tick another player can hurt this one. */
  | { kind: "shield"; until: number };

export class DecodeError extends Error {
  constructor(readonly why: "empty" | "unknownKind" | "truncated" | "oversize") {
    super(`undecodable message: ${why}`);
  }
}

class W {
  readonly v: DataView;
  at = 1;
  constructor(kind: number, size: number) {
    this.v = new DataView(new ArrayBuffer(size));
    this.v.setUint8(0, kind);
  }
  u8(x: number) {
    this.v.setUint8(this.at, x);
    this.at += 1;
    return this;
  }
  u16(x: number) {
    this.v.setUint16(this.at, x, true);
    this.at += 2;
    return this;
  }
  u32(x: number) {
    this.v.setUint32(this.at, x >>> 0, true);
    this.at += 4;
    return this;
  }
  f32(x: number) {
    this.v.setFloat32(this.at, x, true);
    this.at += 4;
    return this;
  }
  f64(x: number) {
    this.v.setFloat64(this.at, x, true);
    this.at += 8;
    return this;
  }
  u64(x: bigint) {
    this.v.setBigUint64(this.at, x, true);
    this.at += 8;
    return this;
  }
  bytes(b: Uint8Array) {
    new Uint8Array(this.v.buffer, this.at, b.length).set(b);
    this.at += b.length;
    return this;
  }
  name(b: Uint8Array) {
    return this.u8(b.length).bytes(b);
  }
  block(b: Float64Array) {
    for (let i = 0; i < PLAYER_LEN; i++) this.f64(b[i]);
    return this;
  }
  done(): Uint8Array {
    if (this.at !== this.v.byteLength) throw new Error(`encoder wrote ${this.at} of ${this.v.byteLength} bytes`);
    return new Uint8Array(this.v.buffer);
  }
}

class R {
  readonly v: DataView;
  at = 1;
  constructor(readonly b: Uint8Array) {
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  private need(n: number) {
    if (this.at + n > this.v.byteLength) throw new DecodeError("truncated");
    const a = this.at;
    this.at += n;
    return a;
  }
  u8() {
    return this.v.getUint8(this.need(1));
  }
  u16() {
    return this.v.getUint16(this.need(2), true);
  }
  u32() {
    return this.v.getUint32(this.need(4), true);
  }
  f32() {
    return this.v.getFloat32(this.need(4), true);
  }
  f64() {
    return this.v.getFloat64(this.need(8), true);
  }
  u64() {
    return this.v.getBigUint64(this.need(8), true);
  }
  bytes(n: number) {
    const a = this.need(n);
    return this.b.slice(a, a + n);
  }
  block(): Float64Array {
    const out = new Float64Array(PLAYER_LEN);
    for (let i = 0; i < PLAYER_LEN; i++) out[i] = this.f64();
    return out;
  }
  name(): string {
    return TEXT.decode(this.bytes(this.u8()));
  }
  end<T>(m: T): T {
    if (this.at !== this.v.byteLength) throw new DecodeError("oversize");
    return m;
  }
}

export function encodeClient(m: ClientMsg): Uint8Array {
  switch (m.kind) {
    case "hello":
      return new W(KIND.hello, 1).done();
    case "inputs": {
      const w = new W(KIND.inputs, 2 + (INPUT_BYTES + 2) * m.inputs.length).u8(m.inputs.length);
      m.inputs.forEach((b, i) => w.bytes(b).u16(drawnBack(inputTick(b), m.drawn[i])));
      return w.done();
    }
    case "ping":
      return new W(KIND.ping, 13).u32(m.id).f64(m.clientTime).done();
    case "blockRequest":
      return new W(KIND.blockRequest, 5).u32(m.tick).done();
  }
}

export function decodeClient(b: Uint8Array): ClientMsg {
  if (b.length === 0) throw new DecodeError("empty");
  const r = new R(b);
  switch (b[0]) {
    case KIND.hello:
      return r.end({ kind: "hello" });
    case KIND.inputs: {
      const inputs: Uint8Array[] = [],
        drawn: number[] = [];
      for (let n = r.u8(); n > 0; n--) {
        const b = r.bytes(INPUT_BYTES),
          back = r.u16();
        inputs.push(b);
        drawn.push(back === DRAWN_NONE ? NaN : inputTick(b) - back / DRAWN_STEPS);
      }
      return r.end({ kind: "inputs", inputs, drawn });
    }
    case KIND.ping:
      return r.end({ kind: "ping", id: r.u32(), clientTime: r.f64() });
    case KIND.blockRequest:
      return r.end({ kind: "blockRequest", tick: r.u32() });
    default:
      throw new DecodeError("unknownKind");
  }
}

export function encodeServer(m: ServerMsg): Uint8Array {
  switch (m.kind) {
    case "welcome":
      return new W(KIND.welcome, 19 + PLAYER_LEN * 8)
        .u16(m.seat)
        .u32(m.tick)
        .u32(m.seed)
        .u64(m.run)
        .block(m.block)
        .done();
    case "snapshot": {
      const w = new W(KIND.snapshot, 15 + 36 * m.others.length)
        .u32(m.tick)
        .u32(m.hash)
        .u32(m.edited)
        .u16(m.others.length);
      for (const o of m.others) {
        w.u16(o.seat)
          .f32(o.pos[0])
          .f32(o.pos[1])
          .f32(o.pos[2])
          .u16(o.yaw)
          .u16(o.pitch)
          .u8(o.stance)
          .u8(o.flags)
          .u8(o.weapon)
          .u32(o.fit ?? 0)
          .u16(o.shots)
          .u8(o.generation)
          .u8(o.eye)
          .u8(o.carrier ?? 1)
          .u8(o.health)
          .u8(o.armor ?? 0)
          .u16((o.miss?.[0] ?? 0) & 0xffff)
          .u16((o.miss?.[1] ?? 0) & 0xffff);
      }
      return w.done();
    }
    case "pong":
      return new W(KIND.pong, 21)
        .u32(m.id)
        .f64(m.clientTime)
        .u32(m.tick)
        .u32(m.newest ?? NONE)
        .done();
    case "block":
      return new W(KIND.block, 5 + PLAYER_LEN * 8).u32(m.tick).block(m.block).done();
    case "skipped":
      return new W(KIND.skipped, 9).u32(m.from).u32(m.count).done();
    case "hit":
      return new W(KIND.hit, 13)
        .u16(m.victim)
        .u8(ZONES.indexOf(m.zone))
        .f32(m.damage)
        .u8(+m.killed)
        .u32(m.fired)
        .done();
    case "shield":
      return new W(KIND.shield, 5).u32(m.until).done();
    case "damaged":
      return new W(KIND.damaged, 32)
        .u16(m.attacker)
        .u8(ZONES.indexOf(m.zone))
        .f32(m.damage)
        .u16(m.from)
        .u32(m.tick)
        .f64(m.health)
        .f64(m.armor)
        .u8(m.carrier)
        .u8(m.state)
        .done();
    case "kill":
      return new W(KIND.kill, 24)
        .u16(m.killer)
        .u16(m.victim)
        .u8(m.weapon)
        .u32(m.fit)
        .u8(+m.head)
        .u32(m.fired)
        .u16(m.shot)
        .u8(m.ammo)
        .u16(m.back)
        .u32(m.tick)
        .done();
    case "matchState": {
      const names = m.scores.map((s) => UTF8.encode(s.name));
      const w = new W(KIND.matchState, 13 + names.reduce((t, n) => t + 13 + n.length, 0))
        .u8(+m.over)
        .u32(m.ticksLeft)
        .u8(m.scores.length);
      m.scores.forEach((s, i) =>
        w
          .u32(s.who)
          .u8(s.seat ?? GONE_SEAT)
          .u16(s.kills)
          .u16(s.deaths)
          .u16(s.ping ?? NO_PING)
          .u8(WON.indexOf(s.won))
          .name(names[i]),
      );
      return w.u16(m.killLimit).u32(m.matchNumber).done();
    }
    case "back":
      return new W(KIND.back, 21).u16(m.seat).u32(m.tick).f32(m.at[0]).f32(m.at[1]).f32(m.at[2]).u16(m.yaw).done();
    case "rescued": {
      const w = new W(KIND.rescued, 7 + 8 * MOVE_LEN).u16(m.seat).u32(m.tick);
      for (let i = 0; i < MOVE_LEN; i++) w.f64(m.mv[i]);
      return w.done();
    }
  }
}

export function decodeServer(b: Uint8Array): ServerMsg {
  if (b.length === 0) throw new DecodeError("empty");
  const r = new R(b);
  switch (b[0]) {
    case KIND.welcome:
      return r.end({ kind: "welcome", seat: r.u16(), tick: r.u32(), seed: r.u32(), run: r.u64(), block: r.block() });
    case KIND.snapshot: {
      const tick = r.u32(),
        hash = r.u32(),
        edited = r.u32(),
        others: Other[] = [];
      for (let n = r.u16(); n > 0; n--) {
        const o: Other = {
          seat: r.u16(),
          pos: [r.f32(), r.f32(), r.f32()],
          yaw: r.u16(),
          pitch: r.u16(),
          stance: r.u8(),
          flags: r.u8(),
          weapon: r.u8(),
          fit: r.u32(),
          shots: r.u16(),
          generation: r.u8(),
          eye: r.u8(),
          carrier: r.u8(),
          health: r.u8(),
          armor: r.u8(),
        };
        const miss: [number, number] = [(r.u16() << 16) >> 16, (r.u16() << 16) >> 16];
        if (miss[0] || miss[1]) o.miss = miss;
        others.push(o);
      }
      return r.end({ kind: "snapshot", tick, hash, edited, others });
    }
    case KIND.pong: {
      const id = r.u32(),
        clientTime = r.f64(),
        tick = r.u32(),
        newest = r.u32();
      return r.end({ kind: "pong", id, clientTime, tick, newest: newest === NONE ? null : newest });
    }
    case KIND.block:
      return r.end({ kind: "block", tick: r.u32(), block: r.block() });
    case KIND.skipped:
      return r.end({ kind: "skipped", from: r.u32(), count: r.u32() });
    case KIND.shield:
      return r.end({ kind: "shield", until: r.u32() });
    case KIND.hit:
      return r.end({
        kind: "hit",
        victim: r.u16(),
        zone: ZONES[r.u8()],
        damage: r.f32(),
        killed: r.u8() === 1,
        fired: r.u32(),
      });
    case KIND.damaged:
      return r.end({
        kind: "damaged",
        attacker: r.u16(),
        zone: ZONES[r.u8()],
        damage: r.f32(),
        from: r.u16(),
        tick: r.u32(),
        health: r.f64(),
        armor: r.f64(),
        carrier: r.u8(),
        state: r.u8(),
      });
    case KIND.kill:
      return r.end({
        kind: "kill",
        killer: r.u16(),
        victim: r.u16(),
        weapon: r.u8(),
        fit: r.u32(),
        head: r.u8() === 1,
        fired: r.u32(),
        shot: r.u16(),
        ammo: r.u8(),
        back: r.u16(),
        tick: r.u32(),
      });
    case KIND.matchState: {
      const over = r.u8() === 1,
        ticksLeft = r.u32(),
        scores: Score[] = [];
      for (let n = r.u8(); n > 0; n--) {
        const who = r.u32(),
          seat = r.u8(),
          kills = r.u16(),
          deaths = r.u16(),
          ping = r.u16(),
          won = WON[r.u8()];
        scores.push({
          who,
          seat: seat === GONE_SEAT ? null : seat,
          kills,
          deaths,
          assists: 0,
          team: null,
          number: null,
          bot: false,
          ping: ping === NO_PING ? null : ping,
          finish: null,
          ...(won !== undefined && { won }),
          inPlay: false,
          name: r.name(),
        });
      }
      return r.end({
        kind: "matchState",
        over,
        ticksLeft,
        scores,
        teams: null,
        killLimit: r.u16(),
        matchNumber: r.u32(),
      });
    }
    case KIND.back:
      return r.end({ kind: "back", seat: r.u16(), tick: r.u32(), at: [r.f32(), r.f32(), r.f32()], yaw: r.u16() });
    case KIND.rescued: {
      const seat = r.u16(),
        tick = r.u32(),
        mv: number[] = [];
      for (let i = 0; i < MOVE_LEN; i++) mv.push(r.f64());
      return r.end({ kind: "rescued", seat, tick, mv });
    }
    default:
      throw new DecodeError("unknownKind");
  }
}

/** A score's `won` by its wire byte. */
const WON = [undefined, false, true, null];
const TURN = 2 * Math.PI;
/** Snapshot yaw: a whole turn in 65536 steps, read as signed so it lies in [-π, π) as the client's own input yaw does. */
export const yawOf = (v: number) => (((v << 16) >> 16) / 65536) * TURN;
/** Snapshot pitch: -pi/2 to pi/2 in 65536 steps. */
export const pitchOf = (v: number) => (v / 65535) * Math.PI - Math.PI / 2;
/** Which way a body's hips face, radians as yaw; the turn step under way, 1 to the left, -1 to the right, 0 none; the ticks it has run. */
export interface Hips {
  facing: number;
  step: number;
  ticks: number;
}
/** Ticks a turn step takes (rules body_state.rs). */
export const STEP_TICKS = 29;
/** Hips as a record carries them. */
export const hipsU16 = (h: Hips) =>
  (Math.round(((((h.facing % TURN) + TURN) % TURN) / TURN) * 1024) & 1023) |
  ((h.step === 0 ? 0 : h.ticks + 1 + (h.step < 0 ? STEP_TICKS : 0)) << 10);
export const hipsOf = (v: number): Hips => {
  const step = v >> 10,
    right = step > STEP_TICKS;
  return {
    facing: yawOf((v & 1023) << 6),
    step: right ? -1 : Math.sign(step),
    ticks: Math.max(0, step - 1 - (right ? STEP_TICKS : 0)),
  };
};
export const yawU16 = (yaw: number) => Math.round(((((yaw % TURN) + TURN) % TURN) / TURN) * 65536) & 0xffff;
export const pitchU16 = (pitch: number) =>
  Math.min(65535, Math.max(0, Math.round(((pitch + Math.PI / 2) / Math.PI) * 65535)));

/** The input tick written in a packed input's first four bytes. */
export const inputTick = (b: Uint8Array) => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
