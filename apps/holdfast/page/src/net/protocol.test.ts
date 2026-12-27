import { describe, expect, it } from "vitest";
import { buttons, packInput, YAW_AT } from "../sim/input.ts";
import { Clock, FRAME_CAP, LEAD_CAP, LEAD_TICKS, MAX_SPEED, MIN_SPEED, MOVE_TICKS } from "./clock.ts";
import { ABSENT_SNAPSHOTS, KEPT, Others } from "./others.ts";
import * as P from "./protocol.ts";
describe("the wire format", () => {
  it("gives back every message the link sends as it was", () => {
    const score = { assists: 0, team: null, number: null, bot: false, finish: null, inPlay: false } as const;
    const messages: P.ServerMsg[] = [
      { kind: "pong", id: 7, clientTime: 1234.5, tick: 900, newest: null },
      { kind: "pong", id: 8, clientTime: 1240.5, tick: 901, newest: 905 },
      { kind: "skipped", from: 900, count: 30 },
      { kind: "shield", until: 1192 },
      { kind: "hit", victim: 3, zone: "head", damage: 99.5, killed: true, fired: 4_000_000_123 },
      {
        kind: "damaged",
        attacker: 1,
        zone: "leg",
        damage: 10,
        from: 123,
        tick: 77,
        health: 90.25,
        armor: 12.5,
        carrier: 3,
        state: 0,
      },
      {
        kind: "kill",
        killer: 1,
        victim: 2,
        weapon: 5,
        fit: P.FIT_DOT | (1 << 11) | (1 << 16),
        head: true,
        fired: 7,
        shot: 3,
        ammo: 40,
        back: 224,
        tick: 9,
      },
      { kind: "back", seat: 1, tick: 900, at: [1, 2, 3], yaw: 16384 },
      { kind: "rescued", seat: 1, tick: 900, mv: Array.from({ length: P.MOVE_LEN }, (_, i) => i / 3) },
      {
        kind: "matchState",
        over: true,
        ticksLeft: 640,
        teams: null,
        killLimit: 20,
        matchNumber: 2,
        scores: [
          { ...score, who: 1, seat: 0, kills: 20, deaths: 3, ping: 24, won: true, name: "Rusty Gull" },
          { ...score, who: 2, seat: null, kills: 4, deaths: 9, ping: null, won: false, name: "" },
          { ...score, who: 3, seat: 2, kills: 0, deaths: 0, ping: null, won: null, name: "名前" },
          { ...score, who: 4, seat: 3, kills: 0, deaths: 0, ping: null, name: "Tin Pike" },
        ],
      },
    ];
    for (const m of messages) expect(P.decodeServer(P.encodeServer(m)), m.kind).toEqual(m);
  });

  it("carries another player's newest shot off their view either way, and none as none", () => {
    const other: P.Other = {
      seat: 1,
      pos: [1, 2, 3],
      yaw: 65535,
      pitch: 32768,
      stance: 1,
      flags: P.FLAGS.grounded | P.FLAGS.ads,
      weapon: 5,
      fit: P.FIT_DOT | (1 << 11),
      shots: 9,
      generation: 4,
      eye: 155,
      carrier: 3,
      health: 61,
      armor: 20,
    };
    const m: P.ServerMsg = {
      kind: "snapshot",
      tick: 900,
      hash: 0xdeadbeef,
      edited: 890,
      others: [{ ...other, miss: [-300, 20] }, other],
    };
    expect(P.decodeServer(P.encodeServer(m))).toEqual(m);
  });

  it("tells the gun's fit as the rules take it: the dot, and the kit beside it", () => {
    expect(P.dotSlot(P.FIT_DOT | (1 << 11) | (1 << 16))).toBe(1 + 2 * ((1 << 11) | (1 << 16)));
  });

  it("sends with each input how far behind it the others were drawn: never ahead of it, none where not known", () => {
    const b = packInput({ tick: 100, buttons: buttons({}), stance: "stand", forward: 0, right: 0, yaw: 0, pitch: 0 });
    const m = P.decodeClient(P.encodeClient({ kind: "inputs", inputs: [b, b, b], drawn: [96.5, NaN, 101] }));
    expect(m).toEqual({ kind: "inputs", inputs: [b, b, b], drawn: [96.5, NaN, 100] });
  });

  it("refuses a message cut short, one with bytes left over and an unknown kind", () => {
    const b = P.encodeServer({ kind: "shield", until: 5 });
    for (const bad of [b.subarray(0, 4), Uint8Array.of(...b, 0), Uint8Array.of(0xfe), new Uint8Array()])
      expect(() => P.decodeServer(bad)).toThrow(P.DecodeError);
  });
});

describe("the clock", () => {
  it("starts after three pongs a round trip and a lead ahead, and resyncs only past WINDOW", () => {
    const c = new Clock();
    expect(c.pong(32, 100, null)).toBeNull();
    expect(c.pong(32, 100, null)).toBeNull();
    const start = c.pong(32, 100, null);
    expect(start).toEqual({ kind: "start", tick: Math.ceil(100 + (32 * 64) / 1000 + c.target()) });
    expect(c.pong(32, 200, 200 + 60)).toBeNull();
    expect(c.pong(32, 200, 200 + P.WINDOW + 1)).toBeNull();
    expect(c.pong(32, 200, 200 + P.WINDOW + 1)?.kind).toBe("resync");
    expect(c.pong(32, 200, 200 + P.WINDOW + 1, true)).toBeNull();
    // A Pong held in a stall, however far its margin, moves nothing.
    expect(c.pong(3000, 300, 100, false, 10)).toBeNull();
    expect(c.pong(3000, 300, 100, false, 20)).toBeNull();
    const rtt = c.rtt;
    expect(c.pong(3000, 300, 100, false, 30)).toBeNull();
    expect(c.rtt).toBe(rtt);
  });

  it("changes speed only after three same-signed errors, within its bounds", () => {
    const c = new Clock();
    for (let i = 0; i < 3; i++) c.pong(10, 0, null);
    c.pong(10, 100, 109);
    c.pong(10, 100, 109);
    expect(c.speed).toBe(1);
    c.pong(10, 100, 109);
    expect(c.speed).toBe(MIN_SPEED);
    for (let i = 0; i < 3; i++) c.pong(10, 100, 97);
    expect(c.speed).toBe(MAX_SPEED);
    c.pong(10, 100, 100 + Math.round(c.target()) - 1);
    expect(c.speed).toBe(1);
  });
});

describe("the lead aimed at", () => {
  it("adds the frame past its first tick and 4 jitters, at most LEAD_CAP", () => {
    const c = new Clock();
    expect(c.target()).toBe(LEAD_TICKS);
    c.frame = 6.4;
    expect(c.target()).toBeCloseTo(LEAD_TICKS + 5.4, 9);
    c.frame = 0;
    c.spread = 250;
    expect(c.target()).toBe(LEAD_CAP);
    c.spread = 2000;
    expect(c.target()).toBe(LEAD_CAP);
  });
});

describe("the clock, far off and on uneven links", () => {
  const started = () => {
    const c = new Clock();
    for (let i = 0; i < 3; i++) c.pong(10, 0, null, false, i * 100);
    return c;
  };
  it("moves at once after STREAK Pongs more than MOVE_TICKS off, either way, then not again within 2 s", () => {
    for (const off of [MOVE_TICKS + 2, -(MOVE_TICKS + 2)]) {
      const c = started(),
        newest = (_: number) => 100 + Math.round(c.target()) + off - 1;
      expect(c.pong(10, 100, newest(0), false, 1000)).toBeNull();
      expect(c.pong(10, 100, newest(0), false, 1100)).toBeNull();
      expect(c.pong(10, 100, newest(0), false, 1200)?.kind, `${off}`).toBe("resync");
      expect(c.speed).toBe(1);
      for (let i = 0; i < 6; i++) expect(c.pong(10, 100, newest(0), false, 1300 + 100 * i), `${off} again`).toBeNull();
      expect(c.pong(10, 100, newest(0), false, 3300)?.kind).toBe("resync");
      expect(c.resyncs).toBe(2);
    }
  });
  it("slews, never moves, at MOVE_TICKS off or less", () => {
    const c = started();
    for (let i = 0; i < 20; i++)
      expect(c.pong(10, 100, 100 + Math.round(c.target()) + MOVE_TICKS - 1, false, 1000 + 100 * i)).toBeNull();
    expect(c.speed).toBe(MIN_SPEED);
  });
  it("a round trip that is negative or not a number changes nothing to NaN", () => {
    const c = started();
    c.pong(-50, 0, null, false, 1000);
    c.pong(NaN, 0, null, false, 1100);
    c.pong(Infinity, 0, null, false, 1200);
    expect([c.rtt, c.spread, c.target()].every(Number.isFinite)).toBe(true);
  });
  it("counts a call of at most FRAME_CAP ticks once it recurs, falling 2 ticks a second", () => {
    const c = new Clock();
    for (let i = 0; i < 64; i++) c.called(1, 0.5);
    c.called(64, 0.5);
    expect(c.frame, "one long call").toBe(1);
    c.called(64, 0.5);
    expect(c.frame).toBe(FRAME_CAP);
    for (let i = 0; i < 64; i++) c.called(1, 0.5);
    expect(c.frame, "held while the long calls are in the last 4 s").toBe(FRAME_CAP);
    for (let i = 0; i < 64 * 4; i++) c.called(1, 0.5);
    expect(c.frame, "then falling").toBeLessThan(FRAME_CAP);
    expect(c.frame).toBeGreaterThan(1);
    for (let i = 0; i < 64 * 6; i++) c.called(1, 0.5);
    expect(c.frame).toBe(1);
    c.called(0, 0.5);
    c.called(-1, 0.5);
    expect(Number.isFinite(c.frame)).toBe(true);
  });
});

describe("other players", () => {
  const rec = (seat: number, generation: number, flags = 0, shots = 0): P.Other => ({
    seat,
    pos: [seat, 0, 0],
    yaw: 0,
    pitch: 32767,
    stance: 0,
    flags,
    weapon: 2,
    health: 100,
    shots,
    generation,
    eye: 0,
  });
  it("retires a player whose seat has gone to another, as left", () => {
    const o = new Others();
    o.apply(10, [rec(1, 1)]);
    o.apply(12, [rec(1, 2)]);
    expect(o.takeLeft().map((p) => [p.generation, p.left])).toEqual([[1, true]]);
    expect(o.seats.get(1)?.generation).toBe(2);
  });

  it("retires a seat absent from ABSENT_SNAPSHOTS snapshots in a row", () => {
    const o = new Others();
    o.apply(10, [rec(1, 0), rec(2, 0)]);
    const last = 10 + 2 * (ABSENT_SNAPSHOTS - 1);
    for (let t = 12; t <= last; t += 2) o.apply(t, [rec(2, 0)]);
    expect(o.seats.has(1)).toBe(true);
    o.apply(last + 2, [rec(2, 0)]);
    expect(o.seats.has(1)).toBe(false);
    expect(o.takeLeft().map((p) => [p.seat, p.left])).toEqual([[1, true]]);
    expect(o.seats.has(2)).toBe(true);
  });

  it("keeps the last records of a player, and begins afresh with the next one in the seat", () => {
    const o = new Others();
    const end = 2 * (KEPT + 2);
    for (let t = 2; t <= end; t += 2) o.apply(t, [rec(1, 1, 0, t / 2)]);
    expect(o.seats.get(1)!.records.map((r) => r.tick)).toEqual(
      Array.from({ length: KEPT }, (_, i) => end - 2 * (KEPT - 1 - i)),
    );
    expect(o.seats.get(1)!.shots).toBe(end / 2 - 1);
    o.apply(end + 2, [rec(1, 2)]);
    expect(o.seats.get(1)!.records.map((r) => r.tick)).toEqual([end + 2]);
    expect(o.takeLeft().map((p) => [p.generation, p.shots, p.left, p.records.at(-1)!.tick])).toEqual([
      [1, end / 2 - 1, true, end],
    ]);
  });

  it("takes the first record of a player as the baseline of its shot total, and wraps at 65536", () => {
    const o = new Others();
    o.apply(100, [rec(4, 1, 0, 500)]);
    expect(o.seats.get(4)!.shots).toBe(0);
    o.apply(102, [rec(4, 1, 0, 503)]);
    expect(o.seats.get(4)!.shots).toBe(3);
    o.apply(104, [rec(4, 1, 0, 65535)]);
    o.apply(106, [rec(4, 1, 0, 1)]);
    expect(o.seats.get(4)!.shots).toBe(3 + 65032 + 2);
  });

  it("keeps the last few ticks a player was set down at, and none for an empty seat", () => {
    const o = new Others();
    o.placedAt(3, 8);
    o.apply(10, [rec(3, 5)]);
    expect(o.seats.get(3)!.placed).toBeUndefined();
    for (const t of [12, 14, 16, 18, 20]) o.placedAt(3, t);
    expect(o.seats.get(3)!.placed).toEqual([14, 16, 18, 20]);
  });
  it("other players' yaw is read in [-π, π) as the client's own, wrapping at north", () => {
    expect(P.yawOf(0)).toBe(0);
    expect(P.yawOf(65535)).toBeCloseTo(-(2 * Math.PI) / 65536, 12);
    expect(P.yawOf(32768)).toBeCloseTo(-Math.PI, 12);
    expect(P.yawOf(32767)).toBeLessThan(Math.PI);
    for (const yaw of [-0.001, 0.001, -Math.PI, 3]) {
      const sent = packInput({ stance: "stand", forward: 0, right: 0, yaw, pitch: 0, buttons: buttons({}), tick: 1 });
      const own = P.yawOf(new DataView(sent.buffer).getUint16(YAW_AT, true));
      expect(P.yawOf(P.yawU16(yaw))).toBeCloseTo(own, 12);
      expect(Math.sin(own)).toBeCloseTo(Math.sin(yaw), 3);
    }
    const o = new Others();
    o.apply(10, [{ ...rec(1, 1), yaw: 65535 }]);
    expect(o.seats.get(1)!.records[0].yaw).toBeCloseTo(-(2 * Math.PI) / 65536, 12);
  });
});
