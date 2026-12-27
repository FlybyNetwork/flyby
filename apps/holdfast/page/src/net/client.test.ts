// NetClient against a fake server on the real wasm rules, in fake time: every limit crossed (history, CATCHUP, RING,
// WINDOW), every correction reason made on purpose, and what the host gets wrong kept apart from what the link does.
import { describe, expect, it } from "vitest";
import { loadSim } from "../../rules/js/sim-wasm.ts";
import { buttons } from "../sim/input.ts";
import { ASK_BURST, ASK_RATE, CATCHUP, HIST, MATCH_EVENTS_KEPT, NetClient, type Link } from "./client.ts";
import layout from "../../rules/js/layout.json";
import * as P from "./protocol.ts";
import { Trigger, type Press } from "../play/controls.ts";
import { autoFires, gunBusy, pressKept } from "../play/playerSim.ts";
import { LIFE_SHOTS, ownRules } from "./rules.ts";
import { accounted, BLOCK_BURST, BLOCK_RATE, k, MS, oddTick, play, rig, SPAWN, wrong, type Rig } from "./testrig.ts";
/** The tick others were drawn at goes in steps of 1/256, so it is off by half of one at most. */
const DRAWN_OFF = 0.5 / 256;
/** Whether a block is asked for or waited for. */
const reconciling = (w: Rig) => !!(w.client["pending"] || w.client["awaiting"]);
describe("the trigger and the client together", () => {
  /** A page at `fps` whose fire goes through the real Trigger, others drawn 6.4 ticks behind on each frame; `sent`: what
   *  each tick's input claimed as drawn. */
  const armed = async (fps: number, seed = 3) => {
    const trigger = new Trigger(),
      sent = new Map<number, number>(),
      went: { tick: number; press: Press }[] = [];
    let screen = NaN,
      ahead = 0,
      c: NetClient | null = null;
    const w = await rig(
      (t, takes) => {
        const block = c!.own(),
          { fire, press } = trigger.next(false, {
            takes,
            kept: !!block && pressKept(block),
            auto: !!block && autoFires(block),
            busy: !!block && gunBusy(block),
          });
        if (press) went.push({ tick: t, press });
        return {
          stance: "stand",
          forward: 0,
          right: 0,
          yaw: press?.yaw ?? 0,
          pitch: 0,
          buttons: buttons({ fire }),
          seen: press ?? undefined,
        };
      },
      fps,
      {},
      () => 1,
      0,
      (o) => {
        const send = o.link.send.bind(o.link);
        o.link.send = (b) => {
          const m = P.decodeClient(b);
          if (m.kind === "inputs") m.inputs.forEach((e, i) => sent.set(P.inputTick(e), m.drawn[i]));
          send(b);
        };
        return (c = new NetClient({ ...o, drawn: () => screen }));
      },
    );
    w.frame = (t) => {
      screen = (t * P.TICK_RATE) / 1000 + ahead;
      w.client.advance(t);
    };
    const press = (yaw: number) => {
      const p = { yaw, pitch: 0, at: w.now, drawn: screen };
      trigger.press(false, p);
      return p;
    };
    w.run(2000);
    ahead = w.client.tick - 6.4 - (w.now * P.TICK_RATE) / 1000;
    w.run(200);
    return { w, sent, went, press };
  };

  it("at 240 frames a second a press claims what was on screen at the press, not at its input", async () => {
    const { w, sent, went, press } = await armed(240);
    let moved = 0;
    for (let i = 0; i < 40; i++) {
      const p = press(0.1),
        n = went.length;
      w.run(300 + 2 * (i % 9));
      expect(went.length).toBe(n + 1);
      expect(Math.abs(sent.get(went[n].tick)! - p.drawn)).toBeLessThanOrEqual(DRAWN_OFF);
      moved = Math.max(moved, Math.abs(sent.get(went[n].tick + 1)! - p.drawn));
    }
    expect(moved, "the screen moved on meanwhile").toBeGreaterThan(0.5);
  });
});

describe("NetClient on the fake server", () => {
  it("sends with each input the tick others were drawn at as it was made, in every repeat of it", async () => {
    let c: NetClient | null = null;
    const want = (t: number) => t - 3.37 - (t % 5) * 0.1,
      sent: P.ClientMsg[] = [];
    const w = await rig(
      play,
      60,
      {},
      () => 1,
      0,
      (o) => {
        const send = o.link.send.bind(o.link);
        o.link.send = (b) => {
          sent.push(P.decodeClient(b));
          send(b);
        };
        return (c = new NetClient({ ...o, drawn: () => c!.tick - 3.37 - (c!.tick % 5) * 0.1 }));
      },
    );
    w.run(2000);
    let n = 0;
    for (const m of sent)
      if (m.kind === "inputs")
        m.inputs.forEach((b, i) => {
          n++;
          expect(Math.abs(m.drawn[i] - want(P.inputTick(b)))).toBeLessThanOrEqual(DRAWN_OFF);
        });
    expect(n).toBeGreaterThan(200);
  });

  it("predicts a clean link with no correction, and every snapshot accounted", async () => {
    const w = await rig();
    w.run(5000);
    expect(k(w).compared).toBeGreaterThan(140);
    expect(k(w).matched).toBe(k(w).compared);
    expect(Object.values(k(w).corrections).every((v) => v === 0)).toBe(true);
    accounted(w);
  });

  it("a rescue told while the client is behind its tick is taken when the tick is stepped, none unexplained", async () => {
    const w = await rig();
    w.run(400);
    const at: [number, number, number] = [w.client.own()![0] + 2, w.client.own()![1], w.client.own()![2]];
    w.hidden = true;
    w.server.rescues.set(w.server.tick + 5, at);
    let behind = false;
    w.run(300, () => {
      behind ||= w.client.rescues === 0 && w.client.tick <= w.server.tick;
    });
    w.hidden = false;
    w.run(2000);
    expect([behind, k(w).corrections.unexplained, w.client.rescues]).toEqual([true, 0, 1]);
    accounted(w);
  });

  it("its own rescue is a match event, and the moment before its tick is not drawn blended with the one after", async () => {
    const { drawnAt } = await import("./view.ts");
    const w = await rig();
    w.run(400);
    const told = w.server.tick + 5;
    w.server.rescues.set(told, [w.client.own()![0] + 2, w.client.own()![1], w.client.own()![2]]);
    w.run(1000);
    expect(w.client.matchEvents.filter((e) => e.kind === "rescued").map((e) => e.tick)).toEqual([told + 1]);
    expect([w.client.wasRescued(told + 1), w.client.wasRescued(told)]).toEqual([true, false]);
    const before = w.client.predicted(told)!,
      after = w.client.predicted(told + 1)!;
    const c = {
      tick: told + 2,
      owedTicks: 0.5,
      phase: 0.5,
      predicted: (t: number) => (t === told ? before : t === told + 1 ? after : null),
      wasRescued: (t: number) => w.client.wasRescued(t),
    };
    expect(drawnAt(c, after).prev).toBe(after);
    expect(drawnAt({ ...c, wasRescued: () => false }, after).prev).toBe(before);
  });

  it("a placing or a rescue drawn is named on the pose, so a body's feet start afresh there", async () => {
    const { poseAt } = await import("./view.ts");
    const rec = (tick: number, x: number) => ({
      tick,
      pos: [x, 0, 0],
      yaw: 0,
      pitch: 0,
      stance: 0,
      flags: 1,
      weapon: 0,
      shots: 0,
      lean: 0,
      eye: 1.6,
      climb: null,
    });
    const rs = [rec(10, 0), rec(11, 5), rec(12, 5)] as unknown as Parameters<typeof poseAt>[0];
    // Stepped from the new place from tick 12: the record of tick 11 already shows it, and nothing before it is carried there.
    expect([poseAt(rs, 10.5, 1, [12])?.placed, poseAt(rs, 10.5, 1, [12])?.pos[0]]).toEqual([undefined, 0]);
    expect([poseAt(rs, 11.5, 1, [12])?.placed, poseAt(rs, 11.5, 1, [12])?.pos[0]]).toEqual([12, 5]);
  });

  it("another player put somewhere is shown as placed there at its tick", async () => {
    const w = await rig();
    w.server.others = () => [
      {
        seat: 3,
        generation: 1,
        flags: 0,
        pos: [5, 0, 5],
        yaw: 0,
        pitch: 0,
        stance: 0,
        weapon: 0,
        health: 100,
        shots: 0,
        eye: 0,
      },
    ];
    w.run(200);
    const t = w.server.tick;
    w.link.onmessage?.(P.encodeServer({ kind: "rescued", seat: 3, tick: t, mv: [...SPAWN.subarray(0, P.MOVE_LEN)] }));
    expect(w.client.others.seats.get(3)?.placed).toEqual([t]);
    expect(w.client.rescues).toBe(0);
  });

  describe("a hit taken", () => {
    const names = layout.names.split(","),
      HEALTH = names.indexOf("health"),
      ARMOR = names.indexOf("armor"),
      DEAD = names.indexOf("dead");
    const hit = (d: number) => (b: Float64Array) => {
      const soaked = Math.min(b[ARMOR], d);
      b[ARMOR] -= soaked;
      b[HEALTH] = Math.max(0, b[HEALTH] - (d - soaked));
      if (b[HEALTH] === 0) b[DEAD] = 1;
    };
    const vitals = (b: Float64Array) => [b[HEALTH], b[ARMOR], b[DEAD]];
    /** Until the server is past `tick` and its messages of then are in. */
    const past = (w: Rig, tick: number) => {
      while (w.server.tick <= tick) w.run(2);
      w.run(60);
    };

    it("of eight quick ones, the first two on the armour, each shows as its message comes, the armour spent on the way, and the death ends the shooting", async () => {
      const w = await rig();
      w.run(1500);
      w.server.changes.set(w.server.tick + 5, (b) => {
        b[ARMOR] = 20;
      });
      w.run(1500);
      const from = w.server.tick + 10,
        asked = k(w).blockRequests,
        moved = k(w).corrections.match;
      for (let i = 0; i < 8; i++) {
        w.server.hurts.set(from + i * 5, hit(i < 2 ? 12 : 16));
        past(w, from + i * 5);
        const left = Math.max(0, i < 2 ? 120 - 12 * (i + 1) : 96 - 16 * (i - 1));
        expect(vitals(w.client.own()!), `hit ${i + 1}`).toEqual([
          Math.min(100, left),
          Math.max(0, left - 100),
          +(left === 0),
        ]);
      }
      expect(k(w).blockRequests - asked, "blocks asked for").toBe(0);
      expect(k(w).corrections.match - moved, "corrections").toBe(0);
      expect(k(w).corrections.unexplained).toBe(0);
      accounted(w);
    });

    it("with the asks used up, is still shown at once, the death with it", async () => {
      const w = await rig();
      w.run(1000);
      w.client["asks"] = 0;
      w.client["askedAt"] = w.now;
      const t = w.server.tick + 5;
      w.server.hurts.set(t, hit(50));
      w.server.hurts.set(t + 4, hit(110));
      past(w, t + 4);
      expect(vitals(w.client.own()!)).toEqual([0, 0, 1]);
      expect(w.client["asks"], "the block sent at the death is paid for").toBeLessThan(0.1);
      expect(k(w).corrections.unexplained).toBe(0);
    });

    it("never puts an older health over a newer: not said late, twice, over a loaded block, or past a comeback", async () => {
      const w = await rig();
      w.run(1000);
      const t = w.server.tick + 5,
        said: Uint8Array[] = [],
        keep = w.server["send"];
      w.server["send"] = (b) => {
        if (b[0] === P.KIND.damaged) said.push(b);
        else keep(b);
      };
      w.server.hurts.set(t, hit(90));
      w.server.hurts.set(t + 3, hit(20));
      while (w.server.tick <= t + 3) w.run(2);
      for (const b of [said[1], said[0], said[1]]) {
        w.link.onmessage!(b);
        expect(w.client.own()![HEALTH]).toBe(50);
      }
      w.run(500);
      expect(w.client.own()![HEALTH], "agreed by the snapshots").toBe(50);
      const u = w.server.tick + 5;
      w.server.changes.set(u, (b) => {
        const shots = b[LIFE_SHOTS];
        b.set(SPAWN);
        b[LIFE_SHOTS] = shots;
      });
      w.run(1500);
      expect(w.client.own()![HEALTH], "after the comeback").toBe(100);
      for (const b of said) w.link.onmessage!(b);
      expect(w.client.own()![HEALTH], "the old hits said again").toBe(100);
      expect(k(w).corrections.unexplained).toBe(0);
    });

    const CARRIER = names.indexOf("carrier");
    /** The server's block after its own rules took `d` from it. */
    const struck = (w: Rig, d: number) => (b: Float64Array) => {
      w.server.rules.load(b);
      w.server.sim.hf_pl_hit(0, d);
      b.set(w.server.rules.save());
    };

    it.each([15, 25, 50, 80])("in the first ticks of a new life never stops the page, %i ms one way", async (delay) => {
      const w = await rig();
      w.up.delay = w.down.delay = delay;
      w.run(2000);
      const t = w.server.tick + 5;
      w.server.hurts.set(t, hit(200));
      w.server.changes.set(t + 40, (b) => b.set(SPAWN));
      w.server.hurts.set(t + 42, struck(w, 20));
      while (w.server.tick <= t + 42) w.run(2);
      w.run(1500);
      expect(w.client.state).toBe("playing");
      expect([...vitals(w.client.own()!), w.client.own()![CARRIER]]).toEqual([100, 40, 0, 3]);
      expect(k(w).corrections.unexplained).toBe(0);
    });

    it("a Block nobody asked for costs one ask of those the idle time has given back, a stale one too", async () => {
      const w = await rig();
      w.run(1000);
      const block = (tick: number) =>
        w.link.onmessage!(P.encodeServer({ kind: "block", tick, block: w.server.kept(w.server.tick - 1)! }));
      for (const tick of [w.server.tick - 1, 1]) {
        w.client["asks"] = 0;
        w.client["askedAt"] = w.now - 60_000;
        block(tick);
        expect(w.client["asks"], `the block of ${tick}`).toBe(ASK_BURST - 1);
      }
    });

    /** What the page counts it may still ask for, and what the server would still send, both as of now. */
    const counts = (w: Rig) => {
      w.client["refillAsks"](w.now);
      return [
        w.client["asks"],
        Math.min(BLOCK_BURST, w.server["tokens"] + ((w.now - w.server["refilled"]) * BLOCK_RATE) / 1000),
      ];
    };
    const agree = (w: Rig, when: string) => {
      const [page, server] = counts(w);
      expect(Math.abs(page - server), `${when}: page ${page}, server ${server}`).toBeLessThan(0.25);
    };

    it("with a restart between an ask and its Block is charged once for each Block", async () => {
      const w = await rig();
      w.up.delay = w.down.delay = 40;
      w.run(3000);
      const asked = k(w).blockRequests,
        blocks = k(w).blocks;
      w.server.changes.set(w.server.tick + 5, (b) => {
        b[HEALTH] = 77;
      });
      while (k(w).blockRequests === asked) w.run(2);
      w.client["resync"]("resync");
      w.run(400);
      expect(k(w).blocks - blocks).toBe(2);
      agree(w, "after the restart");
    });

    it("with an ask or a Block lost counts as the server does again, and never asks past the rate meanwhile", async () => {
      const w = await rig();
      w.run(3000);
      const asked = k(w).blockRequests,
        t0 = w.now;
      w.server.redirect = (tick) => ({ tick, after: Infinity });
      while (w.now - t0 < 6000) {
        w.down.push(w.now, wrong(oddTick(w)));
        w.run(60);
      }
      const sent = k(w).blockRequests - asked;
      expect(sent).toBeGreaterThan(ASK_BURST);
      expect(sent).toBeLessThanOrEqual(ASK_BURST + 6 * ASK_RATE);
      w.server.redirect = null;
      w.run(2500);
      agree(w, "after the asks lost");
      const heard = w.link.onmessage!;
      let lost = 0;
      w.link.onmessage = (b) => {
        if (b[0] === P.KIND.block) lost++;
        else heard(b);
      };
      w.server.hurts.set(w.server.tick + 5, hit(200));
      w.run(200);
      expect(lost).toBeGreaterThan(0);
      w.link.onmessage = heard;
      w.run(4000);
      agree(w, "after a Block lost");
      for (let i = 0; i < 3; i++) {
        w.server["pushed"] = true;
        w.run(60);
        agree(w, `unasked Block ${i + 1}`);
      }
    });

    it("Blocks held by a stalled stream and handed over together leave a change no message tells at most one ask's wait", async () => {
      const w = await rig();
      w.run(3000);
      const block = (tick: number) =>
        w.link.onmessage!(P.encodeServer({ kind: "block", tick, block: w.server.kept(w.server.tick - 1)! }));
      for (let i = 0; i < 2 * ASK_BURST; i++) block(1);
      w.server.changes.set(w.server.tick + 1, (b) => {
        b[HEALTH] = 77;
      });
      const t0 = w.now;
      while (w.client.own()![HEALTH] !== 77 && w.now - t0 < 5000) w.run(2);
      expect(w.now - t0, "ms until the change shows").toBeLessThan(1000 / ASK_RATE + 250);
    });

    it("a Block nobody asked for never moves the clock of a page behind it, an ask held for want of asks or not", async () => {
      for (const held of [false, true]) {
        const w = await rig();
        w.run(1000);
        const t = w.client.tick;
        if (held) w.client["pending"] = { tick: t - 2, reason: "match", at: -Infinity, complete: true };
        w.link.onmessage!(P.encodeServer({ kind: "block", tick: t + 3, block: w.server.kept(w.server.tick - 1)! }));
        expect(w.client.tick, `held ${held}`).toBe(t);
      }
    });
  });

  it("a hit taken and a comeback are counted as the match's corrections, none unexplained", async () => {
    const names = layout.names.split(",");
    const w = await rig();
    const t = w.server.tick + 10;
    w.server.changes.set(t, (b) => {
      b[names.indexOf("health")] -= 30;
    });
    w.server.changes.set(t + 200, (b) => {
      const shots = b[LIFE_SHOTS];
      b.set(SPAWN);
      b[LIFE_SHOTS] = shots;
      b[0] += 3;
    });
    w.run(6000);
    const c = k(w).corrections;
    expect([c.unexplained, c.match], JSON.stringify(c)).toEqual([0, 2]);
    accounted(w);
  });

  it("crosses RING and WINDOW in server stalls of 0.4, 0.8 and 1.2 s: the catch-up is rebuilt, no resync", async () => {
    const w = await rig();
    for (const ms of [400, 800, 1200]) {
      w.server.stalled = true;
      w.run(ms);
      w.server.stalled = false;
      w.run(2000);
    }
    const c = k(w).corrections;
    expect([c.unexplained, c.resync, c.skipped]).toEqual([0, 0, 0]);
    expect(reconciling(w)).toBe(false);
    expect(k(w).outcomes.match).toBeGreaterThan(0);
    accounted(w);
  });

  it.each([600, 900, 1200])(
    "a server stall of %i ms, under SKIP_LIMIT: caught up on held inputs, no correction, snapshots checked",
    async (ms) => {
      expect(HIST).toBeGreaterThanOrEqual(P.SKIP_LIMIT + P.WINDOW);
      const w = await rig();
      w.run(1000);
      w.server.stalled = true;
      w.run(ms);
      w.server.stalled = false;
      const compared = k(w).compared;
      w.run(2000);
      expect(k(w).corrections).toEqual({ join: 0, history: 0, skipped: 0, resync: 0, match: 0, unexplained: 0 });
      expect(k(w).compared - compared).toBeGreaterThan(50);
      expect(k(w).matched).toBe(k(w).compared);
      accounted(w);
    },
  );

  it("a resync whose block matches the prediction counts no correction; one that differs counts the same-tick distance", async () => {
    const w = await rig(play, 60, { delay: 10 });
    w.down.delay = 10;
    w.run(2000);
    w.client["resync"]("resync");
    w.run(1000);
    expect(k(w).corrections.resync).toBe(0);
    expect(k(w).correctionMetres.total).toBe(0);
    w.server.teleportAt = w.server.tick + 3;
    w.client["resync"]("resync");
    w.run(1000);
    const c = k(w).corrections;
    expect(c.resync + c.unexplained).toBe(1);
    expect(k(w).correctionMetres.last).toBeCloseTo(1, 6);
  });

  it("a 1.5 s hitch with a stepping cost: the budget stops stepping, the rest carries over, control back within 250 ms", async () => {
    const w = await rig(play, 60, {}, () => 1, 0.1);
    w.run(1000);
    w.hitch = true;
    w.run(1500);
    const t0 = w.client.tick;
    w.client.advance(w.now);
    const first = w.client.tick - t0;
    w.hitch = false;
    const end = w.now;
    let back = Infinity;
    w.run(500, () => {
      if (back === Infinity && w.client["acc"] < 2) back = w.now - end;
    });
    expect(first).toBeLessThan(40);
    expect(first).toBeGreaterThanOrEqual(16);
    expect(back).toBeLessThan(250);
    expect(k(w).corrections.unexplained + k(w).corrections.resync).toBe(0);
  });

  it("a Block from before the end of a Skipped is ignored and asked for again", async () => {
    const w = await rig();
    w.server.stalled = true;
    const from = w.server.tick,
      count = 10;
    w.down.push(w.now, P.encodeServer({ kind: "skipped", from, count }));
    w.down.push(w.now, P.encodeServer({ kind: "block", tick: from + count - 2, block: SPAWN }));
    w.run(20);
    const asked = k(w).blockRequests;
    expect(k(w).skips).toBe(1);
    expect(k(w).blocks).toBe(1);
    expect(reconciling(w)).toBe(true);
    expect(k(w).corrections.skipped).toBe(0);
    w.server.stalled = false;
    w.run(2000);
    expect(k(w).blockRequests).toBeGreaterThan(asked);
    expect(reconciling(w)).toBe(false);
    expect(k(w).corrections.unexplained).toBe(0);
  });

  it("a Block of tick - 1 becomes the live state: one correction of its distance", async () => {
    const w = await rig();
    w.run(1000);
    w.server.redirect = (asked) => ({ tick: asked, after: Infinity });
    w.down.push(w.now, wrong(oddTick(w)));
    w.run(20);
    expect(reconciling(w)).toBe(true);
    const B = w.client.tick - 1,
      block = w.client.predicted(B)!.slice();
    block[0] += 1;
    w.link.onmessage!(P.encodeServer({ kind: "block", tick: B, block }));
    expect(Array.from(w.client.own()!)).toEqual(Array.from(block));
    expect(k(w).corrections).toEqual({ join: 0, history: 0, skipped: 0, resync: 0, match: 0, unexplained: 1 });
    expect(k(w).correctionMetres.last).toBeCloseTo(1, 6);
  });

  it("a correction first counted as unexplained stays unexplained when the server changes the player before it is asked again", async () => {
    const names = layout.names.split(",");
    const w = await rig();
    w.run(1000);
    let hold = true;
    w.server.redirect = (asked) => (hold ? { tick: asked, after: Infinity } : null);
    // A true misprediction (the server moves the player, no match change), then a hit while the block is still owed.
    w.server.teleportAt = w.server.tick + 10;
    w.run(300);
    expect(reconciling(w)).toBe(true);
    w.server.changes.set(w.server.tick + 5, (b) => {
      b[names.indexOf("health")] -= 30;
    });
    w.run(1200);
    hold = false;
    w.run(2000);
    const c = k(w).corrections;
    expect([c.unexplained, c.match], JSON.stringify(c)).toEqual([1, 0]);
    expect(reconciling(w)).toBe(false);
  });

  it("a page that stood still past CATCHUP jumps to the clock's tick: the ticks it jumped over are skipped once, and what changed meanwhile is one correction", async () => {
    for (const metres of [0, 1]) {
      const w = await rig();
      w.run(1000);
      w.hitch = true;
      w.run(CATCHUP * MS + 1000);
      const b = w.server.rules.save();
      b[0] += metres;
      w.server.rules.load(b);
      w.hitch = false;
      w.run(3000);
      expect([k(w).jumped, k(w).skips]).toEqual([1, 1]);
      expect(k(w).corrections).toEqual({ join: 0, history: 0, skipped: metres, resync: 0, match: 0, unexplained: 0 });
      expect(k(w).correctionMetres.total).toBeCloseTo(metres, 6);
      expect(reconciling(w)).toBe(false);
      accounted(w);
    }
  });

  it("refuses a wasm instance that already holds players", async () => {
    const sim = await loadSim();
    sim.hf_world_test();
    ownRules(sim, 1);
    expect(() => ownRules(sim, 1)).toThrow(/instance of their own/);
  });

  it("crosses the history: snapshots held 13 s by the network make one resync, no throw", async () => {
    const w = await rig();
    w.down.hold = true;
    w.run(13000);
    w.down.hold = false;
    w.run(2000);
    expect(HIST * MS).toBeLessThan(13000);
    // Restarted from a block that matches the prediction: no correction.
    expect([k(w).blocks, k(w).corrections.resync]).toEqual([1, 0]);
    expect(k(w).corrections.unexplained).toBe(0);
    expect(reconciling(w)).toBe(false);
    accounted(w);
  });

  it("a pending block request is cleared by a later matching snapshot, whether sent unanswered or held by the budget", async () => {
    for (const budget of [false, true]) {
      const w = await rig();
      w.run(1000);
      w.server.redirect = (asked) => ({ tick: asked, after: Infinity });
      if (budget) {
        w.client["asks"] = 0;
        w.client["askedAt"] = w.now;
      }
      const asked = k(w).blockRequests;
      w.down.push(w.now, wrong(oddTick(w)));
      w.run(20);
      expect(reconciling(w), `budget ${budget}: right after the mismatch`).toBe(true);
      expect(k(w).blockRequests - asked, `budget ${budget}: requests sent`).toBe(budget ? 0 : 1);
      w.run(300);
      expect(reconciling(w), `budget ${budget}`).toBe(false);
      expect(Object.values(k(w).corrections).every((v) => v === 0)).toBe(true);
      expect(k(w).outcomes.match).toBeGreaterThan(0);
    }
  });

  it("a Block older than what is confirmed moves nothing back and counts no shot twice", async () => {
    const w = await rig();
    w.run(2000);
    w.server.redirect = (asked) => ({ tick: asked, after: Infinity });
    const conf = w.client["confirmedTo"],
      base = w.client["base"],
      old = conf - 60;
    w.down.push(w.now, wrong(oddTick(w)));
    w.down.push(w.now, P.encodeServer({ kind: "block", tick: old, block: w.server.kept(old)! }));
    w.run(20);
    expect(k(w).blocks).toBe(1);
    expect(w.client["confirmedTo"], "confirmed to").toBeGreaterThanOrEqual(conf);
    expect(w.client["base"], "base").toBeGreaterThanOrEqual(base);
    w.run(1000);
    const to = w.client["confirmedTo"],
      shots = [...w.server.fired].filter((t) => t <= to).length;
    expect(shots).toBeGreaterThan(3);
    expect(reconciling(w)).toBe(false);
  });

  it.each(["a Skipped", "a clock move back"])(
    "a true desync whose block is held back is still counted unexplained through %s",
    async (how) => {
      const w = await rig();
      w.run(1000);
      let held = false;
      w.server.redirect = (asked) => {
        if (held) return null;
        held = true;
        return { tick: asked, after: Infinity };
      };
      w.server.teleportAt = w.server.tick + 10;
      w.run(300);
      expect(held).toBe(true);
      // A Skipped of no ticks: the restart's path, without the stall a real one comes after.
      if (how === "a Skipped") w.link.onmessage!(P.encodeServer({ kind: "skipped", from: w.server.tick, count: 0 }));
      else w.client["resync"]("resync", w.client.tick - 10, false);
      w.run(1000);
      expect(k(w).corrections.unexplained).toBe(1);
      expect(k(w).corrections.skipped + k(w).corrections.resync).toBe(0);
      expect(reconciling(w)).toBe(false);
    },
  );

  it("a NaN from the host's sample() while a snapshot catches the client up is the host's: the link stays up", async () => {
    let boom = false;
    const w = await rig((t) => {
      if (boom) {
        boom = false;
        return { ...play(t), yaw: NaN };
      }
      return play(t);
    }, 60);
    boom = true;
    expect(() => w.link.onmessage!(wrong(w.client.tick + 1))).toThrow(RangeError);
    expect([w.client.state, w.client.error, w.client.closeCode]).toEqual(["playing", null, 0]);
    w.run(1500);
    expect(k(w).corrections.unexplained + k(w).corrections.resync).toBe(0);
  });

  it("a wasm instance that already holds players fails the Welcome as the host's error: closed normally, named", async () => {
    const sim = await loadSim();
    sim.hf_world_test();
    ownRules(sim, 1);
    let closed = -1;
    const link: Link = {
      send() {},
      close(c) {
        closed = c ?? -1;
      },
      onmessage: null,
      onclose: null,
    };
    const c = new NetClient({ sim, link, sample: play, now: () => 0 });
    const welcome = P.encodeServer({ kind: "welcome", seat: 0, tick: 1000, seed: 11, run: 7n, block: SPAWN });
    expect(() => link.onmessage!(welcome)).toThrow(/instance of their own/);
    expect([c.state, c.closeCode, closed]).toEqual(["closed", 1000, 1000]);
    expect(c.error).toMatch(/host's wasm instance/);
  });

  it("a bad server message closes the link with a local reason, never throws", async () => {
    const sim = await loadSim();
    let closed = -1;
    const link: Link = {
      send() {},
      close(code) {
        closed = code ?? 1000;
      },
      onmessage: null,
      onclose: null,
    };
    const client = new NetClient({ sim, link, sample: play, now: () => 0 });
    expect(() => link.onmessage!(Uint8Array.of(P.KIND.snapshot, 1, 2))).not.toThrow();
    expect([client.state, closed]).toEqual(["closed", P.CLOSE.BAD_MESSAGE]);
    expect(client.error).toMatch(/could not be handled/);
    link.onclose!(P.ABNORMAL);
    expect(client.closeCode, "its own reason stays").toBe(P.CLOSE.BAD_MESSAGE);
  });

  it("keeps the newest match state and the match events for a reader; an unknown kind is still refused", async () => {
    const sim = await loadSim();
    const link: Link = { send() {}, close() {}, onmessage: null, onclose: null };
    const client = new NetClient({ sim, link, sample: play, now: () => 0 });
    const score = (who: number, seat: number | null, kills: number, deaths: number, name: string): P.Score => ({
      bot: false,
      ping: null,
      finish: null,
      inPlay: false,
      team: null,
      number: null,
      assists: 0,
      who,
      seat,
      kills,
      deaths,
      name,
    });
    const state = (over: boolean, scores: P.Score[]): P.ServerMsg => ({
      kind: "matchState",
      killLimit: 20,
      matchNumber: 1,
      teams: null,
      over,
      ticksLeft: 600,
      scores,
    });
    const before = [score(1, 0, 0, 0, "Rusty Gull"), score(7, 1, 0, 0, "gone")],
      hit: P.ServerMsg = { kind: "hit", victim: 1, zone: "head", damage: 99.5, killed: true, fired: 4_000_000_123 },
      back: P.ServerMsg = { kind: "back", seat: 1, tick: 900, at: [1, 2, 3], yaw: 0 };
    const kill: P.ServerMsg = {
      kind: "kill",
      killer: 0,
      victim: 1,
      weapon: 2,
      fit: 0,
      head: true,
      fired: 0,
      shot: 0,
      ammo: 0,
      back: 224,
      tick: 0,
    };
    const damaged: P.ServerMsg = {
      kind: "damaged",
      attacker: 1,
      zone: "leg",
      damage: 10,
      from: 123,
      tick: 0,
      health: 90,
      armor: 0,
      carrier: 3,
      state: 0,
    };
    const last = state(true, [score(1, 0, 1, 0, "Rusty Gull"), score(7, null, 0, 1, "gone")]);
    for (const m of [state(false, before), hit, kill, damaged, back, last]) link.onmessage!(P.encodeServer(m));
    expect(client.state).not.toBe("closed");
    expect(client.matchState).toEqual(last);
    expect([client.scoreboard.heard, client.scoreboard.at(0)?.kills, client.scoreboard.at(1)]).toEqual([2, 1, null]);
    // The kill keeps the scores its seats had as it arrived: the list sent after it has the victim's seat empty.
    expect(client.matchEvents).toEqual([hit, { ...kill, by: before[0], of: before[1] }, damaged, back]);
    for (let i = 0; i < MATCH_EVENTS_KEPT + 10; i++)
      link.onmessage!(P.encodeServer({ kind: "back", seat: 2, tick: i, at: [0, 0, 0], yaw: 0 }));
    expect(client.matchEvents.length).toBe(MATCH_EVENTS_KEPT);
    expect(client.matchEvents.at(-1)).toMatchObject({ tick: MATCH_EVENTS_KEPT + 9 });
    expect(() => link.onmessage!(Uint8Array.of(0xfe))).not.toThrow();
    expect(client.state).toBe("closed");
    expect(client.error).toMatch(/could not be handled/);
  });

  it("a Block that moves the client forward marks Pongs in flight stale, as a clock resync does", async () => {
    const w = await rig();
    w.run(1000);
    w.server.redirect = (asked) => ({ tick: asked, after: Infinity });
    w.down.push(w.now, wrong(oddTick(w)));
    w.run(20);
    const moves = k(w).resyncs,
      id = w.client["pingId"] - 1,
      tick = w.client.tick,
      wall = w.server.wall(w.now);
    w.down.push(w.now, P.encodeServer({ kind: "block", tick: tick + 5, block: w.server.kept(w.server.tick - 1)! }));
    // Two Pongs of a Ping sent before the jump, each with a margin far outside WINDOW: fresh, they would move the clock.
    for (let i = 0; i < 2; i++)
      w.down.push(
        w.now,
        P.encodeServer({
          kind: "pong",
          id,
          clientTime: w.now + w.down.delay - k(w).rttMs,
          tick: wall,
          newest: wall - 100,
        }),
      );
    w.run(12);
    expect(w.client.tick).toBeGreaterThan(tick + 5);
    expect(k(w).resyncs, "clock moves").toBe(moves);
  });

  it("a clock move back runs on from the prediction held for the tick before it", async () => {
    const w = await rig();
    w.run(1000);
    const to = w.client.tick - 10,
      held = w.client.predicted(to - 1)!.slice();
    w.client["resync"]("resync", to, false);
    expect(Array.from(w.client.own()!)).toEqual(Array.from(held));
    w.run(1000);
    expect(k(w).corrections.unexplained).toBe(0);
    expect(reconciling(w)).toBe(false);
  });

  it("a clock move back to before the first tick runs on from the Welcome block", async () => {
    const w = await rig();
    expect(w.client["loaded"]).toBe(false);
    const to = w.client["firstTick"] - 5,
      metres = k(w).correctionMetres.max,
      sent = k(w).inputsSent;
    w.client["resync"]("resync", to, false);
    expect(Array.from(w.client.own()!)).toEqual(Array.from(w.client["welcomeBlock"]));
    for (let i = 0; i < 1000 && k(w).inputsSent === sent; i++) w.run(1);
    expect(k(w).correctionMetres.max).toBe(metres);
    w.run(1000);
    expect(k(w).inputsSent).toBeGreaterThan(sent + 50);
    expect(Object.values(k(w).corrections).every((v) => v === 0)).toBe(true);
    expect(reconciling(w)).toBe(false);
  });

  it("an input once made is never made again: after a clock move back each tick keeps the input first made for it", async () => {
    // A host whose input for a tick differs on every call, as a player's hands do between two frames.
    let calls = 0;
    const w = await rig((t) => ({ ...play(t), right: calls++ % 2 ? 1 : -1 }));
    w.run(1000);
    const top = w.client.tick,
      to = top - 10;
    const made = (t: number) => Array.from(w.client["mineAt"](t) ?? []);
    const first = Array.from({ length: top - to }, (_, i) => made(to + i));
    w.client["resync"]("resync", to, false);
    w.run(1000);
    expect(Array.from({ length: top - to }, (_, i) => made(to + i))).toEqual(first);
    expect(k(w).corrections.unexplained).toBe(0);
  });

  it("during a resync a Block older than its base leaves the request in flight its wait: not sent twice", async () => {
    const w = await rig();
    w.run(1000);
    w.server.redirect = (asked) => ({ tick: asked, after: Infinity });
    w.client["resync"]("resync");
    w.run(150);
    const asked = k(w).blockRequests,
      base = w.client["awaiting"]!.base;
    expect(asked).toBeGreaterThan(0);
    w.link.onmessage!(P.encodeServer({ kind: "block", tick: base - 10, block: w.server.kept(base - 10)! }));
    w.run(300);
    expect(k(w).blockRequests, "requests within 500 ms of the first").toBe(asked);
    w.run(400);
    expect(k(w).blockRequests).toBeGreaterThan(asked);
  });

  it("a throw from the host's onSnapshot is the host's: it propagates and the link stays up", async () => {
    const w = await rig();
    w.client["o"].onSnapshot = () => {
      throw new Error("host bug");
    };
    const T = w.server.tick + 1;
    expect(() =>
      w.link.onmessage!(P.encodeServer({ kind: "snapshot", tick: T, hash: 0, edited: 0, others: [] })),
    ).toThrow("host bug");
    expect(w.client.state).toBe("playing");
    expect(w.client.error).toBeNull();
  });
});
