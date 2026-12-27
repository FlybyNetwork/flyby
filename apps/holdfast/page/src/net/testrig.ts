// A fake server and the rig that runs a NetClient against it in fake time, shared by the tests of the page's netcode. The
// fake steps as src/link/link.ts does: inputs held by tick, the seat first stepped on its first input, each tick after it
// on its own input or waited for, Skipped once the page has jumped over ticks, a snapshot every 2nd tick (none before the
// seat's first step). It is stricter in two things: it answers a BlockRequest with the very tick asked for, from a history
// of 64, and only so often.
import { expect } from "vitest";
import { loadSim, type SimExports } from "../../rules/js/sim-wasm.ts";
import { buttons } from "../sim/input.ts";
import { NetClient, type Ask, type ClientOptions, type Link } from "./client.ts";
import * as P from "./protocol.ts";
import { TRAVERSAL_OVER, VAULT_EXIT_SPEED } from "../sim/numbers.ts";
import type { OtherRecord } from "./others.ts";
import { hashBlock, ownRules, putMove, type OwnRules } from "./rules.ts";
import layout from "../../rules/js/layout.json";

const GROUNDED = layout.names.split(",").indexOf("mv.grounded"),
  HEALTH = layout.names.split(",").indexOf("health"),
  ARMOR = HEALTH + 1,
  DEAD = HEALTH + 2,
  CARRIER = layout.names.split(",").indexOf("carrier");

/** The block of a life as the match gives it, standing in the test world with open ground around. */
export const SPAWN = await (async () => {
  const sim = await loadSim();
  sim.hf_world_test();
  const rules = ownRules(sim, 11);
  if (sim.hf_port_life(0, 0, 8, 0, -4, 0, 0, 30) !== 0) throw new Error("hf_port_life refused");
  return rules.save();
})();
export const MS = 1000 / P.TICK_RATE;
/** Ticks waited for an input that has not come before the page is taken to have jumped over them. */
const PATIENCE = 24;
export const BLOCK_RATE = 2,
  BLOCK_BURST = 4;

/** One direction of a link: `delay` ms, in the order sent; `hold` keeps everything until released (a blocked thread). */
export class Pipe {
  q: { at: number; b: Uint8Array }[] = [];
  delay = 10;
  hold = false;
  push(now: number, b: Uint8Array) {
    this.q.push({ at: Math.max(this.q.at(-1)?.at ?? 0, now + this.delay), b });
  }
  due(now: number): Uint8Array[] {
    if (this.hold) return [];
    const out = this.q.filter((m) => m.at <= now);
    this.q = this.q.filter((m) => m.at > now);
    return out.map((m) => m.b);
  }
}

/** The fake server's Welcome: its run, and whether its block is the body as it stands (else a fresh one at SPAWN). */
export const fakeWelcome = { run: 7n, live: false };

/** The Damaged of a hit whose player, stepped at tick `t`, is left as in `b`. */
const hurtMsg = (b: Float64Array, t: number) =>
  P.encodeServer({
    kind: "damaged",
    attacker: 3,
    zone: "chest",
    damage: 20,
    from: 0,
    tick: t + 1,
    health: b[HEALTH],
    armor: b[ARMOR],
    carrier: b[CARRIER],
    state: b[DEAD],
  });

export class FakeServer {
  rules: OwnRules;
  tick = 1000;
  t0 = 0;
  stalled = false;
  private stepped = false;
  private held = new Map<number, Uint8Array>();
  private newest: number | null = null;
  /** Inputs messages taken. */
  taken = 0;
  private hist = new Map<number, Float64Array>();
  /** A tick at which the seat is moved teleportBy metres along x (or teleportAxis): a true misprediction. */
  teleportAt = -1;
  teleportBy = 1;
  teleportAxis = 0;
  /** Changes the match makes to the seat's block after stepping a tick (damage, a placing). */
  readonly changes = new Map<number, (b: Float64Array) => void>();
  /** Changes as `changes` that took health: told to the seat with what it is left, and a death's Block sent unasked. */
  readonly hurts = new Map<number, (b: Float64Array) => void>();
  private pushed = false;
  /** The newest BlockRequest waiting on the allowance, and the time of the last call. */
  private asked: number | null = null;
  private at = 0;
  /** A rescue after tick t: the player put at the place, still, and told to its own seat. */
  readonly rescues = new Map<number, [number, number, number]>();
  /** The two newest ticks stepped from a changed block, older first. */
  private edits = [0, 0];
  /** BlockRequests past the rate, given up for a newer one. */
  ignored = 0;
  /** Answers a BlockRequest in its own way: with the block of `tick` once the server has stepped past `after`
   *  (Infinity: never). Null answers as the server does. */
  redirect: ((asked: number) => { tick: number; after: number } | null) | null = null;
  private later: { tick: number; after: number }[] = [];
  /** Ticks stepped with the trigger pulled. */
  readonly fired = new Set<number>();
  /** Other players' records for a snapshot of tick t. */
  others: (t: number) => P.Other[] = () => [];
  private tokens = BLOCK_BURST;
  private refilled = 0;
  constructor(
    readonly sim: SimExports,
    private send: (b: Uint8Array) => void,
  ) {
    this.rules = ownRules(sim, 11);
    this.rules.load(SPAWN);
  }
  wall(now: number) {
    return 1000 + Math.floor(((now - this.t0) * P.TICK_RATE) / 1000);
  }
  private token() {
    this.tokens = Math.min(BLOCK_BURST, this.tokens + ((this.at - this.refilled) * BLOCK_RATE) / 1000);
    this.refilled = this.at;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
  private answer() {
    if (this.asked === null) return;
    if (!this.hist.size) {
      this.asked = null;
      return;
    }
    if (!this.token()) return;
    const kept = this.hist.get(this.asked) ? this.asked : Math.max(...this.hist.keys());
    this.asked = null;
    this.send(P.encodeServer({ kind: "block", tick: kept, block: this.hist.get(kept)! }));
  }
  receive(now: number, b: Uint8Array) {
    this.at = now;
    const m = P.decodeClient(b);
    if (m.kind === "hello")
      this.send(
        P.encodeServer({
          kind: "welcome",
          seat: 0,
          tick: this.wall(now),
          seed: 11,
          run: fakeWelcome.run,
          block: fakeWelcome.live ? this.rules.save() : SPAWN,
        }),
      );
    else if (m.kind === "ping")
      this.send(
        P.encodeServer({ kind: "pong", id: m.id, clientTime: m.clientTime, tick: this.wall(now), newest: this.newest }),
      );
    else if (m.kind === "blockRequest") {
      expect(m.tick).not.toBe(0xffffffff);
      const r = this.redirect?.(m.tick);
      if (r) {
        this.later.push(r);
        return;
      }
      if (this.asked !== null) this.ignored++;
      this.asked = m.tick;
      this.answer();
    } else if (m.kind === "inputs") {
      this.taken++;
      for (const i of m.inputs) {
        const t = P.inputTick(i);
        if (t >= this.tick) this.held.set(t, i);
        this.newest = Math.max(this.newest ?? 0, t);
      }
    }
  }
  advance(now: number) {
    if (this.stalled) return;
    this.at = now;
    for (let owed = this.wall(now) + 1 - this.tick; owed > 0; owed--) {
      if (this.stepped && !this.held.has(this.tick)) {
        const next = Math.min(...this.held.keys());
        if (owed < PATIENCE || next === Infinity) break;
        this.send(P.encodeServer({ kind: "skipped", from: this.tick, count: next - this.tick }));
        this.tick = next;
      }
      this.step();
    }
    for (const r of this.later.filter((r) => this.tick > r.after))
      this.send(P.encodeServer({ kind: "block", tick: r.tick, block: this.hist.get(r.tick)! }));
    this.later = this.later.filter((r) => this.tick <= r.after);
  }
  /** The server's block of tick t, while held. */
  kept(t: number) {
    return this.hist.get(t);
  }
  private step() {
    const t = this.tick++,
      inp = this.held.get(t);
    this.held.delete(t);
    if (inp) {
      this.rules.step(inp);
      this.stepped = true;
      if (this.rules.fired()) this.fired.add(t);
    }
    // A body lifted off its footing is in the air: left grounded, the rules would step it straight back down.
    if (t === this.teleportAt) {
      const b = this.rules.save();
      b[this.teleportAxis] += this.teleportBy;
      if (this.teleportAxis === 1 && this.teleportBy > 0) b[GROUNDED] = 0;
      this.rules.load(b);
    }
    if (this.stepped) {
      this.hist.set(t, this.rules.save());
      this.hist.delete(t - 64);
    }
    if (this.pushed && this.token()) {
      this.pushed = false;
      this.asked = null;
      this.send(P.encodeServer({ kind: "block", tick: t, block: this.rules.save() }));
    }
    this.answer();
    // No snapshot for a seat not yet stepped.
    if (t % 2 === 0 && this.stepped)
      this.send(
        P.encodeServer({
          kind: "snapshot",
          tick: t,
          hash: hashBlock(this.rules.block()),
          edited: this.edits[1] <= t ? this.edits[1] : this.edits[0],
          others: this.others(t),
        }),
      );
    const hurt = this.hurts.get(t);
    if (hurt) {
      const b = this.rules.save();
      hurt(b);
      this.rules.load(b);
      if (this.edits[1] !== t + 1) this.edits = [this.edits[1], t + 1];
      this.send(hurtMsg(b, t));
      this.pushed ||= b[DEAD] === 1;
    }
    const change = this.changes.get(t);
    if (change) {
      const b = this.rules.save();
      change(b);
      this.rules.load(b);
      if (this.edits[1] !== t + 1) this.edits = [this.edits[1], t + 1];
    }
    const at = this.rescues.get(t);
    if (at) {
      const b = this.rules.save(),
        mv = [...b.subarray(0, P.MOVE_LEN)];
      [mv[0], mv[1], mv[2], mv[3], mv[4], mv[5]] = [...at, 0, 0, 0];
      putMove(b, mv);
      this.rules.load(b);
      if (this.edits[1] !== t + 1) this.edits = [this.edits[1], t + 1];
      this.send(P.encodeServer({ kind: "rescued", seat: 0, tick: t + 1, mv }));
    }
  }
}

/** Forward, turning, jumping and firing now and then: every input differs from the one before. */
export const play = (t: number): Ask => ({
  stance: "stand",
  forward: 1,
  right: t % 200 < 50 ? 0.5 : 0,
  yaw: t * 0.013,
  pitch: 0.1 * Math.sin(t / 30),
  buttons: buttons({ jump: t % 97 === 0, fire: t % 40 < 2, sprint: t % 300 < 100 }),
});

/** The client advanced at `fps` frames a second; messages are handled as they come, between frames, as in a page.
 *  `frames(i)` scales frame i's length: a frame longer than the usual blocks the page (no message handled) for all of
 *  it but the usual frame. */
export async function rig(
  sample: (t: number, takes: boolean) => Ask = play,
  fps = 500,
  upLink: Partial<Pipe> = {},
  frames: (i: number) => number = () => 1,
  stepMs = 0,
  make: (o: ClientOptions) => NetClient = (o) => new NetClient(o),
  page?: (t: number) => void,
) {
  const [cs, ss] = [await loadSim(), await loadSim()];
  cs.hf_world_test();
  ss.hf_world_test();
  let now = 0;
  const up = new Pipe(),
    down = new Pipe();
  Object.assign(up, upLink);
  const server = new FakeServer(ss, (b) => down.push(now, b));
  const link: Link = { send: (b) => up.push(now, b), close() {}, onmessage: null, onclose: null };
  // `stepMs`: the client's clock runs on by this much per input made, so its stepping budget is spent as on a host.
  let busy = 0;
  const client = make({
    sim: cs,
    link,
    sample: (t, takes) => {
      busy += stepMs;
      return sample(t, takes);
    },
    now: () => now + busy,
  });
  const frame = 1000 / fps;
  let nextFrame = 0,
    busyUntil = 0,
    i = 0;
  const w = {
    client,
    server,
    up,
    down,
    link: link as Link,
    hitch: false,
    hidden: false,
    /** What a page frame does: the client's advance, unless a test plays the page. */
    frame: page ?? ((t: number) => client.advance(t)),
    get now() {
      return now;
    },
    run(ms: number, each?: () => void) {
      for (const end = now + ms; now < end;) {
        now += 2;
        busy = 0;
        if (!server.stalled) for (const b of up.due(now)) server.receive(now, b);
        server.advance(now);
        if (!w.hitch && now >= busyUntil) {
          // To the link of the moment: a test may open another (a session joined again), cutting the first off.
          for (const b of down.due(now)) w.link.onmessage?.(b);
          if (!w.hidden && now >= nextFrame) {
            w.frame(now);
            const g = frame * frames(i++);
            busyUntil = g > frame ? now + g - frame : 0;
            nextFrame += g;
            while (nextFrame <= now) nextFrame += frame;
          }
        }
        each?.();
      }
    },
  };
  w.run(1500);
  // A page of its own starts the clock when it allows.
  if (!page) expect(client.state).toBe("playing");
  return w;
}
export type Rig = Awaited<ReturnType<typeof rig>>;

export const k = (w: Rig) => w.client.counters;
/** Every snapshot received lands in one outcome. */
export const accounted = (w: Rig) => {
  const o = k(w).outcomes;
  expect(o.match + o.mismatch + o.stale + o.unchecked).toBe(k(w).snapshots);
};
/** A snapshot of tick T (odd: between the server's own) whose hash no prediction has: a mismatch on purpose. */
export const wrong = (T: number) =>
  P.encodeServer({ kind: "snapshot", tick: T, hash: 0xdeadbeef, edited: 0, others: [] });
export const oddTick = (w: Rig) => (w.server.tick - 1) | 1;

// The owner's own run of a climb tick by tick, as the rules step it: it begins on tick `begin` at time
// `t0` (above zero for one caught from the air), runs a tick a tick and ends on the first tick its time reaches `seconds`.
// Its velocity is zero before and through the climb; from the end tick on, a kind that goes over keeps its exit
// velocity along its facing (standing in for whatever its input does next) and one up onto stays still. It moves a
// metre along its facing over the climb.
export function ownerClimb(begin: number, t0: number, seconds: number, fromGround: boolean, kind = 5) {
  let end = begin,
    t = t0;
  while (t < seconds) {
    t += 1 / P.TICK_RATE;
    end++;
  }
  const heading = 1,
    fx = -Math.sin(heading),
    fz = -Math.cos(heading),
    exit = TRAVERSAL_OVER[kind] ? VAULT_EXIT_SPEED : 0;
  const at = (k: number) => ({
    climb: k >= begin && k < end ? t0 + (k - begin) / P.TICK_RATE : null,
    grounded: k < begin ? fromGround : k === begin ? fromGround : k >= end,
    vel: (k >= end ? [fx * exit, 0, fz * exit] : [0, 0, 0]) as [number, number, number],
  });
  const pos = (k: number): [number, number, number] => {
    const along = Math.max(0, Math.min(1, (k - begin) / (end - begin))) + (Math.max(0, k - end) / P.TICK_RATE) * exit;
    return [fx * along, 1, fz * along];
  };
  const record = (k: number): OtherRecord => {
    const s = at(k);
    return {
      tick: k,
      pos: pos(k),
      yaw: 0,
      pitch: 0,
      stance: 0,
      weapon: 5,
      health: 100,
      shots: 0,
      flags: s.grounded ? P.FLAGS.grounded : 0,
      climb: s.climb === null ? null : { kind, t: Math.round(s.climb * 128) / 128, heading, begin, end },
      lean: 0,
      eye: 1.62,
      swim: 0,
      swimPitch: 0,
      carrier: 3,
      armor: 0,
      insert: 0,
      using: 0,
      plate: 0,
    };
  };
  return { end, at, record };
}
