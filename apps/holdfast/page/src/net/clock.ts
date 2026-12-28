// The client's tick clock against the server's: it runs ahead so each input arrives a few ticks before the server steps
// it. Each host call adds the real time since the last and a steering term bounded in ticks per call (client.ts); nothing
// is decided from a frame's length. A Pong is weighed by its own round trip against the recent minimum. The lead is moved
// at once, never slewed for seconds, only when it is far off or past WINDOW.
import { TICK_RATE, WINDOW } from "./protocol.ts";

export const PING_EVERY_MS = 100;
/** Pongs before the clock starts. */
const SYNC_SAMPLES = 3;
/** Ticks of margin over 4 jitters. */
export const LEAD_TICKS = 3;
export const MIN_SPEED = 0.91,
  MAX_SPEED = 1.1;
/** Same-signed errors of a tick or more in a row before the speed changes, or the clock moves. */
const STREAK = 3;
/** Speed change per tick of error. */
const GAIN = 0.03;
/** A round trip more than twice the recent minimum and this is slow: a Ping held in a stall or behind a blocked page. */
const LATE_MS = 50;
/** Slow Pongs that keep coming this long (none apart by more than LATE_GAP_MS) are the link itself: taken. */
const LATE_FOR_MS = 2000;
const LATE_GAP_MS = 1000;
/** Pongs whose round trips give the recent minimum: 3 s. */
const RECENT = 30;
/** Pongs whose floors under the lead are kept: 0.8 s. */
const LEADS = 8;
/** Ticks a speed set by a Pong lasts unless a Pong renews or ends it: two Pongs' worth, so steering runs on through a
 *  Pong lost or not taken, and a speed from before a gap moves the clock at most 13 * 0.1 ticks after it. */
const STEER_SPAN = Math.ceil((2 * PING_EVERY_MS * TICK_RATE) / 1000);
/** Measured margins past WINDOW in a row before the clock jumps. */
const OUTSIDE = 2;
/** The lead's cap, half of WINDOW less 4: every input goes in every message until acknowledged, so it misses its step
 *  only when every message carrying it is late, and 30 ticks of lead on a link spreading over a second already sends
 *  it in some 30 messages. More only adds latency and brings the quick Pongs' margins, which spread with the link,
 *  near WINDOW, past which the server drops a message and the clock moves. */
export const LEAD_CAP = (WINDOW - 4) / 2;
/** An error past this many ticks (and 2 jitters) on STREAK Pongs moves the clock at once: slewing at the bounded
 *  speed would take 1.4 s or more, longer than a single move's one correction is worth. */
export const MOVE_TICKS = 8;
/** Moves at least this far apart, so a move can never repeat on the Pongs of its own settling. */
const MOVE_GAP_MS = 2000;
/** The frame term counts a host call of at most a 10 fps frame: a slower host (a hidden tab on a 1 Hz timer) is not
 *  trying to be on time, and counting its whole call would add up to a second to everyone's view of it. So inputs are
 *  ahead at 10 fps and above; below that, the oldest inputs of each call are late by the excess. */
export const FRAME_CAP = TICK_RATE / 10;
/** The frame term is the second longest call of the last 4 s (in eight half-second buckets): a call that long is
 *  coming again (a frame dropped every 30 at 14 fps recurs within 2.2 s), while one hitch alone raises no lead. */
const FRAME_BUCKET = TICK_RATE / 2,
  FRAME_BUCKETS = 8;
/** Ticks a second the frame term falls by at most: after a 1 Hz timer its 5.4 ticks go in 5.4 s, slowly enough that
 *  the steering follows within a tick or two, so the lead is never left far over its target. */
const FRAME_DECAY = 1;

/** A start names the tick to be on; a resync the ticks to move by. */
type ClockMove = { kind: "start"; tick: number } | { kind: "resync"; by: number } | null;

export class Clock {
  /** Round trip in ms of the Pongs taken, smoothed by 1/12; its spread, the change from one taken to the next
   *  (RFC 3550's jitter), by 1/16: a step in the delay is one change, not seconds of spread, and one late Pong after a
   *  hitch moves it little. */
  rtt = 0;
  spread = 0;
  samples = 0;
  speed = 1;
  /** The last measured lead: ticks between an input's arrival and the server stepping it (newest + 1 - tick). */
  margin = NaN;
  /** Per recent Pong, the least time (ticks) the client was then ahead of when its newest input was due (`spare`). */
  private leads: number[] = [];
  resyncs = 0;
  /** Ticks of a recurring long host call (at most FRAME_CAP), falling by FRAME_DECAY a second: inputs go out once a
   *  call, so the oldest of a message is this many ticks under its newest, the tick a Pong measures. */
  frame = 0;
  /** Ticks the speed still applies for: STEER_SPAN from the Pong that set it. */
  steerLeft = 0;
  private recent: number[] = [];
  /** Ticks of host calls run, and per half-second bucket of them the two longest calls. */
  private ran = 0;
  private readonly calls = Array.from({ length: FRAME_BUCKETS }, () => ({ id: -1, a: 0, b: 0 }));
  private last = 0;
  private streak = 0;
  private far = 0;
  private outside = 0;
  private slowSince = -1;
  private slowAt = -Infinity;
  private fastAt = -Infinity;
  private movedAt = -Infinity;
  private sign = 0;
  private started = false;
  private topId = -1;
  /** When the last Pong in order came. */
  private prevAt: number | null = null;
  /** The smallest error of the far streak: what a move takes. */
  private farErr = Infinity;

  get jitter() {
    return this.spread / 2;
  }
  /** The lowest round trip of the last RECENT Pongs. */
  get rttMin() {
    return this.recent.length ? Math.min(...this.recent) : 0;
  }
  /** The lead aimed at, in ticks: LEAD_TICKS, the ticks of a call past the first and 4 jitters, at most LEAD_CAP. */
  target() {
    const j = (this.jitter * TICK_RATE) / 1000;
    return Math.min(LEAD_TICKS + Math.max(0, this.frame - 1) + 4 * j, LEAD_CAP);
  }
  get synced() {
    return this.started;
  }
  /** How far past its tick (ticks) an input can be made and still reach the server in time, 4 jitters late. */
  spare() {
    return Math.max(0, ...this.leads) - (4 * this.jitter * TICK_RATE) / 1000;
  }
  /** A Pong puts the server anywhere in its tick, so each gives a floor under the lead, and the highest is the nearest. */
  private lead(margin: number, phase: number) {
    this.margin = margin;
    this.leads.push(margin - 2 + phase);
    if (this.leads.length > LEADS) this.leads.shift();
  }

  /** A host call that ran `ticks` of real time: returns the ticks the clock adds or takes over them, at most `most`
   *  either way. */
  called(ticks: number, most: number): number {
    const by = this.steered(ticks, most);
    this.leads = this.leads.map((l) => l + by);
    return by;
  }
  private steered(ticks: number, most: number): number {
    ticks = Math.max(0, ticks);
    this.ran += ticks;
    const id = Math.floor(this.ran / FRAME_BUCKET),
      c = this.calls[id % FRAME_BUCKETS],
      t = Math.min(ticks, FRAME_CAP);
    if (c.id !== id) {
      c.id = id;
      c.a = c.b = 0;
    }
    if (t > c.a) {
      c.b = c.a;
      c.a = t;
    } else if (t > c.b) c.b = t;
    let a = 0,
      b = 0;
    for (const k of this.calls)
      if (k.id > id - FRAME_BUCKETS)
        for (const v of [k.a, k.b]) {
          if (v > a) {
            b = a;
            a = v;
          } else if (v > b) b = v;
        }
    // A gap decays it no more than a capped call: the host is not running faster for having stopped.
    this.frame = Math.max(b, this.frame - (FRAME_DECAY * t) / TICK_RATE);
    const n = Math.min(ticks, this.steerLeft);
    this.steerLeft -= n;
    const steer = Math.max(-most, Math.min(most, (this.speed - 1) * n));
    if (this.steerLeft <= 0) this.speed = 1;
    return steer;
  }

  /** A Pong: `rttMs` its round trip, `tick` the server's tick when it answered, `newest` the newest input tick the
   *  client had sent with its Ping (the Ping travels the same way as the inputs, so its own delay is a sample of
   *  theirs; the server's last heard input can be a slow message's, older than the Ping). A start or resync names the
   *  tick the client should be on now. `stale` marks a Pong whose Ping went before the last clock move or block jump:
   *  it feeds the delay only. `phase`: how far into its next tick the client was as it sent the Ping, 0 to 1. */
  pong(
    rttMs: number,
    tick: number,
    newest: number | null,
    stale = false,
    now = 0,
    id = Infinity,
    phase = 0,
  ): ClockMove {
    if (!Number.isFinite(rttMs)) return null;
    rttMs = Math.max(0, rttMs);
    const inOrder = id > this.topId;
    if (Number.isFinite(id)) this.topId = Math.max(this.topId, id);
    const held =
      inOrder &&
      this.prevAt !== null &&
      now - this.prevAt < PING_EVERY_MS / 10 &&
      this.samples >= SYNC_SAMPLES &&
      rttMs > 2 * this.rttMin + LATE_MS;
    if (!held) {
      this.recent.push(rttMs);
      if (this.recent.length > RECENT) this.recent.shift();
    }
    const min = this.rttMin;
    // A slow Pong answers a Ping held somewhere (a stall, a blocked page, a slow message): its margin is short by the
    // hold, and its delay is not the link's. Slow ones that keep coming for LATE_FOR_MS, fast ones between them or not,
    // are the link's spread: their delay is taken. Their margin is taken only once no quick Pong has come for as long:
    // the link itself slowed. While quick ones come, they measure the lead and the spread covers the slow.
    const slow = this.samples >= SYNC_SAMPLES && rttMs > 2 * min + LATE_MS;
    if (inOrder) this.prevAt = now;
    if (slow) {
      if (now - this.slowAt > LATE_GAP_MS) this.slowSince = now;
      this.slowAt = now;
      if (now - this.slowSince < LATE_FOR_MS) return null;
    } else this.fastAt = now;
    let s = rttMs;
    if (this.samples > 0) s = Math.min(s, this.rtt + 500);
    if (this.samples === 0) this.rtt = s;
    else {
      this.rtt += (s - this.rtt) / 12;
      this.spread += (Math.abs(s - this.last) - this.spread) / 16;
    }
    this.last = s;
    this.samples++;
    if (this.samples < SYNC_SAMPLES) return null;
    const lead = () => Math.ceil(tick + (this.rtt * TICK_RATE) / 1000 + this.target());
    if (!this.started) {
      this.started = true;
      return { kind: "start", tick: lead() };
    }
    if (stale || newest === null || (slow && now - this.fastAt < LATE_FOR_MS)) return null;
    this.lead(newest + 1 - tick, phase);
    if (Math.abs(this.margin) > WINDOW) {
      if (++this.outside < OUTSIDE) return null;
      return this.move(Math.round(this.target() - this.margin), now);
    }
    this.outside = 0;
    const err = this.margin - this.target();
    if (Math.abs(err) < 1) {
      this.streak = 0;
      this.far = 0;
      this.sign = 0;
      this.speed = 1;
      return null;
    }
    const sign = Math.sign(err);
    // An error the other way ends the steering under way: a speed from before a gap runs on only until a Pong after.
    if ((1 - this.speed) * sign < 0) {
      this.speed = 1;
      this.steerLeft = 0;
    }
    this.streak = sign === this.sign ? this.streak + 1 : 1;
    this.sign = sign;
    const far = Math.abs(err) > MOVE_TICKS + (2 * this.jitter * TICK_RATE) / 1000;
    this.far = far ? (this.streak === 1 ? 1 : this.far + 1) : 0;
    this.farErr = this.far === 1 ? err : this.far > 1 && Math.abs(err) < Math.abs(this.farErr) ? err : this.farErr;
    if (this.far >= STREAK && now - this.movedAt >= MOVE_GAP_MS) return this.move(Math.round(-this.farErr), now);
    if (this.streak >= STREAK) {
      this.speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, 1 - err * GAIN));
      this.steerLeft = STEER_SPAN;
    }
    return null;
  }

  private move(by: number, now: number): ClockMove {
    this.outside = 0;
    this.streak = 0;
    this.far = 0;
    this.sign = 0;
    this.speed = 1;
    this.steerLeft = 0;
    this.leads = this.leads.map((l) => l + by);
    this.resyncs++;
    this.movedAt = now;
    return { kind: "resync", by };
  }
}
