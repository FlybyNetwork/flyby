import { describe, expect, it } from "vitest";
import layout from "../../rules/js/layout.json";
import {
  AFTER_S,
  ammoAt,
  BEAT_S,
  DEAD_EYE,
  DEAD_ROLL,
  deathCamStep,
  FALL_S,
  fallenView,
  fallFrom,
  ownViewNow,
  type OwnFall,
  ownFall,
  sameMag,
  fatalShot,
  LEAD_S,
  heldOf,
  fatalMark,
  inReplay,
  KillerGun,
  type AimEase,
  OWN_HISTORY,
  OwnHistory,
  replayAim,
  replayMotion,
  replayPose,
  replayTick,
  victimTick,
} from "./deathcam.ts";
import { placedBetween, poseAt, STOP_TICKS, wrapAngle, type Pose } from "./view.ts";
import type { DeathCam } from "./deathcam.ts";
import type { OtherPlayer } from "./others.ts";
import { HISTORY, KEPT, Others, recordOf, type OtherRecord } from "./others.ts";
import {
  FLAGS,
  hipsU16,
  NO_WEAPON,
  PLAYER_LEN,
  SNAPSHOT_EVERY,
  SWIM_PITCH_MAX,
  TICK_RATE,
  pitchU16,
  yawU16,
  type Other,
} from "./protocol.ts";

const other = (seat: number, x: number, generation = 1, flags = 0): Other => ({
  seat,
  pos: [x, 0, 2],
  yaw: 0,
  pitch: 0,
  stance: 0,
  flags: FLAGS.grounded | flags,
  weapon: 0,
  health: 100,
  shots: 0,
  generation,
  eye: 0,
});
/** Snapshots of seat 3 running +x 0.1 m a tick, from tick `from` to `to` every SNAPSHOT_EVERY. */
const run = (o: Others, from: number, to: number, generation = 1) => {
  for (let t = from; t <= to; t += SNAPSHOT_EVERY) o.apply(t, [other(3, 0.1 * t, generation)]);
};

describe("the kept history", () => {
  it("holds the last HISTORY records of a player, newest last, past many more than it holds; the playout records stay KEPT", () => {
    const o = new Others();
    run(o, 0, 3 * HISTORY * SNAPSHOT_EVERY);
    const p = o.seats.get(3)!;
    expect(p.history.length).toBe(HISTORY);
    expect(p.records.length).toBe(KEPT);
    expect(p.history.at(-1)).toBe(p.records.at(-1));
    for (let i = 1; i < HISTORY; i++) expect(p.history[i].tick - p.history[i - 1].tick).toBe(SNAPSHOT_EVERY);
    expect(p.history[0].tick).toBe(3 * HISTORY * SNAPSHOT_EVERY - (HISTORY - 1) * SNAPSHOT_EVERY);
  });

  it("a seat that changes hands starts a fresh history; a death cam begun on the leaver keeps reading the leaver", () => {
    const o = new Others();
    run(o, 0, 200);
    const cam = deathCamStep(null, 3, 1000, o.seats, 200, 0)!,
      leaver = o.seats.get(3)!;
    expect(cam.src).toBe(leaver);
    run(o, 202, 260, 2);
    const taker = o.seats.get(3)!;
    expect(taker).not.toBe(leaver);
    expect(taker.history[0].tick).toBe(202);
    expect(deathCamStep(cam, 3, 1000, o.seats, 260, 50)).toBe(cam);
    // A death after the seat changed hands is the new occupant's, replayed only from its own first record.
    const next = deathCamStep(cam, 3, 2000, o.seats, 260, 60)!;
    expect(next.src).toBe(taker);
    expect(next.from, "from that past").toBe(202);
  });
});

describe("when the death cam runs", () => {
  const o = new Others();
  run(o, 0, 400);
  it("only while dead with a killer: alive (undefined) and a death nobody caused (null) have none", () => {
    expect(deathCamStep(null, undefined, 0, o.seats, 400, 0)).toBeNull();
    // The setting off: none begun, and one running ends, so nothing rewinds and no killer's view or own copy is drawn.
    const k = new Others();
    run(k, 0, 200);
    const running = deathCamStep(null, 3, 1000, k.seats, 200, 0)!;
    expect(running.src).toBe(k.seats.get(3));
    expect(deathCamStep(null, 3, 1000, k.seats, 200, 0, [], false)).toBeNull();
    expect(deathCamStep(running, 3, 1000, k.seats, 200, 50, [], false)).toBeNull();
    expect(deathCamStep(null, null, 5, o.seats, 400, 0)).toBeNull();
  });
  it(`the killer's eyes from its first frame, ${LEAD_S} s before the death, or the killer's oldest record if later; kept through the same Kill, ended on none`, () => {
    const cam = deathCamStep(null, 3, 7, o.seats, 400, 1000)!,
      at = 1000 + BEAT_S * 1000;
    expect(cam).toMatchObject({ tick: 400, from: 400 - LEAD_S * TICK_RATE, at });
    expect(inReplay(cam, at - 1), "the beat in the player's own eyes").toBe(false);
    expect(inReplay(cam, at)).toBe(true);
    expect(replayTick(cam, at)).toBe(400 - LEAD_S * TICK_RATE);
    expect(inReplay({ ...cam, src: null }, 1e6), "no killer, no replay").toBe(false);
    expect(replayTick(cam, at + LEAD_S * 1000 - 20)).toBeLessThan(400);
    // Held one record short of the newest, here the death's own, until the next comes.
    expect(replayTick(cam, at + LEAD_S * 1000)).toBe(400 - SNAPSHOT_EVERY);
    // Then it runs on past the death, as far as the killer's records go less the newest (the aim into it reads the next),
    // to AFTER_S at most.
    expect(cam.end).toBe(Math.min(400 + AFTER_S * TICK_RATE, o.seats.get(3)!.history.at(-2)!.tick));
    expect(replayTick(cam, 1e6)).toBe(cam.end);
    expect(deathCamStep(cam, 3, 7, o.seats, 420, 1500)).toBe(cam);
    expect(deathCamStep(cam, undefined, 7, o.seats, 420, 1600)).toBeNull();
    const young = new Others();
    run(young, 380, 400);
    expect(deathCamStep(null, 3, 7, young.seats, 400, 0)!.from).toBeGreaterThanOrEqual(380);
  });
  it("the timing: at least 0.5 s in the player's own eyes, then 2 s of the killer's past and 1 s on, ending at the Back 3.5 s after the death", () => {
    const back = 3.5 * TICK_RATE,
      now = 1000;
    for (const late of [0, 10, 31]) {
      const cam = deathCamStep(null, 3, 7, o.seats, 300, now, [], true, 300 + late, back)!;
      const beat = late / TICK_RATE + (cam.at - now) / 1000,
        ends = beat + (cam.end - cam.from) / TICK_RATE;
      expect(beat, `${late}: the beat`).toBeGreaterThanOrEqual(0.5 - 1e-9);
      expect((cam.death - cam.from) / TICK_RATE, `${late}: the past`).toBe(2);
      expect(ends, `${late}: over at the Back, with no hold`).toBeCloseTo(3.5, 9);
    }
  });
  it("begun late, it fits the wait left before the Back: the past is shortened, the run-on kept whole; with no room for both the death and its run-on, none", () => {
    const back = 3 * TICK_RATE;
    // 128: the last tick late with room for the death and its whole run-on (none past it, below).
    for (const late of [0, 10, 64, 128 - BEAT_S * TICK_RATE, 128]) {
      const cam = deathCamStep(null, 3, 7, o.seats, 300, 1000, [], true, 300 + late, back)!;
      const cut = Math.max(late, BEAT_S * TICK_RATE);
      expect(cam.src, `${late}`).not.toBeNull();
      expect(cam.from, `${late}: the past`).toBe(
        Math.max(300 - LEAD_S * TICK_RATE, 300 + AFTER_S * TICK_RATE - (back - cut)),
      );
      expect(cam.end - cam.from, `${late}: the whole of it plays before the Back`).toBeLessThanOrEqual(back - cut);
      expect(cam.end, `${late}: the run-on whole`).toBe(300 + AFTER_S * TICK_RATE);
    }
    // A wait set below the replay's length shortens the past the same way.
    expect(deathCamStep(null, 3, 7, o.seats, 300, 1000, [], true, 300, 2 * TICK_RATE)!.from).toBe(
      300 + AFTER_S * TICK_RATE - (2 - BEAT_S) * TICK_RATE,
    );
    const tooLate = deathCamStep(null, 3, 7, o.seats, 300, 1000, [], true, 300 + 129, back)!;
    expect(tooLate.src, "too late for the run-on: no replay, so the feed is not held").toBeNull();
  });
  it("the beat's own edge: heard BEAT_S after the death, the replay begins at once; a tick sooner, a tick later", () => {
    const edge = BEAT_S * TICK_RATE;
    expect(deathCamStep(null, 3, 7, o.seats, 300, 1000, [], true, 300 + edge, 3.5 * TICK_RATE)!.at).toBe(1000);
    expect(deathCamStep(null, 3, 7, o.seats, 300, 1000, [], true, 300 + edge - 1, 3.5 * TICK_RATE)!.at).toBe(
      1000 + 1000 / TICK_RATE,
    );
  });
  it("the player's own view falls to the ground over FALL_S, gathering speed, and stays there", () => {
    expect([ownFall(-1), ownFall(0), ownFall(FALL_S), ownFall(5)]).toEqual([0, 0, 1, 1]);
    expect(ownFall(FALL_S / 2), "slower at first, as a fall").toBeLessThan(0.5);
    for (let t = 0; t < FALL_S; t += 0.01) expect(ownFall(t + 0.01)).toBeGreaterThan(ownFall(t));
  });
  it("the own view comes to rest DEAD_EYE over the floor under the body, levelled and rolled; before the fall it is the live eye", () => {
    expect(fallenView(-1, 1.6, 0.4, 0.05, 0)).toEqual({ y: 1.6, pitch: 0.4, roll: 0.05 });
    const end = fallenView(FALL_S, 1.6, 0.4, 0.05, -2);
    expect(end).toEqual({
      y: expect.closeTo(-2 + DEAD_EYE, 9),
      pitch: expect.closeTo(0, 9),
      roll: expect.closeTo(0.05 - DEAD_ROLL, 9),
    });
    expect(fallenView(5, 1.6, 0.4, 0.05, -2)).toEqual(end);
  });
  it("the own view follows a dead body the rules carry sideways over a gap onto a higher roof: never below it, no pop, at rest on it", () => {
    // Shot at the top of a jump off a 4 m roof toward a 5 m one: the rules keep its speed in the air with no input.
    const dt = 1 / 60,
      roof = 5,
      eye = 1.6;
    let feet = 4.9,
      vy = 3,
      last = NaN,
      was = feet,
      landed = NaN;
    for (let t = 0; t < 1.5; t += dt) {
      vy -= 9.81 * dt;
      // Over the far roof from 0.2 s: it lands there coming down.
      if (t > 0.2 && vy < 0 && feet + vy * dt <= roof) {
        feet = roof;
        vy = 0;
        if (Number.isNaN(landed)) landed = t;
      } else feet += vy * dt;
      const y = fallenView(t, feet + eye, 0, 0, feet).y;
      expect(y, `under the body at ${t.toFixed(2)} s`).toBeGreaterThanOrEqual(feet + DEAD_EYE - 1e-9);
      // A frame's move is the body's own and the fall's, nothing more.
      if (!Number.isNaN(last))
        expect(Math.abs(y - last), `a pop at ${t.toFixed(2)} s`).toBeLessThanOrEqual(
          Math.abs(feet - was) + (eye - DEAD_EYE) * (ownFall(t) - ownFall(t - dt)) + 1e-9,
        );
      last = y;
      was = feet;
    }
    expect(landed, "it landed on the far roof").toBeGreaterThan(0);
    expect(last).toBeCloseTo(roof + DEAD_EYE, 9);
  });
  it("the fallen own view is laid on the dead body's own feet and the water at the body, not on the drawn eye", () => {
    // The drawn eye eased away from the body (a correction, a carry): the view at rest goes by the feet all the same.
    const eye = { y: 9, pitch: 0.4, roll: 0.05 },
      body = { x: 10, y: 4, z: 20 };
    const water = (x: number, z: number) => (x === body.x && z === body.z ? -1 : 100);
    const fell: OwnFall = { at: 1000, died: true, lived: false };
    expect(ownViewNow(fell, 1000 + FALL_S * 1000, false, eye, body, water)).toEqual({
      y: expect.closeTo(4 + DEAD_EYE, 9),
      pitch: expect.closeTo(0, 9),
      roll: expect.closeTo(0.05 - DEAD_ROLL, 9),
    });
    expect(
      ownViewNow({ ...fell, at: null, died: false }, 2000, false, eye, body, water),
      "no fall: the live eye",
    ).toEqual(eye);
    expect(ownViewNow(fell, 2000, true, eye, body, water), "in the death cam: the killer's view, not the fall").toEqual(
      eye,
    );
    expect(
      ownViewNow(fell, 2000, false, eye, { ...body, y: -15 }, water).y,
      "sunk: held over the water at the body",
    ).toBeCloseTo(-1 + DEAD_EYE, 9);
  });
  it("a dead swimmer's view is held DEAD_EYE over the water's top while the body sinks; on land, over its feet", () => {
    expect(fallenView(FALL_S, -12.8 + 1.6, 0, 0, -12.8, -12).y, "at the surface").toBeCloseTo(-12 + DEAD_EYE, 9);
    expect(fallenView(2, -15 + 1.6, 0, 0, -15, -12).y, "sunk to the bed").toBeCloseTo(-12 + DEAD_EYE, 9);
    expect(fallenView(2, 0.2 + 1.6, 0, 0, 0.2, -12).y, "on the quay above the sea").toBeCloseTo(0.2 + DEAD_EYE, 9);
  });
  it("the own view falls for a death seen in this session, heard or not; never for a session begun dead", () => {
    const step = (f: OwnFall, down: boolean, killer: number | null | undefined, alive: boolean | null, now: number) =>
      fallFrom(f, { down, killer }, alive, now).at;
    const join: OwnFall = { at: null, died: false, lived: false };
    expect(
      [step(join, true, undefined, false, 10), step(join, true, undefined, false, 20)],
      "joined dead: a wait",
    ).toEqual([null, null]);
    const life: OwnFall = { at: null, died: false, lived: false };
    expect(step(life, false, undefined, true, 0)).toBeNull();
    expect(step(life, true, 3, true, 100), "the Kill heard before the state shows it").toBe(100);
    expect(step(life, true, 3, false, 120)).toBe(100);
    // The link lost and joined again, dead: no body until the new session plays, then the server's fresh one.
    expect(step(life, false, undefined, null, 140), "the link lost after the death").toBe(100);
    expect(step(life, true, undefined, false, 160), "rejoined dead: stands").toBeNull();
    expect(step(life, false, undefined, true, 200), "placed again").toBeNull();
    expect(step(life, true, undefined, false, 300), "then killed, the Kill not heard: down all the same").toBe(300);
    expect(step({ at: null, died: false, lived: false }, true, null, false, 400), "a Kill credited to nobody").toBe(
      400,
    );
  });
  it("the fatal round is marked only when the replay shows it fired; its count reads the killer's magazine at each pose", () => {
    const cam = deathCamStep(null, 3, 7, o.seats, 300, 1000, [], true, 300 + 100, 3 * TICK_RATE)! as DeathCam & {
      src: OtherPlayer;
    };
    const src = cam.src,
      fired = cam.from - 4;
    expect(fatalShot(cam, cam.from + 4, src.total, 0), "fired in the replay").toEqual({
      count: src.shots,
      marked: true,
    });
    expect(fatalShot(cam, fired, src.total, 0), "fired before the replay begins: no later shot taken for it").toEqual({
      count: src.shots,
      marked: false,
    });
    expect(fatalShot(cam, fired, src.total, NO_WEAPON).count).toBeNaN();
    expect(
      fatalShot(cam, src.history[0].tick - 1, src.total, 0).count,
      "a count from before the killer was first seen",
    ).toBeNaN();
    // 7 left after the fatal round, its count 10: 9 rounds two shots before, 5 two after, held to the magazine.
    const at = (weapon: number, shots: number) => ammoAt(7, 10, 0, { weapon, shots }, 17);
    expect([at(0, 8), at(0, 10), at(0, 12), at(0, 30), at(0, -20), at(1, 10)]).toEqual([9, 7, 5, 0, 17, NaN]);
    // The count carries only where no record between shows a reload or a change of gun.
    const rec = (tick: number, flags = 0, weapon = 0) => ({ tick, flags, weapon }) as OtherRecord;
    const hist = [rec(100), rec(110, FLAGS.reloading), rec(120), rec(130), rec(140, 0, 1), rec(150)];
    expect([
      sameMag(hist, 115, 135, 0),
      sameMag(hist, 135, 115, 0),
      sameMag(hist, 100, 125, 0),
      sameMag(hist, 125, 145, 0),
      sameMag(hist, 120, 130, 1),
    ]).toEqual([true, true, false, false, false]);
  });
  it("keeps each player's past from when it began, newer records added as they come: the live history sliding on loses none of it", () => {
    const live = new Others();
    run(live, 0, 400);
    live.placedAt(3, 100);
    const cam = deathCamStep(null, 3, 9, live.seats, 400, 0)!,
      p = live.seats.get(3)!,
      before = p.history.slice();
    run(live, 402, 400 + 3 * HISTORY * SNAPSHOT_EVERY);
    for (let i = 0; i < 5; i++) live.placedAt(3, 1000 + i);
    expect(p.history[0].tick, "the live history slid past the death").toBeGreaterThan(400);
    expect(heldOf(cam, p).history).toEqual(before);
    expect(deathCamStep(cam, 3, 9, live.seats, 400, 10)).toBe(cam);
    const h = heldOf(cam, p).history;
    expect(h.slice(0, before.length)).toEqual(before);
    // The records between slid out of the live history meanwhile: the first one past the replay's furthest end is taken, none after it.
    expect(h.length, "none past the replay's furthest end, however long the wait").toBe(before.length + 1);
    expect(h.at(-1)!.tick).toBeGreaterThanOrEqual(400 + AFTER_S * TICK_RATE);
    for (let i = 1; i < h.length; i++) expect(h[i].tick).toBeGreaterThan(h[i - 1].tick);
    expect(heldOf(cam, p).placed).toEqual(p.placed);
    expect(cam.end, "the end moved on to AFTER_S past the death").toBe(400 + AFTER_S * TICK_RATE);
    const t = replayTick(cam, 1e6);
    expect(t).toBe(400 + AFTER_S * TICK_RATE);
    // A player first heard after the death: its own history, all newer, so taken away.
    live.apply(2010, [other(6, 1)]);
    const newcomer = live.seats.get(6)!;
    expect(heldOf(cam, newcomer)).toBe(newcomer);
    expect(replayPose(heldOf(cam, newcomer).history, t)!.flags & FLAGS.dead).toBe(FLAGS.dead);
  });
  it("a killer not held, or with no record by the death, declines it for that Kill even once records come", () => {
    const none = deathCamStep(null, 9, 7, o.seats, 400, 0)!;
    expect(none.src).toBeNull();
    const late = new Others();
    run(late, 410, 420);
    const no = deathCamStep(null, 3, 8, late.seats, 400, 0)!;
    expect(no.src).toBeNull();
    run(late, 422, 500);
    expect(deathCamStep(no, 3, 8, late.seats, 500, 100)).toBe(no);
  });
});

describe("the death's moment", () => {
  it("ends on the killer's first record at or after the death, the one counting the fatal shot; begun only once that record is held", () => {
    const o = new Others();
    // Records on even ticks: a death on tick 401 is counted in the snapshot of 402.
    run(o, 0, 400);
    expect(deathCamStep(null, 3, 7, o.seats, null, 0), "the death not known yet").toBeNull();
    expect(deathCamStep(null, 3, 7, o.seats, 401, 0), "the record counting it not held yet").toBeNull();
    run(o, 402, 420);
    const cam = deathCamStep(null, 3, 7, o.seats, 401, 50)!;
    expect(cam).toMatchObject({ death: 401, tick: 402, from: 401 - LEAD_S * TICK_RATE, at: 50 + BEAT_S * 1000 });
    expect(replayTick(cam, 1e6), "run on to one short of the newest held: the aim into a record reads the next").toBe(
      418,
    );
    run(o, 422, 700);
    deathCamStep(cam, 3, 7, o.seats, 401, 60);
    expect(replayTick(cam, 1e6), "and no further than AFTER_S past the death").toBe(401 + AFTER_S * TICK_RATE);
    expect(deathCamStep(null, 3, 7, o.seats, 400, 50)!.tick, "a death on a record's own tick ends there").toBe(400);
  });
  const rec = (tick: number, y: number, flags: number) =>
    ({ ...recordOf(other(1, 0), tick), pos: [0, y, 0], flags }) as OtherRecord;
  it("keeps the player's own records to the death, then the server's of its body falling dead, to the replay's end", () => {
    const o = new Others();
    run(o, 0, 600);
    // Killed in a sprinting jump: the body falls on from where it was hit and lands.
    const own = [
      rec(399, 1.2, FLAGS.sprinting),
      rec(400, 1.25, FLAGS.sprinting),
      rec(401, 1.3, FLAGS.sprinting),
      ...Array.from({ length: 80 }, (_, i) =>
        rec(402 + i, Math.max(0, 1.3 - 0.1 * i), FLAGS.dead | (i > 13 ? FLAGS.grounded : 0)),
      ),
    ];
    const cam = deathCamStep(null, 3, 7, o.seats, 401, 0, own.slice(0, 5))!;
    expect(cam.own.map((r) => r.tick)).toEqual([399, 400, 401, 402, 403]);
    deathCamStep(cam, 3, 7, o.seats, 401, 10, own);
    expect(cam.own.at(-1)!.tick, "to the first at or past the furthest end").toBe(401 + AFTER_S * TICK_RATE);
    expect(cam.own.slice(3).every((r) => r.flags & FLAGS.dead)).toBe(true);
    expect(replayPose(cam.own, 401 + 20)!.pos[1], "fallen, not hanging where it died").toBe(0);
    expect(replayPose(cam.own, 401 + 20)!.flags & FLAGS.grounded).toBe(FLAGS.grounded);
  });
  it("with none of its dead records held yet, the body lies where it was on the ground clip, replaced once they come", () => {
    const o = new Others();
    run(o, 0, 600);
    const own = [rec(400, 1.25, FLAGS.sprinting), rec(401, 1.3, FLAGS.sprinting), rec(402, 0, FLAGS.grounded)];
    const cam = deathCamStep(null, 3, 7, o.seats, 401, 0, own)!;
    expect(
      cam.own.map((r) => r.tick),
      "a living record past the death is another life, not taken",
    ).toEqual([400, 401, 402]);
    const lie = cam.own.at(-1)!;
    expect(
      lie.flags & (FLAGS.dead | FLAGS.grounded | FLAGS.sprinting),
      "dead on the ground, not the death in the air",
    ).toBe(FLAGS.dead | FLAGS.grounded);
    deathCamStep(cam, 3, 7, o.seats, 401, 10, [
      ...own.slice(0, 2),
      rec(402, 1.2, FLAGS.dead),
      rec(403, 1.1, FLAGS.dead),
    ]);
    expect(cam.own.map((r) => [r.tick, r.pos[1]])).toEqual([
      [400, 1.25],
      [401, 1.3],
      [402, 1.2],
      [403, 1.1],
    ]);
  });
  it("the own body runs on to its first dead tick when the replay holds before it (a killer traded): it falls, not stands, through the wait", () => {
    const t = new Others();
    for (let k = 0; k <= 600; k += SNAPSHOT_EVERY) t.apply(k, [other(3, 0.1 * k, 1, k >= 402 ? FLAGS.dead : 0)]);
    const cam = deathCamStep(null, 3, 7, t.seats, 400, 0, [rec(399, 0, FLAGS.grounded), rec(400, 0, FLAGS.grounded)])!;
    expect(cam.end).toBe(400);
    expect(replayPose(cam.own, replayTick(cam, 1e6))!.flags & FLAGS.dead, "the world held on the death").toBe(0);
    expect(replayPose(cam.own, victimTick(cam, 1e6))!.flags & FLAGS.dead, "the body dead").toBe(FLAGS.dead);
    expect(victimTick(cam, cam.at), "with the replay before that").toBe(cam.from);
  });
  it("the own body stays up while the replay waits short of the record counting the fatal shot, and falls once there", () => {
    const t = new Others();
    for (let k = 0; k <= 402; k += SNAPSHOT_EVERY) t.apply(k, [other(3, 0.1 * k)]);
    const cam = deathCamStep(null, 3, 7, t.seats, 401, 0, [rec(400, 0, FLAGS.grounded), rec(401, 0, FLAGS.grounded)])!;
    expect(cam.end, "waiting on the killer's next record").toBeLessThan(cam.tick);
    expect(victimTick(cam, 1e6), "held with the world").toBe(replayTick(cam, 1e6));
    expect(replayPose(cam.own, victimTick(cam, 1e6))!.flags & FLAGS.dead, "not fallen before the shot is shown").toBe(
      0,
    );
    for (let k = 404; k <= 480; k += SNAPSHOT_EVERY) t.apply(k, [other(3, 0.1 * k)]);
    deathCamStep(cam, 3, 7, t.seats, 401, 0);
    expect(replayPose(cam.own, victimTick(cam, 1e6))!.flags & FLAGS.dead, "fallen once the world is past it").toBe(
      FLAGS.dead,
    );
  });
  it("the own body stays up until the world reaches the killer's fatal record, the killer left out of the snapshots about the death", () => {
    const history = [];
    for (let k = 300; k <= 480; k += SNAPSHOT_EVERY)
      if (k <= 396 || k >= 412) history.push(recordOf(other(3, 0.1 * k), k));
    const killer = { seat: 3, history, records: history, placed: [], left: false } as unknown as OtherPlayer;
    const own = Array.from({ length: 51 }, (_, i) => rec(300 + 2 * i, 0, FLAGS.grounded)).concat(
      rec(401, 0, FLAGS.grounded),
    );
    const cam = deathCamStep(null, 3, 7, new Map([[3, killer]]), 401, 0, own)!;
    expect(cam.tick, "the fatal record").toBe(412);
    expect(cam.end, "not held").toBeGreaterThan(cam.tick);
    let early = 0;
    for (let now = cam.at; replayTick(cam, now) < cam.tick; now += 2)
      if (replayPose(cam.own, victimTick(cam, now))!.flags & FLAGS.dead) early++;
    expect(early, "frames fallen before the fatal shot is shown").toBe(0);
    expect(replayPose(cam.own, victimTick(cam, 1e6))!.flags & FLAGS.dead, "fallen once the world is past it").toBe(
      FLAGS.dead,
    );
  });
  it("more than LEFT_KEPT players who left in the replayed past: the newest sixteen are held, each up to its leave", () => {
    const o = new Others(),
      leaves = (i: number) => 290 + 2 * i;
    for (let t = 240; t <= 402; t += SNAPSHOT_EVERY)
      o.apply(t, [
        other(3, 0.1 * t),
        ...Array.from({ length: 20 }, (_, i) => i)
          .filter((i) => t <= leaves(i))
          .map((i) => other(10 + i, 1)),
      ]);
    const left = o.leftRecently();
    expect(
      left.map((p) => p.seat),
      "the newest sixteen, oldest first",
    ).toEqual(Array.from({ length: 16 }, (_, i) => 14 + i));
    const cam = deathCamStep(null, 3, 7, o.seats, 401, 0, [], true, 401, Infinity, BEAT_S, left)!;
    expect([...cam.held.keys()].filter((p) => p.left).map((p) => p.seat)).toEqual(left.map((p) => p.seat));
    for (const p of left)
      expect(heldOf(cam, p).history.at(-1)!.tick, `seat ${p.seat} to its leave`).toBe(leaves(p.seat - 10));
  });
  it("holds a player who left within the replayed past, drawn up to its leave; one gone before the replay's start is not held", () => {
    const o = new Others();
    for (let t = 0; t <= 402; t += SNAPSHOT_EVERY)
      o.apply(t, [other(3, 0.1 * t), ...(t <= 300 ? [other(5, 1)] : []), ...(t <= 200 ? [other(6, 2)] : [])]);
    const left = o.leftRecently(),
      five = left.find((p) => p.seat === 5)!,
      six = left.find((p) => p.seat === 6)!;
    expect(left.map((p) => p.seat).sort()).toEqual([5, 6]);
    const cam = deathCamStep(null, 3, 7, o.seats, 401, 0, [], true, 401, Infinity, BEAT_S, left)!;
    expect(cam.held.has(five), "left 101 ticks before the death").toBe(true);
    expect(cam.held.has(six), "left before the replay begins").toBe(false);
    expect(replayPose(heldOf(cam, five).history, 290)).toMatchObject({ pos: [1, 0, 2] });
    expect(replayPose(heldOf(cam, five).history, 290)!.flags & FLAGS.dead).toBe(0);
  });
  it("every body comes to rest once held, over the live draw's STOP_TICKS: none runs on the spot through the wait", () => {
    const o = new Others();
    run(o, 240, 420);
    const cam = deathCamStep(null, 3, 7, o.seats, 400, 1000)!,
      h = heldOf(cam, o.seats.get(3)!).history,
      end = cam.at + ((cam.end - cam.from) / TICK_RATE) * 1000;
    expect(replayMotion(cam, 1000)).toBe(1);
    expect(replayMotion(cam, end)).toBe(1);
    const moving = replayPose(h, replayTick(cam, end), undefined, false, replayMotion(cam, end))!;
    expect(moving.vel[0]).toBeCloseTo(0.1 * TICK_RATE, 6);
    const half = end + (STOP_TICKS / 2 / TICK_RATE) * 1000;
    expect(replayMotion(cam, half)).toBeCloseTo(0.5, 6);
    for (const now of [end + ((STOP_TICKS + 0.5) / TICK_RATE) * 1000, end + 10_000]) {
      expect(replayMotion(cam, now)).toBe(0);
      const p = replayPose(h, replayTick(cam, now), undefined, false, replayMotion(cam, now))!;
      expect(p.vel).toEqual([0, 0, 0]);
      expect(p.pos).toEqual(moving.pos);
    }
  });
});

describe("the replay", () => {
  it("runs at real speed from its first tick and holds at the death", () => {
    const cam = { end: 400, from: 240, at: 1000 };
    expect(replayTick(cam, 1000)).toBe(240);
    expect(replayTick(cam, 900)).toBe(240);
    expect(replayTick(cam, 2000)).toBe(240 + TICK_RATE);
    expect(replayTick(cam, 1000 + 2.5 * 1000)).toBe(400);
    expect(replayTick(cam, 9000)).toBe(400);
  });
  it("draws a player between its kept records; the killer and a player not yet seen are flagged dead (taken away); the history is not changed", () => {
    const o = new Others();
    run(o, 100, 300);
    const h = o.seats.get(3)!.history;
    expect(replayPose([], 5)).toBeNull();
    const p = replayPose(h, 151)!;
    expect(p.pos[0]).toBeCloseTo(15.1, 6);
    expect(p.flags & FLAGS.dead).toBe(0);
    expect(replayPose(h, 151, undefined, true)!.flags & FLAGS.dead).toBe(FLAGS.dead);
    expect(replayPose(h, 90)!.flags & FLAGS.dead).toBe(FLAGS.dead);
    expect(h.every((r) => !(r.flags & FLAGS.dead))).toBe(true);
  });
});

describe("the player's own history", () => {
  const at = (n: string) => layout.names.split(",").indexOf(n);
  /** The block of a player at x = 0.1 m a tick, alive, standing, on the ground. */
  const block = (t: number, set: Record<string, number> = {}) => {
    const b = new Float64Array(PLAYER_LEN);
    Object.entries({
      "mv.x": 0.1 * t,
      "mv.y": 0.5,
      "mv.z": 2,
      "mv.eye": 1.6,
      "mv.grounded": 1,
      health: 100,
      ...set,
    }).forEach(([k, v]) => (b[at(k)] = v));
    return b;
  };
  const fill = (h: OwnHistory, from: number, to: number, set?: (t: number) => Record<string, number>) => {
    for (let t = from; t <= to; t++) h.take(t, block(t, set?.(t)), false);
  };

  it("carries the gun's fit, as the server's record of any other seat does", () => {
    const h = new OwnHistory();
    h.take(1, block(1, { "gun.dot": 1 }), false);
    h.take(2, block(2, { "gun.dot": 1 }), false);
    h.take(3, block(3), false);
    h.take(4, block(4, { "gun.dot": 1 + 2 * (1 << 11) }), false);
    h.take(5, block(5, { "gun.dot": 2 * (1 << 4) }), false);
    expect(
      h.records.map((r) => r.fit),
      "the kit kept beside the dot",
    ).toEqual([2, 2, 0, 2 | (1 << 11), 1 << 4]);
  });

  it(`holds the last ${OWN_HISTORY} ticks, newest last, past many more; an older or repeated tick adds nothing`, () => {
    const h = new OwnHistory();
    fill(h, 0, 3 * OWN_HISTORY);
    expect(h.records.length).toBe(OWN_HISTORY);
    expect(h.records[0].tick).toBe(2 * OWN_HISTORY + 1);
    h.records.forEach((r, i) => expect(r.tick).toBe(2 * OWN_HISTORY + 1 + i));
    h.take(3 * OWN_HISTORY, block(0, { "mv.x": 99 }), false);
    h.take(5, block(5), false);
    expect(h.records.length).toBe(OWN_HISTORY);
    expect(h.records.at(-1)!.pos[0]).toBeCloseTo(0.3 * OWN_HISTORY, 4);
  });

  it("is the record the server would send of the seat, read back by the snapshot's own unpacking", () => {
    const h = new OwnHistory();
    const set = {
      yaw: -2.5,
      pitch: -0.1,
      "mv.eye": 1.37,
      "mv.stance": 1,
      "mv.sprinting": 1,
      ads: 1,
      "gun.weapon": 2,
      "gun.reloading": 0.3,
      health: 61.6,
      life_shots: 7,
      "hips.facing": -0.7,
      "hips.step": 4,
    };
    h.take(40, block(40, set), true);
    const r = h.records[0];
    const o = new Others();
    o.apply(40, [
      {
        seat: 1,
        pos: [4, 0.5, 2],
        yaw: Math.round(((-2.5 + 2 * Math.PI) / (2 * Math.PI)) * 65536),
        pitch: Math.round(((Math.PI / 2 - 0.1) / Math.PI) * 65535),
        stance: 1,
        flags: FLAGS.grounded | FLAGS.sprinting | FLAGS.ads | FLAGS.reloading | FLAGS.pushing,
        weapon: 2,
        health: 62,
        shots: 0,
        generation: 1,
        eye: Math.round(1.37 * 128),
        empty: true,
        hips: hipsU16({ facing: -0.7, step: 1, ticks: 3 }),
      },
    ]);
    expect({ ...r, shots: 0 }).toEqual(o.seats.get(1)!.records[0]);
    expect(r.shots).toBe(7);
  });

  it("carries the swim posture and pitch: none climbing, no pitch with the posture rounded away", () => {
    const h = new OwnHistory();
    h.take(1, block(1, { "mv.swim_flat": 0.6, "mv.swim_pitch": -0.4 }), true);
    h.take(2, block(2, { "mv.swim_flat": 0.001, "mv.swim_pitch": -0.4 }), true);
    h.take(3, block(3, { "mv.swim_flat": 0.6, "mv.swim_pitch": -0.4, "mv.traverse": 1 }), true);
    const pitch = Math.round((0.4 / SWIM_PITCH_MAX) * 127);
    expect(h.records[0].swim).toBeCloseTo(153 / 255, 12);
    expect(h.records[0].swimPitch).toBeCloseTo((-pitch / 127) * SWIM_PITCH_MAX, 12);
    expect(h.records.slice(1).map((r) => [r.swim, r.swimPitch])).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it("takes dead blocks flagged dead, so a replay draws the body as the server had it; a Back drops the old life once the new place is taken", () => {
    const h = new OwnHistory();
    fill(h, 100, 200, (t) => ({ dead: t > 180 ? 1 : 0, "mv.y": t > 180 ? 0.5 - 0.01 * (t - 180) : 0.5 }));
    expect(h.records.at(-1)!.tick).toBe(200);
    expect(h.records.map((r) => r.flags & FLAGS.dead).lastIndexOf(0), "living to 180").toBe(80);
    const fell = replayPose(h.records, 195)!;
    expect(fell.pos[1]).toBeCloseTo(0.35, 4);
    expect(fell.flags & FLAGS.dead).toBe(FLAGS.dead);
    h.placed(260);
    fill(h, 201, 258, () => ({ dead: 1 }));
    expect(h.records.at(-1)!.tick).toBe(258);
    fill(h, 259, 262);
    expect(h.records.map((r) => r.tick)).toEqual([259, 260, 261, 262]);
    // A replay of a later death that reaches back before the new life does not draw the old one there.
    expect(replayPose(h.records, 250)!.flags & FLAGS.dead).toBe(FLAGS.dead);
    // A rejoin or a new session starts with none.
    expect(new OwnHistory().records).toEqual([]);
  });

  it("a climb is begun on its first tick, ended on the first tick without it", () => {
    const h = new OwnHistory();
    const climb = (t: number): Record<string, number> =>
      t >= 10 && t < 30
        ? { "mv.traverse": 1, "mv.traverse.kind": 2, "mv.traverse.t": (t - 10 + 1) / TICK_RATE, "mv.traverse.dz": -1 }
        : {};
    fill(h, 0, 20, climb);
    expect(
      h.records
        .filter((r) => r.climb)
        .every((r) => r.climb!.begin === 10 && r.climb!.end === 21 && r.climb!.kind === 2),
    ).toBe(true);
    fill(h, 21, 40, climb);
    const run = h.records.filter((r) => r.climb);
    expect(run.map((r) => r.tick)).toEqual(Array.from({ length: 20 }, (_, i) => 10 + i));
    expect(run.every((r) => r.climb!.begin === 10 && r.climb!.end === 30)).toBe(true);
    expect(run[0].climb!.heading).toBeCloseTo(0, 3);
  });
});

describe("where the fatal shot is marked on the victim", () => {
  // An upright body 6 m ahead: a spine from hips to head, two legs.
  const body = {
    chains: [
      {
        joints: [
          [0, 0.95, -6],
          [0, 1.35, -6],
          [0, 1.65, -6],
        ],
        r: 0.15,
      },
      {
        joints: [
          [0.1, 0.95, -6],
          [0.1, 0.05, -6],
        ],
        r: 0.07,
      },
      {
        joints: [
          [-0.1, 0.95, -6],
          [-0.1, 0.05, -6],
        ],
        r: 0.07,
      },
    ],
    chest: [0, 1.35, -6],
  };
  it("a line through the chest: where it enters, on the near side", () => {
    const at = fatalMark([0, 1.3, 0], [0, 0, -1], body);
    expect(at[0]).toBeCloseTo(0, 6);
    expect(at[1]).toBeCloseTo(1.3, 6);
    expect(at[2]).toBeCloseTo(-6 + 0.15, 6);
  });
  it("a line passing beside or over the body, as the server judged against an older or other shape: the body's nearest point, on its surface", () => {
    const side = fatalMark([0.4, 1.2, 0], [0, 0, -1], body);
    expect(side).toEqual([expect.closeTo(0.15, 6), expect.closeTo(1.2, 6), expect.closeTo(-6, 6)]);
    const over = fatalMark([0, 1.9, 0], [0, 0, -1], body);
    expect(over[1]).toBeCloseTo(1.65 + 0.15, 6);
  });
  it("on a body that moves while the round flies: marked where the body is when it gets there", () => {
    // Stepped 0.3 m right: the line through x 0.3 meets its chest, not the old body's side.
    const at = fatalMark([0.3, 1.3, 0], [0, 0, -1], body, [0.3, 0, 0]);
    expect(at).toEqual([expect.closeTo(0.3, 6), expect.closeTo(1.3, 6), expect.closeTo(-6 + 0.15, 6)]);
  });
  it("a lying body is met along its length, not as an upright one", () => {
    const lying = {
      chains: [
        {
          joints: [
            [0, 0.15, -5],
            [0, 0.15, -6],
            [0, 0.15, -7],
          ],
          r: 0.15,
        },
      ],
      chest: [0, 0.15, -6],
    };
    const d = Math.hypot(1.45, 6),
      at = fatalMark([0, 1.6, 0], [0, -1.45 / d, -6 / d], lying);
    expect(at[1]).toBeGreaterThan(0.15);
    expect(at[1]).toBeLessThan(0.31);
    expect(at[2]).toBeLessThan(-5.5);
  });
  it("a line nowhere near the body: the chest, on the side toward the shooter", () => {
    const at = fatalMark([0, 1.35, 0], [1, 0, 0], body);
    expect(at).toEqual([expect.closeTo(0, 6), expect.closeTo(1.35, 6), expect.closeTo(-6 + 0.15, 6)]);
  });
});

describe("KillerGun", () => {
  const pose = (o: Partial<Pose> = {}): Pose => ({
    pos: [0, 0, 0],
    vel: [0, 0, 0],
    yaw: 0,
    pitch: 0,
    stance: 0,
    flags: FLAGS.grounded,
    weapon: 2,
    shots: 10,
    lean: 0,
    eye: 1.6,
    swim: 0,
    swimPitch: 0,
    climb: null,
    ...o,
  });
  const reload = (w: number) => (w === 2 ? 2 : 1);
  const ease: AimEase = (ads, to, dt) => Math.max(0, Math.min(1, ads + (Number(to) > 0 ? dt : -dt) / 0.25));

  it("takes no turn from a non-finite aim and keeps none, so one bad value cannot sway the gun for good", () => {
    const g = new KillerGun();
    g.step(pose({ yaw: 0.1, pitch: 0.05 }), 1 / 60, reload, ease);
    const bad = g.step(pose({ yaw: NaN, pitch: NaN }), 1 / 60, reload, ease);
    expect([bad.turnX, bad.turnY]).toEqual([0, 0]);
    const next = g.step(pose({ yaw: 0.2, pitch: 0.05 }), 1 / 60, reload, ease);
    expect(next.turnX).toBeCloseTo(0.1, 9);
    expect(next.turnY).toBeCloseTo(0, 9);
    const first = new KillerGun();
    first.step(pose({ yaw: NaN }), 1 / 60, reload, ease);
    expect(Number.isFinite(first.step(pose({ yaw: 0.3 }), 1 / 60, reload, ease).turnX), "after a bad first frame").toBe(
      true,
    );
  });

  it("the player's own history says empty while a reload runs on an empty magazine, and only then", () => {
    const h = new OwnHistory(),
      b = new Float64Array(PLAYER_LEN),
      at = (n: string) => layout.names.split(",").indexOf(n);
    b[at("gun.reloading")] = 1;
    b[at("gun.ammo")] = 0;
    h.take(1, b, false);
    b[at("gun.ammo")] = 4;
    h.take(2, b, false);
    expect(h.records.map((r) => !!(r.flags & FLAGS.empty))).toEqual([true, false]);
  });

  it("counts the shots fired since the last frame", () => {
    const g = new KillerGun();
    g.step(pose({ shots: 10 }), 1 / 60, reload, ease);
    expect(g.step(pose({ shots: 12 }), 1 / 60, reload, ease).shots).toBe(2);
    expect(g.step(pose({ shots: 12 }), 1 / 60, reload, ease).shots).toBe(0);
  });

  it("times a reload from its first frame at the weapon reload time, ended by the record", () => {
    const g = new KillerGun();
    expect(g.step(pose({ flags: FLAGS.reloading }), 0.5, reload, ease).reload).toBe(0);
    expect(g.step(pose({ flags: FLAGS.reloading }), 0.5, reload, ease).reload).toBeCloseTo(0.25, 6);
    expect(g.step(pose({ flags: FLAGS.reloading }), 2, reload, ease).reload).toBe(1);
    expect(g.step(pose(), 0.5, reload, ease).reload).toBe(-1);
  });

  it("lowers for a sprint over the raise time and gives the turn since the last frame, the short way", () => {
    const g = new KillerGun();
    g.step(pose({ yaw: Math.PI - 0.05 }), 1 / 60, reload, ease);
    const s = g.step(
      pose({ flags: FLAGS.sprinting, yaw: -Math.PI + 0.05, pitch: 0.1, vel: [3, 0, 4] }),
      0.1,
      reload,
      ease,
    );
    expect(s.lowered).toBeCloseTo(0.4, 6);
    expect(s.turnX).toBeCloseTo(0.1, 6);
    expect(s.turnY).toBeCloseTo(0.1, 6);
    expect(s.speed).toBeCloseTo(5, 6);
  });
});

describe("the death cam's aim", () => {
  // Pixels to a radian on a screen magnified enough for a small jerk to count.
  const PX = 7269,
    JERK_PX = 0.5;
  // A turn gathering speed smoothly to 60 degrees a second over half a second, from just short of the wrap, as the
  // killer's eye had it; each record rounded as the snapshot carries it.
  const W = Math.PI / 3,
    RAMP = 0.5,
    T0 = 1000;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const turned = (tick: number) => {
    const s = (tick - T0) / TICK_RATE,
      u = clamp01(s / RAMP);
    return 3 + W * (s < RAMP ? RAMP * (u ** 3 - u ** 4 / 2) : RAMP / 2 + (s - RAMP));
  };
  const raised = (tick: number) => 0.05 + (0.3 * (turned(tick) - 3)) / 10;
  const rec = (tick: number, flags = 0) =>
    recordOf(
      { ...other(3, 0), yaw: yawU16(turned(tick)), pitch: pitchU16(raised(tick)), flags: FLAGS.grounded | flags },
      tick,
    );
  const history = (every: number, to = T0 + 64, skip: number[] = []) => {
    const h: OtherRecord[] = [];
    for (let t = T0; t <= to; t += every) if (!skip.includes(t)) h.push(rec(t));
    return h;
  };
  /** The largest jerk (px) the replay adds to the killer's own turn, frame to frame at 60 a second over ticks [a, b]. */
  const jerk = (h: readonly OtherRecord[], a: number, b: number) => {
    const err: [number, number][] = [];
    for (let t = a; t <= b; t += TICK_RATE / 60) {
      const s = replayAim(h, t)!;
      err.push([wrapAngle(s.yaw - turned(t)), s.pitch - raised(t)]);
    }
    let most = 0;
    for (let i = 1; i + 1 < err.length; i++)
      for (const c of [0, 1]) most = Math.max(most, Math.abs(err[i + 1][c] - 2 * err[i][c] + err[i - 1][c]) * PX);
    return most;
  };

  it("turns with no jolt at the records, a record every 2 ticks and every 4", () => {
    for (const every of [SNAPSHOT_EVERY, 2 * SNAPSHOT_EVERY])
      expect.soft(jerk(history(every), T0 + 8, T0 + 56), `every ${every} ticks`).toBeLessThan(JERK_PX);
  });

  /** The most (px a frame at 60 a second) the turning speed steps at any record with a joined span either side. */
  const steps = (h: readonly OtherRecord[], placed: number[] = []) => {
    let most = 0;
    const e = 1e-4,
      yd = (x: number, y: number) => wrapAngle(y - x),
      pd = (x: number, y: number) => y - x;
    for (let i = 1; i + 1 < h.length; i++) {
      if (placed.some((p) => p - 1 > h[i - 1].tick && p - 1 <= h[i + 1].tick)) continue;
      const r = h[i].tick,
        l = replayAim(h, r - e, placed)!,
        m = replayAim(h, r, placed)!,
        n = replayAim(h, r + e, placed)!;
      for (const [k, d] of [
        ["yaw", yd],
        ["pitch", pd],
      ] as const)
        most = Math.max(most, (Math.abs(d(m[k], n[k]) - d(l[k], m[k])) / e) * (TICK_RATE / 60) * PX);
    }
    return most;
  };

  it("changes turning speed at no record: none at the second from the start, the end or a placing, mid-turn", () => {
    const h = history(SNAPSHOT_EVERY, T0 + 26).filter((r) => r.tick >= T0 + 6);
    expect.soft(steps(h), "from the start and to the end").toBeLessThan(0.01);
    expect.soft(steps(h, [h[5].tick + 1]), "about a placing").toBeLessThan(0.01);
    expect
      .soft(steps(history(2 * SNAPSHOT_EVERY, T0 + 40).filter((r) => r.tick >= T0 + 8)), "a record every 4 ticks")
      .toBeLessThan(0.01);
  });

  it("near a run's start (a history begun inside the replay's window, a placing) the end waits for every record the curve reads", () => {
    for (const [first, placing] of [
      [396, null],
      [200, 398],
    ] as const) {
      const o = new Others(),
        yaw = (t: number) => 1e-3 * (t - 300) ** 2;
      const add = (t: number) => o.apply(t, [{ ...other(3, 0.1 * t), yaw: yawU16(yaw(t)) }]);
      for (let t = first; t <= 402; t += SNAPSHOT_EVERY) {
        add(t);
        if (t === (placing ?? -1) - 2) o.placedAt(3, placing!);
      }
      const cam = deathCamStep(null, 3, 7, o.seats, 401, 0)!,
        p = o.seats.get(3)!,
        aim = (u: number) => replayAim(heldOf(cam, p).history, u, heldOf(cam, p).placed)!.yaw;
      let most = 0;
      for (let t = 404; t <= 401 + AFTER_S * TICK_RATE + 8; t += SNAPSHOT_EVERY) {
        const was: number[] = [];
        for (let u = cam.from; u <= cam.end; u += 0.25) was.push(aim(u));
        add(t);
        deathCamStep(cam, 3, 7, o.seats, 401, 0);
        was.forEach((v, k) => {
          most = Math.max(most, Math.abs(wrapAngle(aim(cam.from + k * 0.25) - v)));
        });
      }
      expect.soft(cam.end, `from ${first}: the end reaches AFTER_S past the death`).toBe(401 + AFTER_S * TICK_RATE);
      expect.soft(most * PX, `from ${first}${placing ? ", placed" : ""}`).toBeLessThan(1e-6);
    }
  });

  it("moves no aim the replay can reach when a record arrives: the replay runs to one short of the newest held while more may come", () => {
    const o = new Others(),
      yaw = (t: number) => 1e-3 * (t - 300) ** 2;
    const add = (t: number) => o.apply(t, [{ ...other(3, 0.1 * t), yaw: yawU16(yaw(t)) }]);
    for (let t = 200; t <= 402; t += SNAPSHOT_EVERY) add(t);
    const cam = deathCamStep(null, 3, 7, o.seats, 401, 0)!,
      p = o.seats.get(3)!,
      aim = (u: number) => replayAim(heldOf(cam, p).history, u, heldOf(cam, p).placed)!.yaw;
    let most = 0,
      ran = 0;
    for (let t = 404; t <= 401 + AFTER_S * TICK_RATE + 8; t += SNAPSHOT_EVERY) {
      const was: number[] = [];
      for (let u = cam.from; u <= cam.end; u += 0.25) was.push(aim(u));
      add(t);
      deathCamStep(cam, 3, 7, o.seats, 401, 0);
      was.forEach((v, k) => {
        most = Math.max(most, Math.abs(wrapAngle(aim(cam.from + k * 0.25) - v)));
      });
      ran = Math.max(ran, cam.end);
    }
    expect(ran, "the end moved on to AFTER_S past the death").toBe(401 + AFTER_S * TICK_RATE);
    expect(most * PX).toBeLessThan(1e-6);
  });

  it("crosses the wrap the short way", () => {
    const h = history(SNAPSHOT_EVERY);
    for (let t = T0; t <= T0 + 64; t += 0.5)
      expect(Math.abs(wrapAngle(replayAim(h, t)!.yaw - turned(t)))).toBeLessThan(1e-3);
  });

  it("holds the first record before it and the last after it, and passes through every record", () => {
    const h = history(SNAPSHOT_EVERY);
    expect(replayAim(h, T0 - 5)).toEqual({ yaw: h[0].yaw, pitch: h[0].pitch });
    expect(replayAim(h, T0 + 80)).toEqual({ yaw: h.at(-1)!.yaw, pitch: h.at(-1)!.pitch });
    for (const r of h) {
      const a = replayAim(h, r.tick)!;
      expect(wrapAngle(a.yaw - r.yaw)).toBeCloseTo(0, 9);
      expect(a.pitch).toBeCloseTo(r.pitch, 9);
    }
    expect(jerk(h, T0, T0 + 64), "into the first record and out of the last").toBeLessThan(JERK_PX);
    expect(replayAim([], T0)).toBeNull();
    expect(replayAim([h[0]], T0 + 3)).toEqual({ yaw: h[0].yaw, pitch: h[0].pitch });
  });

  it("bends nothing across a missing record", () => {
    expect.soft(jerk(history(SNAPSHOT_EVERY, T0 + 64, [T0 + 30, T0 + 32]), T0 + 8, T0 + 56)).toBeLessThan(JERK_PX);
  });

  it("holds across a placing as the drawn body does, and takes no bend from a record across one", () => {
    const h = history(SNAPSHOT_EVERY);
    const placedAt = h[10].tick + 1;
    for (let t = h[9].tick; t < h[10].tick; t += 0.25)
      expect(replayAim(h, t, [placedAt])).toEqual({ yaw: h[9].yaw, pitch: h[9].pitch });
    const dead = h.map((r, i) => (i < 5 ? { ...r, yaw: 0, flags: r.flags | FLAGS.dead } : r));
    expect.soft(jerk(dead, h[5].tick, T0 + 56), "none from the dead record before").toBeLessThan(JERK_PX);
  });

  /** Records at T0 + each of `ticks` of the aim `yaw` (pitch following it), rounded as the snapshot carries them. */
  const along = (ticks: readonly number[], yaw: (dt: number) => number) =>
    ticks.map((dt) =>
      recordOf(
        { ...other(3, 0), yaw: yawU16(yaw(dt)), pitch: pitchU16(0.05 + yaw(dt) / 2), flags: FLAGS.grounded },
        T0 + dt,
      ),
    );
  /** The most (px) the aim strays in any span between two records, in steps of a 20th of a tick: outside the two records'
   *  values, or back against the way they go. */
  const strays = (h: readonly OtherRecord[]) => {
    let most = 0;
    for (let i = 0; i + 1 < h.length; i++) {
      const a = h[i],
        b = h[i + 1];
      for (const yawSide of [true, false]) {
        const at = (x: { yaw: number; pitch: number }) => (yawSide ? wrapAngle(x.yaw - a.yaw) : x.pitch - a.pitch),
          d = at(b);
        let was = 0;
        for (let n = 0; n <= 20; n++) {
          const v = at(replayAim(h, a.tick + ((b.tick - a.tick) * n) / 20)!);
          most = Math.max(most, (v - Math.max(0, d)) * PX, (Math.min(0, d) - v) * PX, -(v - was) * Math.sign(d) * PX);
          was = v;
        }
      }
    }
    return most;
  };
  const every2 = (to: number) => Array.from({ length: to / SNAPSHOT_EVERY + 1 }, (_, i) => i * SNAPSHOT_EVERY);
  const FLICK = (25 * Math.PI) / 180;

  it("never runs past a record or turns back against the records: a flick then hold, a track stopped dead, a reversal", () => {
    expect
      .soft(strays(along(every2(40), (dt) => (dt < 20 ? 0 : FLICK))), "a 25 degree flick, then held")
      .toBeLessThan(1e-6);
    expect
      .soft(strays(along(every2(40), (dt) => (0.2 * Math.min(dt, 20)) / TICK_RATE)), "a slow track stopped dead")
      .toBeLessThan(1e-6);
    expect.soft(strays(along(every2(40), (dt) => 0.3 * (1 - Math.abs(dt - 20) / 20))), "a reversal").toBeLessThan(1e-6);
    expect
      .soft(strays(along(every2(40), (dt) => 0.3 * (1 - Math.abs(dt - 21) / 20))), "a reversal between records")
      .toBeLessThan(1e-6);
  });

  it("never runs past a record on uneven ticks, nor beside a death and a return within the replay: a stop, a reversal, a flick", () => {
    const uneven = [0, 2, 4, 5, 8, 14, 15, 16, 19, 20, 22, 23, 27, 30, 34, 36, 40];
    const died = (h: OtherRecord[]) =>
      h.map((r) => (r.tick >= T0 + 8 && r.tick <= T0 + 16 ? { ...r, flags: r.flags | FLAGS.dead } : r));
    const moves: [string, (dt: number) => number][] = [
      ["a track stopped dead", (dt) => (0.2 * Math.min(dt, 20)) / TICK_RATE],
      ["a reversal", (dt) => 0.3 * (1 - Math.abs(dt - 21) / 20)],
      ["a flick", (dt) => (dt < 19 ? 0 : FLICK)],
    ];
    for (const [name, yaw] of moves) {
      expect.soft(strays(along(uneven, yaw)), `${name}, uneven ticks`).toBeLessThan(1e-6);
      expect.soft(strays(died(along(every2(40), yaw))), `${name}, dead from 8 to 16`).toBeLessThan(1e-6);
      expect.soft(strays(died(along(uneven, yaw))), `${name}, uneven and dead from 8 to 16`).toBeLessThan(1e-6);
    }
  });

  it("stays bounded across a long gap in the records (16 snapshots without the player)", () => {
    // A flick, then 34 ticks unheard, then a slow track.
    const flicked = along([0, 2, 4, 6, 40, 42, 44], (dt) => (dt < 5 ? 0 : 0.3 + 0.002 * dt));
    expect.soft(strays(flicked), "a flick, then a 34 tick gap").toBeLessThan(1e-6);
    // The smooth turn, its records uneven: within 2 px of the straight lines' miss in every span (they are exact
    // for the steady turn after 42) and far nearer across the gap while it gathers speed (100 px to 559), so a long span
    // is curved like any other.
    const ticks = [0, 2, 4, 36, 38, 40, 42, 76],
      h = ticks.map((dt) => rec(T0 + dt));
    expect.soft(strays(h), "records at 0, 2, 4, 36, 38, 40, 42, 76").toBeLessThan(1e-6);
    for (let i = 0; i + 1 < h.length; i++) {
      let curve = 0,
        line = 0;
      for (let t = h[i].tick; t <= h[i + 1].tick; t += 0.25) {
        const s = (t - h[i].tick) / (h[i + 1].tick - h[i].tick);
        curve = Math.max(curve, Math.abs(wrapAngle(replayAim(h, t)!.yaw - turned(t))));
        line = Math.max(line, Math.abs(wrapAngle(h[i].yaw + wrapAngle(h[i + 1].yaw - h[i].yaw) * s - turned(t))));
      }
      expect
        .soft(
          curve * PX,
          `ticks ${ticks[i]} to ${ticks[i + 1]}: the curve's miss against the straight line's ${(line * PX).toFixed(1)} px`,
        )
        .toBeLessThanOrEqual(line * PX + 2);
      if (ticks[i] === 4) expect.soft(curve, "across the gap as the turn gathers speed").toBeLessThan(line / 4);
    }
  });

  it("takes no bend from a record past the killer's death, and draws the span into it straight as the body does", () => {
    const h = history(SNAPSHOT_EVERY),
      dies = 20;
    const died = h.map((r, i) =>
      i >= dies ? { ...r, yaw: wrapAngle(r.yaw + 2), pitch: -0.4, flags: r.flags | FLAGS.dead } : r,
    );
    for (let t = h[0].tick; t <= h[dies - 1].tick; t += 0.25)
      expect(replayAim(died, t)).toEqual(replayAim(h.slice(0, dies), t));
    for (let t = h[dies - 1].tick; t <= h[dies].tick; t += 0.25) {
      const a = replayAim(died, t)!,
        p = poseAt(died, t)!;
      expect(wrapAngle(a.yaw - p.yaw)).toBeCloseTo(0, 9);
      expect(a.pitch).toBeCloseTo(p.pitch, 9);
    }
  });

  it("is never NaN for a killer who died and came back within the replay: dead 10 to 18, alive from 20, placed at 21", () => {
    const placed = [T0 + 21];
    const h = Array.from({ length: 21 }, (_, i) => rec(T0 + 2 * i, i >= 5 && i <= 9 ? FLAGS.dead : 0));
    for (let t = T0; t <= T0 + 40; t += 0.25) {
      const a = replayAim(h, t, placed)!;
      expect(Number.isFinite(a.yaw) && Number.isFinite(a.pitch), `at ${t - T0}`).toBe(true);
      // A span with a dead end, or set down afresh, holds its first or draws straight between its two.
      const i = Math.min(h.length - 2, Math.floor((t - T0) / 2)),
        x = h[i],
        y = h[i + 1];
      if (!((x.flags | y.flags) & FLAGS.dead) && !placedBetween(x, y, placed)) continue;
      const s = (t - x.tick) / (y.tick - x.tick),
        line = { yaw: wrapAngle(x.yaw + wrapAngle(y.yaw - x.yaw) * s), pitch: x.pitch + (y.pitch - x.pitch) * s };
      const on = (b: { yaw: number; pitch: number }) =>
        Math.abs(wrapAngle(a.yaw - b.yaw)) < 1e-9 && Math.abs(a.pitch - b.pitch) < 1e-9;
      expect(on(line) || on(x), `at ${t - T0}, held or straight`).toBe(true);
    }
  });
});
