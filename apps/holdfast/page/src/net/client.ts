import type { SimExports } from "../../rules/js/sim-wasm.ts";
import { packInput, type PlayerInput } from "../sim/input.ts";
import { Clock, PING_EVERY_MS } from "./clock.ts";
import { Others } from "./others.ts";
import { Scoreboard } from "./scoreboard.ts";

import {
  CLOSE,
  decodeServer,
  encodeClient,
  INPUT_BYTES,
  PLAYER_LEN,
  RING,
  SKIP_LIMIT,
  SNAPSHOT_EVERY,
  TICK_RATE,
  WINDOW,
  yawOf,
  type ServerMsg,
} from "./protocol.ts";
import { hashBlock, ownRules, putMove, type OwnRules } from "./rules.ts";

/** The way to the match and back. */
export interface Link {
  send(b: Uint8Array): void;
  close(code?: number): void;
  onmessage: ((b: Uint8Array) => void) | null;
  onclose: ((code: number) => void) | null;
  /** How long frames must have come smoothly before play starts on it, where that is not SETTLE_MS. */
  readonly settleMs?: number;
}

/** One tick's ask; the client writes the tick. */
export type Ask = Omit<PlayerInput, "tick"> & {
  /** What the input's shot was aimed at, when not the frame now on screen. */ seen?: Seen;
};
/** The tick other players were drawn at on a frame (NaN: not known). */
export interface Seen {
  drawn: number;
}
type Reason = "join" | "history" | "skipped" | "resync" | "match" | "unexplained";
/** What became of one snapshot: matched; mismatched (a block asked for, or already asked); stale (not newer than one
 *  handled); unchecked (before play, before the seat's first step, or during a resync). */
type Outcome = "match" | "mismatch" | "stale" | "unchecked";
type Snapshot = Extract<ServerMsg, { kind: "snapshot" }>;

/** Ticks of inputs and predicted blocks kept (3 s, a third of a MB of blocks): every tick the server can owe before it skips,
 *  the client's lead and a second of snapshot delay, so a stall the server catches up on is checked, not resynced. */
export const HIST = SKIP_LIMIT + WINDOW + TICK_RATE;
/** Inputs in every message at least, acknowledged or not. */
const MIN_REPEAT = 5;
/** Local ticks always stepped in one advance; more are stepped while STEP_BUDGET_MS lasts. */
const MAX_STEPS = 16;
const STEP_BUDGET_MS = 2;
/** Ticks the clock's speed may add or take in one call, whatever its length: with the speed's 0.1 a tick it steers
 *  every call of up to 5 ticks in full, and a gap of any length (a hitch, a hidden tab) moves the clock by at most this
 *  beyond its real time, so no burst ahead and no pull-back after. */
const STEER_MAX = 0.5;
/** Ticks owed (2 s) past which the client stops stepping them and jumps to the clock's tick, resyncing from a block. */
export const CATCHUP = 128;
/** A block asked for and not come by then may be asked for again at the next mismatch. */
const REASK_MS = 500;
/** BlockRequests sent: a burst, then a rate a second. As many as the server answers (BLOCK_BURST, BLOCK_RATE):
 *  one bunched on the way past that waits there for its turn. */
export const ASK_BURST = 4,
  ASK_RATE = 2;
/** An ask with no Block by then is taken as lost: as long as a burst takes to come back, so asks all lost keep to ASK_RATE. */
const ASK_LOST_MS = (1000 * ASK_BURST) / ASK_RATE;

interface NetCounters {
  rttMs: number;
  jitterMs: number;
  margin: number;
  target: number;
  speed: number;
  resyncs: number;
  corrections: Record<Reason, number>;
  correctionMetres: { total: number; max: number; last: number };
  /** Every snapshot received lands in exactly one outcome. */
  outcomes: Record<Outcome, number>;
  /** Snapshots compared with the prediction; of those, the ones that matched with nothing to redo. */
  compared: number;
  matched: number;
  /** After a correction, whether the next compared snapshot matched. */
  converged: number;
  correctedAgain: number;
  replayedTicks: number;
  maxReplay: number;
  caughtUp: number;
  jumped: number;
  inputsSent: number;
  inputMessages: number;
  snapshots: number;
  snapshotsSkipped: number;
  blockRequests: number;
  blocks: number;
  skips: number;
}

type ClientState = "hello" | "welcomed" | "playing" | "closed";

export interface ClientOptions {
  /** The rules' wasm, its world already loaded, an instance of its own (the Welcome wipes its players). */
  sim: SimExports;
  link: Link;
  /** `takes`: the server should still take this tick's input; false for one made too late, as a call catches up. */
  sample: (tick: number, takes: boolean) => Ask;
  /** The tick other players are drawn at on the frame on screen (view.ts Playout), read as each input is made and sent
   *  with it so the server judges its shots against the bodies seen; NaN or left out: not known. */
  drawn?: () => number;
  /** Each snapshot after it is handled, with what became of it. */
  onSnapshot?: (s: Snapshot, outcome: Outcome) => void;
  /** The clock in ms (performance.now by default); tests drive it. */
  now?: () => number;
  /** Each tick when first predicted, right after its step (the rules' out buffer is that tick's): a tick stepped again
   *  in a replay or after a clock move back is not reported again. */
  onTick?: (tick: number) => void;
}

/** `complete`: every input behind every mismatch it answers was held. */
type Pending = { tick: number; reason: Reason; at: number; complete: boolean };
type Awaiting = { reason: Reason; base: number };
/** Rules steps one join search may take in one message (all candidates would be about HIST squared over 2): enough for
 *  a first step 90 ticks before the block when no snapshot placed it (a second of lost snapshots); past it the answer
 *  is 'history'. */
const JOIN_STEPS = 4096;
/** Reasons a restart keeps over its own: a mismatch with no restart to explain it. */
const RANK: Partial<Record<Reason, number>> = { history: 1, unexplained: 2 };

type KillScore = ReturnType<Scoreboard["at"]>;
/** A match event as kept for its reader. A kill carries the scores its two seats had as it arrived (`by` the killer's,
 *  `of` the victim's): the scoreboard sent right behind it may show the seat empty, or with its next holder. */
export type MatchEvent =
  | Extract<ServerMsg, { kind: "hit" | "damaged" | "back" | "rescued" }>
  | (Extract<ServerMsg, { kind: "kill" }> & { by: KillScore; of: KillScore });
/** Match events held for a reader at most: a few seconds of the busiest fight. */
export const MATCH_EVENTS_KEPT = 256;
/** Own rescues remembered for stepping again: every one a replay can reach back to, at one per half second at most. */
const RESCUES_KEPT = Math.ceil(HIST / (TICK_RATE / 2)) + 1;

export class NetClient {
  state: ClientState = "hello";
  closeCode = 0;
  /** Why this client closed the link itself (a server message it could not handle), else null. */
  error: string | null = null;
  seat = -1;
  /** The server run's id from the Welcome. */
  runId = 0n;
  /** The next tick this client steps. */
  tick = 0;
  /** The server's tick as last heard: its Welcome's, then its newest snapshot's. */
  serverTick = 0;
  readonly clock = new Clock();
  readonly others = new Others();
  /** The match's scoreboard as last heard. */
  readonly scoreboard = new Scoreboard();
  /** The newest match state heard (every player's score, time left, playing or over), null before the first. */
  matchState: Extract<ServerMsg, { kind: "matchState" }> | null = null;
  /** The match's events in the order heard (hits, damage taken, kills, comings back), oldest first: a reader takes
   *  them with splice. Past MATCH_EVENTS_KEPT unread the oldest go. */
  readonly matchEvents: MatchEvent[] = [];
  readonly counters: NetCounters = {
    rttMs: 0,
    jitterMs: 0,
    margin: NaN,
    target: 0,
    speed: 1,
    resyncs: 0,
    corrections: { join: 0, history: 0, skipped: 0, resync: 0, match: 0, unexplained: 0 },
    correctionMetres: { total: 0, max: 0, last: 0 },
    outcomes: { match: 0, mismatch: 0, stale: 0, unchecked: 0 },
    compared: 0,
    matched: 0,
    converged: 0,
    correctedAgain: 0,
    replayedTicks: 0,
    maxReplay: 0,
    caughtUp: 0,
    jumped: 0,
    inputsSent: 0,
    inputMessages: 0,
    snapshots: 0,
    snapshotsSkipped: 0,
    blockRequests: 0,
    blocks: 0,
    skips: 0,
  };
  /** Counts every change to the prediction that is not a tick stepped in time: a replay, a block loaded, the tick moved
   *  by a resync or a clock move, ticks caught up on a snapshot. A host drawing the player compares it frame to frame to
   *  see that one happened since its last frame. */
  jumps = 0;
  /** The newest tick whose block or timing such a change altered (a clock move alters the timing of all: the newest
   *  tick the moved clock steps to). A host drawing behind the newest tick sees a change only once its drawn moment
   *  reaches the ticks changed: until the drawn moment passes this, what it shows may hold one. */
  touchedTo = -1;
  readonly cost = { replays: 0 };

  private rules: OwnRules | null = null;
  private welcomeBlock = new Float64Array(PLAYER_LEN);
  private firstTick = -1;
  /** Ticks before it are not reconciled again: the first tick, or the tick after the last block loaded or jump. */
  private base = -1;
  /** The newest tick up to which every input stepped is held. */
  private knownTo = -1;
  private confirmedTo = -1;
  private loaded = false;
  private joined = false;
  private acked = -1;
  private sentUpTo = -1;
  /** The newest tick of the last Inputs message sent. */
  private lastTop = -1;
  private lastSnap = -1;
  /** The first snapshot's tick: the seat was stepped by then, so its first step is at or before it. */
  private firstApplied = -1;
  private pendingCheck = false;
  private pending: Pending | null = null;
  private awaiting: Awaiting | null = null;
  private acc = 0;
  /** The latest time an advance was handed: a `now` that repeats or runs back adds nothing. */
  private lastAdvance = 0;
  private nextPing = 0;
  private pingId = 1;
  /** Per Ping id (mod 64), the newest input tick sent before it, or -1. */
  private readonly pingTop = new Float64Array(64).fill(-1);
  /** Per Ping, how far into its next tick the client was. */
  private readonly pingPhase = new Float64Array(64);
  /** Per Ping id (mod 64), the id still waiting on its Pong, or -1. */
  private readonly pingOut = new Float64Array(64).fill(-1);
  private resyncPing = 0;
  /** The last few rescues of its own player: each tick stepped again from before one is stepped from its place. */
  private rescuedAt: { tick: number; mv: number[]; shown: boolean }[] = [];
  /** What hits left its own player, by the tick it is stepped from: put in whenever that tick is stepped again. */
  private hurtAt = new Map<number, Extract<ServerMsg, { kind: "damaged" }>>();
  /** The server's allowance as its Blocks show it, one taken for each that comes. */
  private asks = ASK_BURST;
  private askedAt = 0;
  /** The asks no Block has settled yet, each holding one of `asks`. */
  private unsettled: { tick: number; at: number }[] = [];
  /** The newest tick reported to onTick. */
  private heardTo = -1;
  private heardAt: number;
  private readonly now: () => number;
  // History rings: entry t % HIST holds tick t only when its tick slot says so; every read checks.
  private readonly mineTick = new Float64Array(HIST).fill(-1);
  private readonly mine = new Uint8Array(HIST * INPUT_BYTES);
  /** The drawn tick each input was made on (ClientOptions.drawn), by tick. */
  private readonly drawnAt = new Float64Array(HIST).fill(NaN);
  private readonly blockTick = new Float64Array(HIST).fill(-1);
  private readonly blocks = new Float64Array(HIST * PLAYER_LEN);
  private readonly hashes = new Uint32Array(HIST);

  constructor(private readonly o: ClientOptions) {
    this.now = o.now ?? (() => performance.now());
    this.heardAt = this.now();
    // The host's callback runs outside the guard: a throw there is the host's own, and leaves the link up.
    o.link.onmessage = (b) => {
      let host: (() => void) | void;
      try {
        host = this.receive(b);
      } catch (e) {
        if (e instanceof HostThrow) throw e.error;
        this.fail(`a server message could not be handled: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      host?.();
    };
    o.link.onclose = (code) => {
      this.state = "closed";
      if (this.error === null) this.closeCode = code;
    };
    this.send(encodeClient({ kind: "hello" }));
  }

  /** The predicted block of the tick last stepped (tick - 1), live: read it, never keep it. */
  own(): Float64Array | null {
    return this.rules ? this.rules.block() : null;
  }
  /** The tick the player was last placed on, as told: the Welcome's, then each Back for its own seat; -1 before. */
  placedAt = -1;
  /** The yaw (radians) its own last Back placed the player facing; null from the Welcome until one comes. */
  placedYaw: number | null = null;
  /** Its own return shield as the server last told it (Shield): the first tick it is over, -1 with none told since the
   *  Welcome. */
  shieldUntil = -1;
  /** The server's rescues of its own player taken into the prediction: a host shows each at once, never smoothed. */
  rescues = 0;
  /** The predicted block kept for tick t, if still held; live: read it, never keep it. */
  predicted(t: number): Float64Array | null {
    return this.blockAt(t);
  }
  /** The share of a tick owed past the last one stepped, 0 to 1: how far to draw from tick - 2 toward tick - 1. */
  get phase(): number {
    return Math.min(1, Math.max(0, this.acc));
  }
  /** The time owed past the last tick stepped, in ticks: below 0 while ticks stepped ahead of it (caught up on a
   *  snapshot, or moved over by a forward block load) wait for real time. */
  get owedTicks(): number {
    return this.acc;
  }
  /** Ms since the last server message (or since this client was made). */
  get silentMs(): number {
    return this.now() - this.heardAt;
  }

  /** Runs the clock to `now` (the clock Pongs are timed on): the ticks due, each predicted, then one Inputs message,
   *  then a Ping. Between the Welcome and the first input the host must call it, from a timer if hidden, as Pings start the
   *  clock. Once playing nothing is needed while hidden: a host may stop calling it
   *  (snapshots step the ticks owed) or call it from a slow timer (each call steps the time since the last). */
  advance(now: number): void {
    if (this.state === "closed" || this.state === "hello") return;
    const ticks = (Math.max(0, now - this.lastAdvance) * TICK_RATE) / 1000;
    this.lastAdvance = Math.max(this.lastAdvance, now);
    // Calls before the start count too, so the start's lead already has the host's frame in it.
    const steer = this.clock.called(ticks, this.state === "playing" ? STEER_MAX : 0);
    if (this.state !== "playing") return this.ping(now);
    this.acc += ticks + steer;
    // Owed past CATCHUP (a long hitch or a hidden tab): jump to the clock's tick and restart from the server's block.
    // The newest input sent is from before the time jumped over: no Pong measures the clock until one is sent from here.
    if (this.acc > CATCHUP) {
      this.counters.jumped++;
      this.resync("resync", this.tick + Math.floor(this.acc));
      this.resyncPing = Infinity;
    }
    const t0 = this.now();
    let n = 0;
    try {
      while (this.acc >= 1 && (n < MAX_STEPS || this.now() - t0 < STEP_BUDGET_MS)) {
        this.stepLocal(this.acc < 2 || this.acc - 1 <= this.clock.spare());
        this.acc -= 1;
        n++;
      }
    } catch (e) {
      throw e instanceof HostThrow ? e.error : e;
    }
    if (n > MAX_STEPS) this.counters.caughtUp += n - MAX_STEPS;
    if (n > 0) this.sendInputs();
    this.ping(now);
  }

  /** After the inputs, so a Pong's `newest` is that of this call. */
  private ping(now: number) {
    if (now < this.nextPing && this.nextPing - now <= PING_EVERY_MS) return;
    this.nextPing = now + PING_EVERY_MS;
    // Waiting out ticks jumped over, no input goes: the clock (tick + acc) is what a Pong measures, not the last one sent.
    const whole = Math.min(0, Math.floor(this.acc));
    this.pingTop[this.pingId % 64] = this.state !== "playing" ? -1 : whole < 0 ? this.tick - 1 + whole : this.lastTop;
    this.pingPhase[this.pingId % 64] = this.acc - whole;
    this.pingOut[this.pingId % 64] = this.pingId;
    this.send(encodeClient({ kind: "ping", id: this.pingId++, clientTime: now }));
  }

  close(): void {
    this.o.link.close(1000);
  }

  private fail(why: string) {
    if (this.state === "closed") return;
    this.error = why;
    this.state = "closed";
    this.closeCode = CLOSE.BAD_MESSAGE;
    this.o.link.close(CLOSE.BAD_MESSAGE);
  }

  private send(b: Uint8Array) {
    this.o.link.send(b);
  }

  /** Handles one message; returns the host's callback for it, if any, to be called outside the guard. */
  private receive(b: Uint8Array): (() => void) | void {
    this.heardAt = this.now();
    const m = decodeServer(b);
    switch (m.kind) {
      case "welcome":
        this.serverTick = m.tick;
        return this.welcome(m);
      case "pong":
        return this.pong(m);
      case "skipped": {
        // Before the Welcome no tick is ours, so there is nothing a skip could have passed over.
        if (this.state === "hello") return;
        this.counters.skips++;
        // The skipped ticks were never stepped, so no replay crosses them: restart from a block after the skip.
        // Late: a block or match past the skip already holds the server's state, and a block asked for past it comes after
        // this and will.
        if (this.state !== "playing") return;
        const end = m.from + m.count;
        if (this.pending && !this.awaiting && this.pending.tick >= end) this.pending.reason = "skipped";
        else if (this.confirmedTo < end - 1) {
          this.resync("skipped");
          this.awaiting!.base = Math.max(this.awaiting!.base, end);
        } else if (this.awaiting && !RANK[this.awaiting.reason]) this.awaiting.reason = "skipped";
        return;
      }
      case "block":
        this.counters.blocks++;
        return this.block(m);
      case "matchState":
        this.matchState = m;
        this.scoreboard.take(m, String(this.runId));
        return;
      case "shield":
        this.shieldUntil = m.until;
        return;
      case "rescued":
        if (m.seat !== this.seat) {
          this.others.placedAt(m.seat, m.tick);
          return;
        }
        this.rescued(m);
        this.matchEvents.push(m);
        if (this.matchEvents.length > MATCH_EVENTS_KEPT)
          this.matchEvents.splice(0, this.matchEvents.length - MATCH_EVENTS_KEPT);
        return;
      case "hit":
      case "damaged":
      case "kill":
      case "back":
        if (m.kind === "damaged") this.hurt(m);
        if (m.kind === "back") {
          if (m.seat !== this.seat) this.others.placedAt(m.seat, m.tick);
          else {
            this.placedAt = m.tick;
            this.placedYaw = yawOf(m.yaw);
          }
        }
        this.matchEvents.push(
          m.kind === "kill" ? { ...m, by: this.scoreboard.at(m.killer), of: this.scoreboard.at(m.victim) } : m,
        );
        if (this.matchEvents.length > MATCH_EVENTS_KEPT)
          this.matchEvents.splice(0, this.matchEvents.length - MATCH_EVENTS_KEPT);
        return;
      case "snapshot": {
        this.serverTick = Math.max(this.serverTick, m.tick);
        let outcome: Outcome;
        // A host throw while catching up leaves the ticks stepped so far, and this snapshot unchecked; the next checks.
        try {
          outcome = this.snapshot(m);
        } catch (e) {
          if (e instanceof HostThrow) this.counters.outcomes.unchecked++;
          throw e;
        }
        this.counters.outcomes[outcome]++;
        const on = this.o.onSnapshot;
        return on && (() => on(m, outcome));
      }
    }
  }

  private welcome(m: Extract<ServerMsg, { kind: "welcome" }>) {
    if (this.state !== "hello") return;
    this.seat = m.seat;
    this.runId = m.run;
    this.tick = m.tick;
    this.placedAt = m.tick;
    this.placedYaw = null;
    this.shieldUntil = -1;
    this.rescuedAt = [];
    this.hurtAt.clear();
    try {
      this.rules = ownRules(this.o.sim, m.seed);
    } catch (e) {
      // The host's wasm instance is unusable (it already holds players): the host's mistake, closed normally.
      this.error = `the host's wasm instance could not be used: ${e instanceof Error ? e.message : String(e)}`;
      this.state = "closed";
      this.closeCode = 1000;
      this.o.link.close(1000);
      throw new HostThrow(e);
    }
    this.welcomeBlock.set(m.block);
    this.rules.load(m.block);
    this.state = "welcomed";
  }

  private pong(m: Extract<ServerMsg, { kind: "pong" }>) {
    // A Pong counts once, for a Ping still waiting on it: a repeat, or one never asked for, is a round trip nobody
    // measured, and the clock would start play early on it.
    if (this.pingOut[m.id % 64] !== m.id) return;
    this.pingOut[m.id % 64] = -1;
    const now = this.now();
    const top = this.pingTop[m.id % 64];
    const move = this.clock.pong(
      now - m.clientTime,
      m.tick,
      m.newest === null || top < 0 ? null : top,
      m.id < this.resyncPing,
      now,
      m.id,
      this.pingPhase[m.id % 64],
    );
    const c = this.counters;
    c.rttMs = this.clock.rtt;
    c.jitterMs = this.clock.jitter;
    c.margin = this.clock.margin;
    c.target = this.clock.target();
    c.speed = this.clock.speed;
    c.resyncs = this.clock.resyncs;
    if (!move) return;
    if (move.kind === "start") {
      if (this.state !== "welcomed") return;
      this.tick = this.firstTick = this.base = move.tick;
      this.knownTo = this.confirmedTo = move.tick - 1;
      this.state = "playing";
      this.lastAdvance = now;
      this.acc = 0;
    } else if (this.state === "playing") {
      // Forward: the ticks moved over are stepped as owed, on the host's inputs: no block to wait for. Back: restart from
      // the server's block.
      if (move.by > 0) {
        this.acc += move.by;
        this.resyncPing = Infinity;
        this.touch(this.tick - 1 + Math.floor(Math.max(0, this.acc)));
      } else this.resync("resync", this.tick + move.by, false);
    }
  }

  // Ring reads: null when the slot holds another tick.
  private mineAt(t: number) {
    return t >= 0 && this.mineTick[t % HIST] === t ? this.slot(this.mine, t) : null;
  }
  private blockAt(t: number) {
    if (t < 0 || this.blockTick[t % HIST] !== t) return null;
    const a = (t % HIST) * PLAYER_LEN;
    return this.blocks.subarray(a, a + PLAYER_LEN);
  }
  private slot(ring: Uint8Array, t: number) {
    const a = (t % HIST) * INPUT_BYTES;
    return ring.subarray(a, a + INPUT_BYTES);
  }
  private keep(t: number, b: Float64Array, hash: number) {
    const a = (t % HIST) * PLAYER_LEN;
    this.blocks.set(b, a);
    this.blockTick[t % HIST] = t;
    this.hashes[t % HIST] = hash;
  }
  /** The block the player stood at before tick t: the Welcome's before the first tick, else the one kept for t - 1. */
  private before(t: number) {
    return t === this.firstTick && !this.loaded ? this.welcomeBlock : this.blockAt(t - 1);
  }
  /** The oldest tick the rings can still hold. */
  private get oldest() {
    return this.tick - HIST + 1;
  }

  /** Puts in what the server said it changed of its own player before stepping tick `t`: a rescue, then a hit. */
  private putTold(t: number) {
    const r = this.rules!,
      put = this.rescuedAt.find((p) => p.tick === t),
      left = this.hurtAt.get(t);
    if (put) {
      const b = r.block().slice();
      putMove(b, put.mv);
      this.shown(put);
      r.load(b);
    }
    if (left) r.hurt(left);
  }

  private stepKept(t: number, input: Uint8Array) {
    const r = this.rules!;
    this.putTold(t);
    r.step(input);
    const b = r.block();
    this.keep(t, b, hashBlock(b));
  }

  /** `takes` as sample's. */
  private stepLocal(takes: boolean) {
    const t = this.tick;
    // An input once made is never made again: after a clock move back the server may hold it already.
    let mine = this.mineAt(t);
    if (!mine) {
      let ask: Ask;
      let b: Uint8Array;
      // packInput throws on a bad input from the host (a NaN): the host's error, as a throw from sample() is.
      try {
        ask = this.o.sample(t, takes);
        b = packInput({ ...ask, tick: t });
      } catch (e) {
        throw new HostThrow(e);
      }
      this.drawnAt[t % HIST] = ask.seen ? ask.seen.drawn : (this.o.drawn?.() ?? NaN);
      this.slot(this.mine, t).set(b);
      this.mineTick[t % HIST] = t;
      mine = this.slot(this.mine, t);
    }
    this.stepKept(t, mine);
    this.tick++;
    if (t > this.heardTo) {
      this.heardTo = t;
      try {
        this.o.onTick?.(t);
      } catch (e) {
        throw new HostThrow(e);
      }
    }
  }

  private sendInputs() {
    const top = this.tick - 1;
    let from = Math.max(this.acked + 1, this.firstTick, top - RING + 1);
    from = Math.max(Math.min(from, top - MIN_REPEAT + 1), this.firstTick, top - RING + 1);
    const list: Uint8Array[] = [],
      drawn: number[] = [];
    for (let t = from; t <= top; t++) {
      const m = this.mineAt(t);
      if (m) {
        list.push(m);
        drawn.push(this.drawnAt[t % HIST]);
      }
    }
    if (list.length === 0) return;
    if (top > this.sentUpTo) {
      this.counters.inputsSent += top - Math.max(this.sentUpTo, from - 1);
      this.sentUpTo = top;
    }
    this.counters.inputMessages++;
    this.lastTop = top;
    this.send(encodeClient({ kind: "inputs", inputs: list, drawn }));
    if (this.resyncPing === Infinity) this.resyncPing = this.pingId;
  }

  /** Loads the block before `from` and re-steps every input made from it up to tick - 1 (none when `from` is the
   *  tick). False, changing nothing, when the rings do not hold all it needs. */
  private replay(from: number): boolean {
    if (from > this.tick) return true;
    const start = this.before(from);
    if (!start || from < this.oldest) return false;
    for (let t = from; t < this.tick; t++) if (!this.mineAt(t)) return false;
    this.rules!.load(start.slice());
    for (let t = from; t < this.tick; t++) this.stepKept(t, this.mineAt(t)!);
    const n = this.tick - from,
      c = this.counters;
    if (n === 0) return true;
    this.touch(this.tick - 1);
    c.replayedTicks += n;
    c.maxReplay = Math.max(c.maxReplay, n);
    this.cost.replays++;
    return true;
  }

  private position(): [number, number, number] {
    const b = this.rules!.block();
    return [b[0], b[1], b[2]];
  }
  private moved(from: [number, number, number]) {
    const b = this.rules!.block();
    return Math.hypot(b[0] - from[0], b[1] - from[1], b[2] - from[2]);
  }

  /** Counts a correction of `metres`. */
  private corrected(reason: Reason, metres: number) {
    const c = this.counters;
    c.corrections[reason]++;
    c.correctionMetres.total += metres;
    c.correctionMetres.last = metres;
    c.correctionMetres.max = Math.max(c.correctionMetres.max, metres);
    this.pendingCheck = true;
  }

  private refillAsks(now: number) {
    this.asks = Math.min(ASK_BURST, this.asks + ((now - this.askedAt) * ASK_RATE) / 1000);
    this.askedAt = now;
  }

  /** Asks for the block of `tick`, at most once per REASK_MS while one is unanswered and within ASK_BURST and
   *  ASK_RATE on every path; one not sent now is asked for at the next call. */
  private request(tick: number, reason: Reason, complete = true) {
    const now = this.now(),
      p = this.pending;
    if (p) p.complete &&= complete;
    if (p && now - p.at < REASK_MS) return;
    complete &&= p ? p.complete : true;
    this.refillAsks(now);
    this.unsettled = this.unsettled.filter((a) => now - a.at < ASK_LOST_MS);
    if (this.asks - this.unsettled.length < 1) {
      if (!p) this.pending = { tick, reason, at: -Infinity, complete };
      return;
    }
    this.unsettled.push({ tick, at: now });
    // A pending ask keeps a Skipped's label, and an unexplained one stays so: a later change by the match does not explain it.
    this.pending = {
      tick,
      reason: p?.reason === "skipped" || p?.reason === "unexplained" ? p.reason : reason,
      at: now,
      complete,
    };
    this.counters.blockRequests++;
    this.send(encodeClient({ kind: "blockRequest", tick }));
  }

  private snapshot(s: Snapshot): Outcome {
    const c = this.counters,
      T = s.tick;
    c.snapshots++;
    if (this.state === "hello") return "unchecked";
    this.others.apply(T, s.others);
    if (this.firstApplied < 0) this.firstApplied = T;
    if (!this.rules || this.state !== "playing") return "unchecked";
    if (T <= this.lastSnap) return "stale";
    const lost = this.lastSnap >= 0 ? Math.max(0, Math.round((T - this.lastSnap) / SNAPSHOT_EVERY) - 1) : 0;
    c.snapshotsSkipped += lost;
    this.lastSnap = T;
    this.acked = T;

    if (this.awaiting) {
      if (T >= this.awaiting.base) this.request(T, this.awaiting.reason);
      return "unchecked";
    }
    if (T < this.base) return "unchecked";
    if (T < this.oldest) {
      this.resync("resync");
      return "unchecked";
    }
    if (T >= this.tick) {
      // Behind the server (a hitch, a hidden tab): step up to it, or past CATCHUP restart from its block.
      const owed = T + 1 - this.tick;
      if (owed > CATCHUP) {
        this.resync("resync", T + 1);
        return "unchecked";
      }
      for (let i = 0; i < owed; i++) {
        this.stepLocal(false);
        this.acc -= 1;
        c.caughtUp++;
      }
      this.touch(this.tick - 1);
    }

    let complete = this.known(T);
    c.compared++;
    const hash = this.blockTick[T % HIST] === T ? this.hashes[T % HIST] : null;
    if (hash === s.hash) {
      this.joined = true;
      this.confirmedTo = Math.max(this.confirmedTo, T);
      this.knownTo = Math.max(this.knownTo, T);
      // A block asked for (sent, or held by the budget) is no longer needed: the prediction is the server's.
      this.pending = null;
      c.matched++;
      if (this.pendingCheck) {
        c.converged++;
        this.pendingCheck = false;
      }
      return "match";
    }
    if (this.pendingCheck) {
      c.correctedAgain++;
      this.pendingCheck = false;
    }
    // Before the first match a mismatch may be the seat's later first step: the block's search tells.
    complete &&= hash !== null;
    const edited = s.edited > this.confirmedTo && s.edited <= T;
    this.request(T, !this.joined ? "join" : edited ? "match" : complete ? "unexplained" : "history", complete);
    return "mismatch";
  }

  /** Whether every input stepped up to snapshot tick T since the last one known is held. */
  private known(T: number): boolean {
    const start = Math.max(T - 31, this.base, this.oldest),
      joined = start <= Math.max(this.knownTo, this.base - 1) + 1;
    let t = start;
    while (t <= T && this.mineAt(t)) t++;
    if (joined) this.knownTo = Math.max(this.knownTo, t - 1);
    return joined && t > T;
  }

  private block(m: Extract<ServerMsg, { kind: "block" }>) {
    const B = m.tick,
      p = this.pending,
      w = this.awaiting,
      unasked = !(p && p.at > -Infinity);
    // The server takes one for each Block it sends, asked for or not. A Block is never older than the ask it answers, and
    // one answers every ask waiting there; an ask still on its way brings a Block of its own.
    // Never under none, as the server's never is: Blocks a stalled stream held come together, each charged there as it was sent.
    this.refillAsks(this.now());
    this.asks = Math.max(0, this.asks - 1);
    this.unsettled = this.unsettled.filter((a) => a.tick > B);
    if (!this.rules || this.state !== "playing") return;
    // An answer to a request older than what a snapshot has since confirmed: nothing to load, the request stands.
    if (!w && B <= this.confirmedTo) return;
    // Too old to replay from, or from before the resync's base: the request in flight keeps its wait, and the block is
    // asked for again at a snapshot after it.
    if (B < this.oldest || (w && B < w.base - 1)) return;
    // Unasked, it corrects ticks already stepped and never moves the clock: a page behind it asks at its next snapshot.
    if (!w && unasked && B >= this.tick) return;
    this.pending = null;
    this.touch(Math.max(B + 1, this.tick) - 1);
    const shown = this.position(),
      was = hashBlock(this.rules.block());
    // The correction is the block against the prediction of the same tick; with none held (a jump past the ticks
    // stepped), against what was shown.
    const pred = this.blockAt(B),
      want = hashBlock(m.block);
    const same = pred ? hashBlock(pred) === want : false;
    const metres = pred ? Math.hypot(pred[0] - m.block[0], pred[1] - m.block[1], pred[2] - m.block[2]) : -1;
    const reason = w
      ? w.reason
      : !p
        ? "match"
        : p.reason === "join"
          ? this.joinReason(B, m.block, p.complete)
          : p.reason;
    this.keep(B, m.block, hashBlock(m.block));
    for (const r of this.rescuedAt) if (r.tick <= B) this.shown(r);
    this.loaded = true;
    this.confirmedTo = Math.max(this.confirmedTo, B);
    this.base = Math.max(this.base, B + 1);
    if (B >= this.tick) {
      // The clock (tick + acc) stands where it did: after a sleep that stopped the page's own, Pongs alone move it on.
      this.rules.load(m.block);
      this.acc -= B + 1 - this.tick;
      this.tick = B + 1;
    } else if (!this.replay(B + 1)) {
      // An input the replay needs is gone: run on from the block, this tick on.
      this.rules.load(m.block);
      this.base = this.tick;
      for (let t = B + 1; t < this.tick; t++) {
        const u = this.mineAt(t);
        if (u) this.stepKept(t, u);
      }
    }
    this.awaiting = null;
    if (pred ? same : hashBlock(this.rules.block()) === was && !w) return;
    this.corrected(reason, metres >= 0 ? metres : this.moved(shown));
  }

  /** 'join' when the seat's first step, later than the client's first tick and at or before the first snapshot,
   *  reproduces the block; else 'unexplained', or 'history' when an input was missing. A search cut short at JOIN_STEPS is
   *  also 'history': no counter names that, and 'unexplained' would claim it was searched. Newest candidate first: the first
   *  step is almost always the first snapshot's, so a long join delay costs B - hi steps, not one replay per tick. */
  private joinReason(B: number, block: Float64Array, complete: boolean): Reason {
    const want = hashBlock(block),
      r = this.rules!,
      keep = r.save();
    const hi = this.firstApplied >= 0 ? Math.min(B, this.firstApplied) : B,
      lo = Math.max(this.firstTick + 1, this.oldest);
    let found = false,
      steps = 0;
    for (let f = hi; f >= lo && !found; f--) {
      if (steps + B - f + 1 > JOIN_STEPS) {
        r.load(keep);
        return "history";
      }
      r.load(this.welcomeBlock);
      let ok = true;
      // A seat not stepped yet can be hit.
      for (let t = this.firstTick; t < f; t++) this.putTold(t);
      for (let t = f; t <= B && ok; t++) {
        const u = this.mineAt(t);
        if (u) {
          this.putTold(t);
          r.step(u);
          steps++;
        } else ok = false;
      }
      found = ok && hashBlock(r.block()) === want;
    }
    r.load(keep);
    return found ? "join" : complete ? "unexplained" : "history";
  }

  /** The server moved its own player from inside a solid, from tick `tick` on: the change is made again on the prediction
   *  from there. When the inputs since are gone, the snapshot's `edited` brings it by a block, as any change the match makes. */
  private rescued(m: Extract<ServerMsg, { kind: "rescued" }>) {
    if (!this.rules || this.state !== "playing") return;
    const r = { tick: m.tick, mv: m.mv, shown: false };
    this.rescuedAt.push(r);
    if (this.rescuedAt.length > RESCUES_KEPT) this.rescuedAt.shift();
    // A block loaded from its tick on holds it already; one awaited brings it, and is when it is shown. A tick not yet
    // stepped takes it when stepped.
    if (m.tick < this.base) {
      if (!this.awaiting) this.shown(r);
      return;
    }
    if (m.tick >= this.tick || !this.replay(m.tick)) return;
    this.touch(this.tick - 1);
  }
  /** What a hit left (health, armour, vest and state), made on the prediction from its tick on, as a rescue is: a change of a later
   *  tick is stepped over it, so an older one said late never stands over a newer. */
  private hurt(m: Extract<ServerMsg, { kind: "damaged" }>) {
    if (!this.rules || this.state !== "playing" || m.tick < this.base) return;
    const was = this.hurtAt.get(m.tick);
    for (const t of this.hurtAt.keys()) if (t < this.oldest) this.hurtAt.delete(t);
    this.hurtAt.set(m.tick, m);
    if (was && was.health === m.health && was.armor === m.armor && was.carrier === m.carrier && was.state === m.state)
      return;
    if (m.tick < this.tick && this.replay(m.tick)) this.touch(this.tick - 1);
  }
  /** Whether its own player was put somewhere by a rescue stepped from tick `t`: the moment before is another place's. */
  wasRescued(t: number): boolean {
    return this.rescuedAt.some((r) => r.tick === t);
  }
  private shown(r: { shown: boolean }) {
    if (!r.shown) {
      r.shown = true;
      this.rescues++;
    }
  }

  /** A change to the prediction other than stepping, reaching tick `to`. */
  private touch(to: number) {
    this.jumps++;
    this.touchedTo = Math.max(this.touchedTo, to);
  }

  /** Restarts from the server's block: from here on nothing before `to` (or the current tick) is reconciled; the
   *  block of the first snapshot at or after it is asked for and loaded, and counted then as one correction. `owed`:
   *  the jump spends ticks the host's time owed (a hitch, a server ahead), not a clock move. */
  private resync(reason: Reason, to = this.tick, owed = true) {
    if (to !== this.tick) {
      this.touch(Math.max(to, this.tick) - 1);
      // A clock move: Pongs measure the newest input heard, so none counts until one follows the first Inputs sent from
      // here. A jump by time owed leaves the clock (tick + acc) where it was, and Pongs still measure it.
      if (!owed) this.resyncPing = Infinity;
      this.acc = owed ? this.acc - (to - this.tick) : 0;
      // Back over ticks still held: run on from the prediction before `to`, not from the tick left. Back before the
      // first tick with no block loaded: the seat stood at the Welcome block then, so play starts again at `to` from it.
      if (to < this.firstTick && !this.loaded) this.firstTick = to;
      const held = to < this.tick && this.rules ? this.before(to) : null;
      if (held) this.rules!.load(held.slice());
      this.tick = to;
    }
    this.base = this.tick;
    // After a move back, the ticks from here are stepped again.
    this.knownTo = Math.min(this.knownTo, this.tick - 1);
    this.confirmedTo = this.tick - 1;
    const p = this.pending,
      a = this.awaiting;
    this.pending = null;
    // A resync under way is counted once, when its block comes. A mismatch asked about before it keeps its reason: the
    // restart does not explain it. Else a skip outranks the reason under way: its ticks were never stepped.
    const kept = [p?.reason, a?.reason]
      .filter((r): r is Reason => !!r && !!RANK[r])
      .sort((x, y) => RANK[y]! - RANK[x]!)[0];
    this.awaiting = { reason: kept ?? (reason === "skipped" ? reason : (a?.reason ?? reason)), base: this.tick };
  }
}

/** A throw from a host callback, carried through the receive guard to be rethrown as the host's own. */
class HostThrow {
  constructor(readonly error: unknown) {}
}
