import { describe, expect, it } from "vitest";
import type { OtherRecord } from "./others.ts";
import { HISTORY, KEPT, Others, recordOf } from "./others.ts";
import { FLAGS, hipsU16, SNAPSHOT_EVERY, TICK_RATE } from "./protocol.ts";
import { ownerClimb } from "./testrig.ts";
import { TRAVERSAL_CLIPS } from "../sim/numbers.ts";
import {
  CORRECTION_SNAP,
  DELAY_TICKS,
  JUMP_BEHIND,
  MAX_RATE,
  STOP_TICKS,
  Playout,
  poseAt,
  reloadThen,
  Smoother,
  wrapAngle,
} from "./view.ts";
/** After any stall or hitch up to GAP_TICKS the clock is within a tick of its target within this long, s. */
const RECOVER_S = 1.5;
const rec = (tick: number, x: number, yaw = 0, stance = 0): OtherRecord => ({
  tick,
  pos: [x, 1, 0],
  yaw,
  pitch: 0,
  stance,
  flags: 0,
  weapon: 2,
  health: 100,
  shots: 0,
  climb: null,
  lean: 0,
  eye: 1.62,
  swim: 0,
  swimPitch: 0,
  carrier: 3,
  armor: 0,
  insert: 0,
  using: 0,
  plate: 0,
});

describe("the reload another player is drawn in", () => {
  const seen = (from: number, to: number, on: (t: number) => boolean, all = new Others()) => {
    for (let t = from; t <= to; t += SNAPSHOT_EVERY)
      all.apply(t, [
        {
          seat: 1,
          pos: [0, 0, 0],
          yaw: 0,
          pitch: 32768,
          stance: 0,
          flags: FLAGS.grounded | (on(t) ? FLAGS.reloading : 0),
          weapon: 0,
          health: 100,
          shots: 0,
          generation: 1,
          eye: 205,
        },
      ]);
    return all.seats.get(1)!.history;
  };
  const at = (records: OtherRecord[], t: number) => {
    const p = poseAt(records, t)!;
    reloadThen(p, records, t);
    return [p.reloadSince, p.reloadLate, p.reloadFor];
  };
  it("is known by the tick before it and how far on it is, its first records gone too", () => {
    const h = seen(100, 700, (t) => (t >= 150 && t < 200) || t >= 300);
    expect(h).toHaveLength(HISTORY);
    expect(h[0].tick).toBeGreaterThan(300);
    expect(at(h, 600.5)).toEqual([298, false, 301.5 / TICK_RATE]);
  });
  it("is told as heard of late where it was under way in the first record, another begun since is not", () => {
    const h = seen(100, 300, (t) => t < 150 || t >= 200);
    expect(at(h, 120)).toEqual([99, true, 20 / TICK_RATE]);
    expect(at(h, 160)).toEqual([undefined, undefined, undefined]);
    expect(at(h, 210)).toEqual([198, false, 11 / TICK_RATE]);
  });
});

// Only the player's own records, one a tick, hold a climb: the death cam draws the body from them.
describe("a body climbing", () => {
  const records = (o: ReturnType<typeof ownerClimb>, from = 90) => {
    const out: OtherRecord[] = [];
    for (let k = from; k <= o.end + 20; k++) out.push(o.record(k));
    return out;
  };

  it.each([
    ["from the ground", 0, true],
    ["caught from the air at 0.2 s", 0.2, false],
  ])("%s: at every moment drawn its climb and grounded are the body's own", (_, t0, fromGround) => {
    const begin = 101,
      o = ownerClimb(begin, t0, 1.67, fromGround),
      all = records(o);
    for (let k = begin - 4; k <= o.end + 10; k++)
      for (const f of [0, 0.5, 0.99]) {
        const t = k - 1 + f,
          p = poseAt(all, t)!,
          own = o.at(k);
        expect(p.climb === null, `tick ${k} at ${t}`).toBe(own.climb === null);
        expect(!!(p.flags & FLAGS.grounded), `grounded, tick ${k} at ${t}`).toBe(own.grounded);
        // The climb's time is the moment drawn's, never before it began: a catch is not drawn early.
        if (p.climb)
          expect(p.climb.t, `time, tick ${k} at ${t}`).toBeCloseTo(Math.max(t0, t0 + (t - begin) / TICK_RATE), 2);
      }
  });

  it.each(TRAVERSAL_CLIPS.map((clip, kind) => [clip, kind]))(
    "%s: from two ticks before its end to two after, the speed drawn is the body's own",
    (_, kind) => {
      const o = ownerClimb(100, 0, 0.67, true, kind as number),
        all = records(o);
      for (let k = o.end - 2; k <= o.end + 2; k++)
        for (const f of [0, 0.5, 0.99]) {
          const t = k - 1 + f,
            p = poseAt(all, t)!,
            own = o.at(k).vel;
          for (let i = 0; i < 3; i++) expect(p.vel[i], `velocity ${i}, tick ${k} at ${t}`).toBeCloseTo(own[i], 6);
        }
    },
  );

  it("first held mid-climb, before its first record it is drawn at that moment's time", () => {
    const all = records(ownerClimb(100, 0, 1.67, true), 140);
    expect(poseAt(all, 130.5)!.climb!.t).toBeCloseTo(30.5 / TICK_RATE, 2);
    expect(poseAt(all, 98.5)!.climb).toBeNull();
  });

  it("with its last climbing record the newest, it is held there and never drawn landed", () => {
    const o = ownerClimb(100, 0, 0.67, true, 4),
      all = [o.record(118), o.record(119), o.record(120)];
    for (const t of [120, 121.5, 130, o.end + 5]) {
      const p = poseAt(all, t)!;
      expect(p.pos, `held at ${t}`).toEqual(all[2].pos);
      expect(p.flags & FLAGS.grounded, `not landed at ${t}`).toBe(0);
    }
  });
});

describe("poseAt", () => {
  it("interpolates between the two records around the tick, in any order", () => {
    const recs = [rec(10, 0), rec(12, 2), rec(14, 4)];
    expect(poseAt(recs, 11)!.pos[0]).toBeCloseTo(1, 9);
    expect(poseAt([...recs].reverse(), 13.5)!.pos[0]).toBeCloseTo(3.5, 9);
    expect(poseAt([recs[2], recs[0], recs[1]], 12)!.pos[0]).toBeCloseTo(2, 9);
    expect(poseAt(recs, 11)!.vel[0]).toBeCloseTo(64, 6);
  });

  it("bridges a missing record across the wider gap", () => {
    expect(poseAt([rec(10, 0), rec(14, 4)], 13)!.pos[0]).toBeCloseTo(3, 9);
  });

  it("holds a late player at its newest record, never carried on: late records cannot pull it back", () => {
    const recs = [rec(10, 0), rec(12, 2)];
    for (const t of [12, 13, 16, 60]) expect(poseAt(recs, t)!.pos[0]).toBe(2);
    // Records at 0, 2 and 4 moving +0.1 m a tick, then stopped at 0.4 m: drawn at 7 before the rest came, then after.
    const moving = [0, 2, 4].map((t) => rec(t, 0.1 * t));
    expect(poseAt(moving, 7)!.pos[0]).toBeCloseTo(0.4, 12);
    expect(poseAt([...moving, rec(6, 0.4), rec(8, 0.4)], 7)!.pos[0]).toBeCloseTo(0.4, 12);
  });

  it("held, its velocity (its legs) eases to zero over STOP_TICKS: no running on the spot", () => {
    const recs = [rec(10, 0), rec(12, 2)],
      speed = TICK_RATE;
    expect(poseAt(recs, 12)!.vel[0]).toBeCloseTo(speed, 9);
    expect(poseAt(recs, 12 + STOP_TICKS / 2)!.vel[0]).toBeCloseTo(speed / 2, 9);
    expect(poseAt(recs, 12 + STOP_TICKS)!.vel[0]).toBeCloseTo(0, 9);
    expect(poseAt(recs, 60)!.vel[0]).toBe(0);
    for (let t = 12; t < 12 + STOP_TICKS; t += 0.5)
      expect(poseAt(recs, t + 0.5)!.vel[0]).toBeLessThanOrEqual(poseAt(recs, t)!.vel[0]);
  });

  for (const gap of [100, 150, 250])
    for (const runner of ["stops", "turns", "keeps going"] as const) {
      it(`a runner who ${runner} across a ${gap} ms gap in arrivals: never drawn against its travel, no frame over 1.5x a normal one`, () => {
        const SPEED = 6,
          per = SPEED / TICK_RATE,
          TURN = 200,
          LAT = 30,
          GAP_AT = 3000;
        const at = (t: number): [number, number] =>
          runner === "keeps going" || t <= TURN
            ? [per * t, 0]
            : runner === "stops"
              ? [per * TURN, 0]
              : [per * TURN, per * (t - TURN)];
        const all: OtherRecord[] = [];
        for (let t = 0; t <= 400; t += SNAPSHOT_EVERY) {
          const [x, z] = at(t);
          all.push({ ...rec(t, x), pos: [x, 1, z] });
        }
        // Sent at its tick's time, heard LAT ms later; in the gap none are heard, then all held back at once.
        const heardAt = (r: OtherRecord) => {
          const sent = (r.tick * 1000) / TICK_RATE + LAT;
          return sent >= GAP_AT && sent < GAP_AT + gap ? GAP_AT + gap : sent;
        };
        const p = new Playout(),
          seen: OtherRecord[] = [];
        let last: [number, number, number] | null = null,
          worst = 0,
          back = 0;
        // The gap falls at tick 192 (3 s), just before the turn or stop at tick 200.
        for (let now = 0; now < 6000; now += 1000 / 60) {
          for (const r of all)
            if (!seen.includes(r) && heardAt(r) <= now) {
              seen.push(r);
              p.heard(r.tick, now);
            }
          const t = p.advance(now),
            pose = Number.isNaN(t) ? null : poseAt(seen, t);
          if (!pose) continue;
          if (last && now > 1000) {
            const d = [0, 1, 2].map((i) => pose.pos[i] - last![i]),
              [x0, z0] = at(t - 0.5),
              [x1, z1] = at(t + 0.5),
              dir = [x1 - x0, 0, z1 - z0],
              n = Math.hypot(...dir);
            if (n > 0) back = Math.min(back, (d[0] * dir[0] + d[2] * dir[2]) / n);
            if (now > GAP_AT + gap) worst = Math.max(worst, Math.hypot(...d) / (SPEED / 60));
          }
          last = [...pose.pos];
        }
        expect(back, "moved against its travel").toBeGreaterThanOrEqual(-1e-9);
        expect(worst, "a frame over a normal one").toBeLessThanOrEqual(Math.max(1.5, MAX_RATE + 1e-9));
      });
    }

  it("shows the oldest before it, a lone record as it is, nothing with none", () => {
    expect(poseAt([rec(10, 5), rec(12, 7)], 3)!.pos[0]).toBe(5);
    expect(poseAt([rec(10, 5)], 30)!.pos[0]).toBe(5);
    expect(poseAt([], 30)).toBeNull();
  });

  it("turns yaw the short way across ±π and keeps it in [-π, π)", () => {
    const a = Math.PI - 0.1,
      b = -Math.PI + 0.1;
    const mid = poseAt([rec(10, 0, a), rec(12, 0, b)], 11)!.yaw;
    expect(Math.abs(wrapAngle(mid - Math.PI))).toBeLessThan(1e-9);
    expect(mid).toBeGreaterThanOrEqual(-Math.PI);
    expect(mid).toBeLessThan(Math.PI);
    const quarter = poseAt([rec(10, 0, a), rec(12, 0, b)], 10.5)!.yaw;
    expect(quarter).toBeCloseTo(Math.PI - 0.05, 9);
    expect(poseAt([rec(10, 0, b), rec(12, 0, a)], 10.5)!.yaw).toBeCloseTo(-Math.PI + 0.05, 9);
  });

  it("takes stance from the record at or before the tick", () => {
    expect(poseAt([rec(10, 0, 0, 0), rec(12, 0, 0, 1)], 11.9)!.stance).toBe(0);
    expect(poseAt([rec(10, 0, 0, 0), rec(12, 0, 0, 1)], 12)!.stance).toBe(1);
  });
});

describe("Playout", () => {
  it("starts DELAY_TICKS behind the newest snapshot heard and runs at real time on a steady link, ignoring late and repeated ones", () => {
    const p = new Playout();
    p.heard(100, 0);
    expect(p.advance(0)).toBe(100 - DELAY_TICKS);
    p.heard(99, 1);
    p.heard(100, 1);
    for (let f = 1; f <= 120; f++) {
      const now = (f * 1000) / 60;
      while (100 + 2 * snaps(now) > p["heardTick"]) p.heard(p["heardTick"] + 2, now);
      p.advance(now);
    }
    expect(Math.abs(p.tick - p.target(2000))).toBeLessThan(1.01);
    function snaps(now: number) {
      return Math.floor(now / (2000 / 64));
    }
  });

  it("a runner in every snapshot through a 250 ms stall: its legs stop within STOP_TICKS of the clock reaching its cap, it holds, then runs on, never back", () => {
    // 0.1 m a tick (6.4 m/s); a snapshot every SNAPSHOT_EVERY ticks, each with its record, none from 1 s to 1.25 s.
    const p = new Playout(),
      recs: OtherRecord[] = [],
      ms = 1000 / TICK_RATE;
    let sent = 0;
    const frames: { now: number; capped: boolean; x: number; v: number }[] = [];
    for (let f = 0; f <= 150; f++) {
      const now = (f * 1000) / 60;
      for (; sent * SNAPSHOT_EVERY * ms <= now; sent++) {
        const at = sent * SNAPSHOT_EVERY * ms;
        if (at >= 1000 && at < 1250 && now < 1250) break;
        recs.push(rec(sent * SNAPSHOT_EVERY, 0.1 * sent * SNAPSHOT_EVERY));
        p.heard(sent * SNAPSHOT_EVERY, now);
      }
      const t = p.advance(now),
        pose = poseAt(recs, t, p.motion)!;
      frames.push({ now, capped: t === p["heardTick"], x: pose.pos[0], v: pose.vel[0] });
    }
    const cap = frames.findIndex((f) => f.capped);
    expect(cap, "the clock reaches its cap in the stall").toBeGreaterThan(0);
    expect(frames[cap - 1].v).toBeCloseTo(6.4, 6);
    const still = frames.findIndex((f, i) => i >= cap && f.v === 0);
    expect(still, "the legs stop").toBeGreaterThan(cap);
    expect(frames[still].now - frames[cap - 1].now, "within STOP_TICKS of the cap").toBeLessThanOrEqual(
      (STOP_TICKS * 1000) / TICK_RATE + 1000 / 60 + 1e-6,
    );
    for (let i = cap; i < frames.length && frames[i].capped; i++) {
      expect(frames[i].x, "holds").toBe(frames[cap].x);
      if (i > cap) expect(frames[i].v, "eases, never back up while held").toBeLessThanOrEqual(frames[i - 1].v);
    }
    const resumed = frames.findIndex((f, i) => i > still && !f.capped);
    expect(resumed, "runs on").toBeGreaterThan(still);
    // From before the stall: the very first frames have one record and no velocity.
    for (let i = cap - 10; i < frames.length; i++) {
      expect(frames[i].x, `frame ${i} never back`).toBeGreaterThanOrEqual(frames[i - 1].x);
      // Restored over STOP_TICKS, not at once: no frame's leg speed changes by more than a frame's share of it.
      expect(Math.abs(frames[i].v - frames[i - 1].v), `frame ${i} smooth`).toBeLessThanOrEqual(
        ((6.4 * (1000 / 60) * TICK_RATE) / 1000 / STOP_TICKS) * 2 + 1e-9,
      );
    }
    expect(frames[frames.length - 1].v).toBeCloseTo(6.4, 6);
  });

  // The tick drawn as a record comes is DELAY_TICKS before it, whoever was left out.
  it.each([1, 2, 3, 5, 10, 16])(
    "a runner left out of %i snapshots in a row: its legs wind down past its last record until DELAY_TICKS before the next, then run at full speed",
    (missed) => {
      const p = new Playout(),
        recs: OtherRecord[] = [],
        ms = 1000 / TICK_RATE,
        a = 100,
        b = a + (missed + 1) * SNAPSHOT_EVERY;
      let slowest = Infinity,
        wrong = 0;
      for (let now = 0, sent = 0; p.tick < b + 8 || now < 1000; now += 1000 / 144) {
        for (; sent * ms <= now; sent += SNAPSHOT_EVERY) {
          p.heard(sent, now);
          if (sent <= a || sent >= b) recs.push(rec(sent, 0.1 * sent));
        }
        const t = p.advance(now),
          v = poseAt(recs, t, p.motion)!.vel[0];
        // A frame either side of the record's coming: heard on the first frame after it.
        if (t < 20 || Math.abs(t - (b - DELAY_TICKS)) < 1) continue;
        const share = t >= a && t < b - DELAY_TICKS ? Math.max(0, 1 - (t - a) / STOP_TICKS) : 1;
        slowest = Math.min(slowest, v);
        wrong = Math.max(wrong, Math.abs(v - 6.4 * share));
      }
      expect(wrong).toBeLessThan(1e-6);
      if (missed > 5) expect(slowest).toBe(0);
    },
  );

  it("a sprinter across a skip of the server: its legs have stopped before the next record comes, and between the records on its sides it goes slower than a walk begins", () => {
    const p = new Playout(),
      recs: OtherRecord[] = [],
      ms = 1000 / TICK_RATE,
      a = 100,
      b = a + 52;
    for (let t = 0; t <= a; t += SNAPSHOT_EVERY) {
      recs.push(rec(t, 0.1 * t));
      p.heard(t, t * ms);
      p.advance(t * ms);
    }
    let v = NaN;
    for (let now = a * ms; now < a * ms + 1300; now += 1000 / 60) v = poseAt(recs, p.advance(now), p.motion)!.vel[0];
    expect(v).toBe(0);
    // The two ticks stepped after the skip carried it 0.2 m.
    recs.push(rec(b, 0.1 * a + 0.2));
    for (let t = a + 1; t < b; t++) expect(Math.abs(poseAt(recs, t)!.vel[0])).toBeLessThan(0.3);
  });

  // A runner moving 0.1 m a tick; the server steps at 64 Hz and sends a snapshot every SNAPSHOT_EVERY ticks, 10 ms on the
  // way. `stall` ms of snapshots held from 1 s and let through at once; or one frame of `hitch` ms at 1 s. Frames at 60 Hz.
  function run(stall: number, hitch: number, end = 4000) {
    const p = new Playout(),
      records: OtherRecord[] = [],
      faults: string[] = [];
    let t0 = -Infinity,
      x0 = -Infinity,
      now = 0,
      sent = 0,
      settled = NaN;
    const queue: { tick: number; at: number }[] = [];
    while (now < end) {
      now += hitch && now >= 1000 && now < 1000 + 1000 / 60 ? hitch : 1000 / 60;
      for (; (sent * 1000) / TICK_RATE <= now; sent += SNAPSHOT_EVERY) {
        const at = (sent * 1000) / TICK_RATE + 10;
        queue.push({ tick: sent, at: stall && at >= 1000 && at < 1000 + stall ? 1000 + stall : at });
      }
      for (let i = 0; i < queue.length;) {
        if (queue[i].at > now) {
          i++;
          continue;
        }
        const q = queue.splice(i, 1)[0];
        p.heard(q.tick, now);
        records.push(rec(q.tick, q.tick * 0.1));
        if (records.length > KEPT) records.shift();
      }
      const t = p.advance(now);
      if (Number.isNaN(t)) continue;
      if (t < t0) faults.push(`clock back ${t0} to ${t} at ${now}`);
      const x = poseAt(records, t)!.pos[0];
      if (x < x0 - 1e-9) faults.push(`drawn back ${x0} to ${x} at ${now}`);
      // (At join the first records are newer than the clock's start: no faults counted in the first half second.)
      if (now > 500 && records.length > 1 && t < records[0].tick) faults.push(`oldest record unblended at ${now}`);
      if (Math.abs(p.target(now) - t) > 1.01) settled = NaN;
      else if (Number.isNaN(settled)) settled = now;
      t0 = t;
      x0 = x;
    }
    return { faults, settledAfter: (settled - 1000 - Math.max(stall, hitch)) / 1000 };
  }

  for (const stall of [100, 150, 200, 250, 300, 400]) {
    it(`after a ${stall} ms stall the burst never turns the clock or the runner back, and the clock is back within RECOVER_S`, () => {
      const r = run(stall, 0);
      expect(r.faults.slice(0, 3)).toEqual([]);
      expect(r.settledAfter).toBeLessThanOrEqual(RECOVER_S);
    });
  }
  for (const hitch of [60, 150, 250]) {
    it(`after a ${hitch} ms frame hitch the clock keeps real time and draws between records`, () => {
      const r = run(0, hitch);
      expect(r.faults.slice(0, 3)).toEqual([]);
      expect(r.settledAfter).toBeLessThanOrEqual(RECOVER_S);
    });
  }

  it("never runs past the newest tick heard", () => {
    const p = new Playout();
    p.heard(100, 0);
    p.advance(0);
    expect(p.advance(5000)).toBe(100);
  });

  it("a snapshot heard twice, or an older one heard late, neither holds the target back nor moves it", () => {
    const p = new Playout();
    p.heard(100, 0);
    const at20 = p.target(20);
    expect(at20).toBeCloseTo(100 - DELAY_TICKS + (20 * TICK_RATE) / 1000, 9);
    p.heard(100, 20);
    p.heard(98, 20);
    expect(p.target(20)).toBe(at20);
    expect(p.target(1000), "still runs on one gap from the first hearing, then holds").toBe(
      100 - DELAY_TICKS + SNAPSHOT_EVERY,
    );
  });

  for (const stall of [1000, 3000]) {
    it(`a ${stall} ms stall, far past GAP_TICKS: the burst never turns the clock or the runner back, nothing drawn before the records kept, on target within RECOVER_S`, () => {
      const r = run(stall, 0, 1000 + stall + 3000);
      expect(r.faults.slice(0, 3)).toEqual([]);
      expect(r.settledAfter).toBeLessThanOrEqual(RECOVER_S);
    });
  }

  // A steady link: snapshot n of tick n * SNAPSHOT_EVERY sent at its tick's time, heard `lat` + jitter(n) ms later unless
  // lost; each heard at its arrival, as a page handles messages between frames (hidden or not).
  function steady(
    p: Playout,
    lat: number,
    lost: (n: number) => boolean = () => false,
    jitter: (n: number) => number = () => 0,
  ) {
    let n = 0;
    const q: { tick: number; at: number }[] = [];
    return (now: number) => {
      for (; (n * SNAPSHOT_EVERY * 1000) / TICK_RATE <= now; n++)
        if (!lost(n))
          q.push({ tick: n * SNAPSHOT_EVERY, at: (n * SNAPSHOT_EVERY * 1000) / TICK_RATE + lat + jitter(n) });
      q.sort((a, b) => a.at - b.at);
      while (q.length && q[0].at <= now) {
        const s = q.shift()!;
        p.heard(s.tick, s.at);
      }
    };
  }

  it("further behind its target than JUMP_BEHIND it jumps to exactly that short of it, then catches up no faster than MAX_RATE", () => {
    const p = new Playout(),
      F = 1000 / 60;
    p.heard(100, 0);
    let now = 0;
    for (; now < 3000; now += F) p.advance(now);
    expect(p.tick, "held at the newest heard through the stall").toBe(100);
    // The stall ends: three seconds of snapshots at once, then a steady link again.
    const base = 100 + 3 * TICK_RATE;
    p.heard(base, now);
    const t = p.advance(now);
    expect(t).toBeCloseTo(p.target(now) - JUMP_BEHIND, 9);
    let last = t;
    for (let f = 1; f <= 120; f++) {
      const at = now + f * F;
      p.heard(base + SNAPSHOT_EVERY * Math.floor((f * F * TICK_RATE) / 1000 / SNAPSHOT_EVERY), at);
      const u = p.advance(at);
      expect(u - last, `frame ${f}`).toBeGreaterThanOrEqual(0);
      expect(u - last, `frame ${f}`).toBeLessThanOrEqual((MAX_RATE * F * TICK_RATE) / 1000 + 1e-9);
      last = u;
    }
    expect(Math.abs(p.target(now + 120 * F) - last)).toBeLessThan(1);
  });

  for (const fps of [2, 4, 8]) {
    it(`frames at ${fps} fps on a steady link: the clock keeps within a tick of its target, between two records, the legs never slowed`, () => {
      const p = new Playout(),
        hear = steady(p, 10);
      const ms = 1000 / fps;
      for (let now = 0; now < 10000; now += ms) {
        hear(now);
        const t = p.advance(now);
        if (now < 2000) continue;
        expect(Math.abs(p.target(now) - t), `at ${now.toFixed(0)} ms`).toBeLessThan(1);
        expect(t, "a record after it").toBeLessThan(p["heardTick"]);
        expect(p.motion, "legs").toBe(1);
      }
    });
  }

  it("frames alternating 16 ms and 300 ms (a PC hitching every other frame): within a tick of its target, between two records, the legs never slowed", () => {
    const p = new Playout(),
      hear = steady(p, 10);
    for (let now = 0, f = 0; now < 10000; now += f++ % 2 ? 300 : 1000 / 60) {
      hear(now);
      const t = p.advance(now);
      if (now < 2000) continue;
      expect(Math.abs(p.target(now) - t), `at ${now.toFixed(0)} ms`).toBeLessThan(1);
      expect(t, "a record after it").toBeLessThan(p["heardTick"]);
      expect(p.motion, "legs").toBe(1);
    }
  });

  it("the page hidden five minutes, every snapshot still heard: the first frame back is on target, then never back nor past the newest heard, the legs never stopped (the link never stalled)", () => {
    const p = new Playout(),
      hear = steady(p, 10),
      F = 1000 / 60,
      back = 2000 + 5 * 60_000;
    let last = NaN;
    for (let now = 0; now < back + 3000; now += F) {
      hear(now);
      // Hidden: no frames, so no advance().
      if (now >= 2000 && now < back) continue;
      const t = p.advance(now),
        at = `${(now - back).toFixed(0)} ms back`;
      if (now >= back) {
        expect(Math.abs(p.target(now) - t), at).toBeLessThan(1);
        expect(t, at).toBeLessThan(p["heardTick"]);
        expect(t, at).toBeGreaterThanOrEqual(last);
        expect(p.motion, at).toBe(1);
      }
      last = t;
    }
  });
});

describe("Smoother", () => {
  it("keeps the body where it was drawn, then takes the offset out in about 100 ms without passing zero", () => {
    const s = new Smoother();
    s.moved([0, 0, 0], [0.5, 0, -0.2]);
    expect(s.offset).toEqual([-0.5, 0, 0.2]);
    let t = 0,
      last = s.offset[0];
    while (t < 0.1) {
      s.update(1 / 240);
      t += 1 / 240;
      expect(s.offset[0]).toBeLessThanOrEqual(0);
      expect(Math.abs(s.offset[0])).toBeLessThanOrEqual(Math.abs(last) + 1e-12);
      last = s.offset[0];
    }
    expect(Math.abs(s.offset[0])).toBeLessThan(0.5 * 0.12);
    for (let i = 0; i < 240; i++) s.update(1 / 240);
    expect(s.offset).toEqual([0, 0, 0]);
  });

  it("takes the same out at 30 fps as at 240", () => {
    const a = new Smoother(),
      b = new Smoother();
    a.moved([1, 0, 0], [0, 0, 0]);
    b.moved([1, 0, 0], [0, 0, 0]);
    for (let i = 0; i < 3; i++) a.update(1 / 30);
    for (let i = 0; i < 24; i++) b.update(1 / 240);
    expect(Math.abs(a.offset[0] - b.offset[0])).toBeLessThan(0.03);
  });

  it("shows a correction past CORRECTION_SNAP at once", () => {
    const s = new Smoother();
    s.moved([0, 0, 0], [CORRECTION_SNAP + 1, 0, 0]);
    expect(s.offset).toEqual([0, 0, 0]);
  });

  it("holds positions only: nothing in it can turn the view", () => {
    expect(Object.keys(new Smoother()).sort()).toEqual(["age", "offset", "speed"]);
    expect(new Smoother().offset).toHaveLength(3);
  });
});

describe("a player set down somewhere new is not drawn travelling there", () => {
  const dead = (r: OtherRecord): OtherRecord => ({ ...r, flags: FLAGS.dead });
  it("dead to alive: at the old place until the live record's tick, then at the new one, never moving", () => {
    const recs = [dead(rec(10, 0)), rec(12, 50)];
    for (const t of [10, 11, 11.9]) {
      const p = poseAt(recs, t)!;
      expect([p.pos[0], Math.hypot(...p.vel)], String(t)).toEqual([0, 0]);
    }
    for (const t of [12, 13]) {
      const p = poseAt(recs, t)!;
      expect([p.pos[0], Math.hypot(...p.vel)], String(t)).toEqual([50, 0]);
    }
  });
  // The record of the tick before the one played from the new place is the first that could show it, and records come
  // every other tick, so the first that does is that one or the next tick's own.
  it("alive to alive across a Back (one who got in again is set down too): the same, and only that pair", () => {
    const recs = [rec(8, -1), rec(10, 0), rec(12, 50), rec(14, 51)];
    const slid = poseAt(recs, 11)!;
    expect(slid.pos[0]).toBeCloseTo(25, 9);
    expect(Math.hypot(...slid.vel)).toBeGreaterThan(1000);
    for (const at of [12, 13]) {
      const before = poseAt(recs, 11.5, 1, [at])!,
        after = poseAt(recs, 12, 1, [at])!;
      expect([before.pos[0], Math.hypot(...before.vel)], String(at)).toEqual([0, 0]);
      expect(after.pos[0], String(at)).toBe(50);
    }
    for (const at of [12, 13]) {
      expect(poseAt(recs, 9, 1, [at])!.pos[0], String(at)).toBeCloseTo(-0.5, 9);
      expect(poseAt(recs, 13, 1, [at])!.pos[0], String(at)).toBeCloseTo(50.5, 9);
      // Past the newest record, which is the one after the placing: held at the new place.
      expect(poseAt(recs.slice(0, 3), 12.5, 1, [at])!.pos[0], String(at)).toBe(50);
      // A snapshot lost: the pair is wider and still the placing.
      expect(poseAt([recs[0], recs[3]], 11, 1, [at])!.pos[0], String(at)).toBe(-1);
    }
    // A Back the pair does not span, on either side.
    for (const at of [11, 14]) expect(poseAt(recs, 11, 1, [at])!.pos[0], String(at)).toBeCloseTo(25, 9);
  });
});

describe("another player starting and stopping: its pushing is drawn with the move its velocity shows", () => {
  // The owner's ticks: the position after the step, pushing from that tick's input. A press gains 1.09 m/s on its first
  // tick, a release loses 1.6 m/s a tick. `every`: records a tick apart (the player's own history) or a snapshot gap.
  const owner = (press: number, release: number, until: number, every = SNAPSHOT_EVERY) => {
    const recs: OtherRecord[] = [];
    let x = 0,
      v = 0;
    for (let k = 0; k <= until; k++) {
      const held = k >= press && k < release;
      v = held ? Math.min(4.5, v + 1.09) : Math.max(0, v - 1.6);
      x += v / TICK_RATE;
      if (k % every === 0) recs.push({ ...rec(k, x), flags: FLAGS.grounded | (held ? FLAGS.pushing : 0) });
    }
    return recs;
  };
  const pushing = (p: { flags: number }) => (p.flags & FLAGS.pushing) !== 0;

  for (const every of [SNAPSHOT_EVERY, 1])
    for (const fps of [60, 144])
      for (const press of [20, 21])
        for (const release of [50, 51]) {
          it(`records every ${every} tick(s), drawn at ${fps} fps, pressed on tick ${press}, released on ${release}: never moving without pushing while held, pushing at most one frame into the release`, () => {
            const recs = owner(press, release, 80, every),
              step = TICK_RATE / fps,
              out = recs.find((r) => r.tick >= release)!.tick;
            for (const phase of [0, 0.25, 0.5, 0.75]) {
              let late = 0;
              for (let t = 10 + phase * step; t < 70; t += step) {
                const p = poseAt(recs, t)!,
                  speed = Math.hypot(...p.vel);
                // Every move drawn before the one into the first record without the key is made with the key held or before it.
                if (t <= out - every)
                  expect(
                    speed > 0.5 && !pushing(p),
                    `held: ${speed.toFixed(2)} m/s at ${t.toFixed(2)}, phase ${phase}`,
                  ).toBe(false);
                else if (pushing(p)) late++;
              }
              expect(late, `frames pushing past the release, phase ${phase}`).toBeLessThanOrEqual(1);
            }
          });
        }

  it("a stall: past the newest record its pushing is kept while its speed eases to zero", () => {
    for (const [release, held] of [
      [90, true],
      [30, false],
    ] as const) {
      const recs = owner(20, release, 60),
        newest = recs.at(-1)!;
      expect(pushing(newest)).toBe(held);
      let last = Infinity;
      for (let t = newest.tick; t <= newest.tick + STOP_TICKS + 2; t += 0.25)
        for (const motion of [1, 0.5]) {
          const p = poseAt(recs, t, motion)!,
            speed = Math.hypot(...p.vel);
          expect(pushing(p), `${t}, motion ${motion}`).toBe(held);
          if (motion === 1) {
            expect(speed).toBeLessThanOrEqual(last);
            last = speed;
          }
        }
      expect(last).toBe(0);
    }
  });

  it("its first record: before it, still and with that record's pushing; between it and the next, the next's", () => {
    const recs = [
      { ...rec(10, 0), flags: 0 },
      { ...rec(12, 0.03), flags: FLAGS.pushing },
    ];
    for (const t of [8, 9.5]) {
      const p = poseAt(recs, t)!;
      expect([pushing(p), Math.hypot(...p.vel)]).toEqual([false, 0]);
    }
    expect(pushing(poseAt(recs, 10.5)!)).toBe(true);
    expect(pushing(poseAt(recs.slice(0, 1), 11)!)).toBe(false);
  });

  it("a respawn or a Back between two records: still at the old place with the earlier record's flags, then the new life's", () => {
    const deadHeld = { ...rec(10, 0), flags: FLAGS.dead | FLAGS.pushing },
      alive = (t: number, x: number, flags: number) => ({ ...rec(t, x), flags: FLAGS.grounded | flags });
    const respawn = [deadHeld, alive(12, 50, 0), alive(14, 50.05, FLAGS.pushing)];
    for (const t of [10, 11, 11.9]) expect(poseAt(respawn, t)!.flags, String(t)).toBe(deadHeld.flags);
    expect(pushing(poseAt(respawn, 12)!)).toBe(true);
    expect(pushing(poseAt(respawn, 13)!)).toBe(true);
    const back = [alive(10, 0, 0), alive(12, 50, FLAGS.pushing), alive(14, 50.05, FLAGS.pushing)];
    expect(pushing(poseAt(back, 11, 1, [12])!), "placed by a Back").toBe(false);
    expect(Math.hypot(...poseAt(back, 11, 1, [12])!.vel)).toBe(0);
  });

  it("a death between two records: the move into the dead record is drawn with its pushing, the rest of its flags from the one before", () => {
    const recs = [
      { ...rec(10, 0), flags: FLAGS.grounded | FLAGS.pushing | FLAGS.sprinting },
      { ...rec(12, 0.15), flags: FLAGS.grounded | FLAGS.dead },
    ];
    const p = poseAt(recs, 11)!;
    expect(p.flags).toBe(FLAGS.grounded | FLAGS.sprinting);
  });
});

it("a body drawn between records has the hips and turn step of the moment drawn, and holds its own across a placing", () => {
  const at = (tick: number, facing: number, step: number, ticks: number) =>
    recordOf(
      {
        seat: 1,
        pos: [0, 0, 0],
        yaw: 0,
        pitch: 32768,
        stance: 0,
        flags: FLAGS.grounded,
        weapon: 0,
        health: 100,
        shots: 0,
        generation: 1,
        eye: 210,
        hips: hipsU16({ facing, step, ticks }),
      },
      tick,
    );
  const records = [at(10, 0, 0, 0), at(12, 0, 1, 0), at(14, 0, 1, 2)];
  expect(poseAt(records, 11.5)!.hips).toEqual({ facing: 0, step: 0, ticks: 0 });
  expect(poseAt(records, 13.25)!.hips).toEqual({ facing: 0, step: 1, ticks: 1.25 });
  expect(poseAt(records, 16)!.hips, "no later record: the step runs on").toEqual({ facing: 0, step: 1, ticks: 4 });
  const turned = [at(10, 0, 0, 0), at(12, Math.PI / 2, 0, 0)];
  expect(poseAt(turned, 11)!.hips!.facing).toBeCloseTo(Math.PI / 4, 6);
  expect(poseAt(turned, 11, 1, [13])!.hips!.facing).toBe(0);
  expect(poseAt(turned, 12, 1, [13])!.hips!.facing).toBeCloseTo(Math.PI / 2, 6);
});
