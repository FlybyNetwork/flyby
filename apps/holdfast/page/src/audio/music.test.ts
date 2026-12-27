import { describe, expect, it } from "vitest";
import { menuLoop, Music, MUSIC_FILE, MUSIC_GAIN, stingOf, withSting } from "./music.ts";
import { OnlineCues } from "./cues.ts";
import { levels, limiterCurve } from "./mix.ts";
import { Sfx } from "./sfx.ts";
import { defaults, type Settings } from "../core/settings.ts";
import type { Score } from "../net/protocol.ts";
import { Scoreboard } from "../net/scoreboard.ts";

const score = (seat: number, kills: number) =>
  ({ who: seat, seat, name: `p${seat}`, kills, deaths: 0, ping: null }) as unknown as Score;
const board = (scores: Score[]) => Object.assign(new Scoreboard(), { scores });
const gone = (who: number, kills: number) => ({ ...score(who, kills), seat: null }) as unknown as Score;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the stingers at a match end", () => {
  it("the winner the match named wins and any other loses; nobody named, or not heard yet, is the plain end", () => {
    const told = (won: boolean | null, left: boolean) =>
      board([
        { ...gone(8, 9), won: left },
        { ...score(4, 6), won },
        { ...score(5, 2), won: won === null ? null : false },
      ]);
    expect([
      stingOf(told(false, true), 4),
      stingOf(told(false, false), 4),
      stingOf(told(null, false), 4),
      stingOf(told(true, false), 4),
      stingOf(told(true, false), 5),
      stingOf(told(true, false), 9),
    ]).toEqual(["lose", null, null, "win", "lose", null]);
  });

  it("turns the end of a match seen starting into the stinger, a match joined part-way into the plain end, and plays none on a lost link or in the break", () => {
    const b = board([{ ...score(1, 5), won: true } as Score]),
      f = { dead: false, nextMatch: null as number | null },
      cues = new OnlineCues();
    const step = (state: string, next: number | null) => {
      f.nextMatch = next;
      return withSting(cues.step(state, f), b, 1, cues.sawStart);
    };
    step("playing", null);
    step("playing", null);
    expect(step("playing", 9)).toEqual(["end"]);
    expect(step("playing", null)).toEqual(["start"]);
    expect(step("playing", 9)).toEqual(["win"]);
    expect(step("closed", null)).toEqual([]);
    const late = new OnlineCues(),
      g = { dead: false, nextMatch: 9 as number | null };
    for (const [state, next] of [
      ["hello", null],
      ["playing", 9],
      ["playing", 8],
    ] as const) {
      g.nextMatch = next;
      expect(withSting(late.step(state, g), b, 1, late.sawStart)).toEqual([]);
    }
    const mid = new OnlineCues(),
      h = { dead: false, nextMatch: null as number | null };
    for (const state of ["hello", "playing", "playing", "closed"])
      expect(withSting(mid.step(state, h), b, 1, mid.sawStart)).toEqual([]);
  });
});

describe("the music player", () => {
  const fakeCtx = () => {
    const started: { buffer: unknown; loop: boolean; gain: number; stopped: boolean }[] = [];
    const gains: { to: unknown; gain: { value: number; target: number; calls: string[] } }[] = [];
    const shapers: { curve: Float32Array | null; to: unknown }[] = [];
    const ctx = {
      currentTime: 0,
      destination: {},
      createWaveShaper: () => {
        const s = {
          curve: null,
          to: null as unknown,
          connect(x: unknown) {
            s.to = x;
            return x;
          },
        };
        shapers.push(s);
        return s;
      },
      decodeAudioData: (b: { path: string }) => Promise.resolve({ duration: 40, path: b.path }),
      createGain: () => {
        const g = {
          to: null as unknown,
          connect(x: unknown) {
            g.to = x;
            return x;
          },
          gain: {
            value: 1,
            target: 1,
            calls: [] as string[],
            setTargetAtTime(v: number) {
              this.target = v;
              this.calls.push(`to ${v}`);
            },
            setValueAtTime(v: number) {
              this.value = this.target = v;
              this.calls.push(`set ${v}`);
            },
            cancelScheduledValues() {
              this.calls.push("cancel");
            },
          },
        };
        gains.push(g);
        return g;
      },
      createBufferSource: () => {
        const s = {
          buffer: null as unknown,
          loop: false,
          stopped: false,
          g: null as null | { gain: { target: number; value: number } },
          connect(x: { gain: { target: number; value: number } }) {
            s.g = x;
            return x;
          },
          start() {
            started.push({
              buffer: s.buffer,
              loop: s.loop,
              get gain() {
                return s.g!.gain.value || s.g!.gain.target;
              },
              get stopped() {
                return s.stopped;
              },
            } as never);
          },
          stop() {
            s.stopped = true;
          },
        };
        return s;
      },
    };
    return { ctx, started, gains, shapers };
  };
  const opened = (load: (path: string) => Promise<AudioBuffer> = loads) => {
    const f = fakeCtx(),
      m = new Music();
    m.open(f.ctx as unknown as AudioContext, f.ctx.createGain() as unknown as AudioNode, load);
    return { ...f, m };
  };
  const loads = (path: string) =>
    Promise.resolve({ duration: path.endsWith("win") ? 6 : 40, path } as unknown as AudioBuffer);

  it("fades a loop in at its gain, holds the loops back under a stinger, then resumes", async () => {
    const { ctx, started } = fakeCtx(),
      m = new Music();
    m.open(ctx as unknown as AudioContext, ctx.createGain() as unknown as AudioNode, loads);
    await Promise.resolve();
    await Promise.resolve();
    m.want("menu");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ loop: true, gain: MUSIC_GAIN.menu });
    m.want("menu");
    expect(started).toHaveLength(1);
    expect(m.sting("win")).toBe(true);
    expect(started[0].gain).toBe(0);
    expect(started[1]).toMatchObject({ loop: false, gain: MUSIC_GAIN.win });
    ctx.currentTime = 3;
    m.want("menu");
    expect(started).toHaveLength(2);
    expect(started[0].stopped).toBe(true);
    ctx.currentTime = 6.5;
    m.want("menu");
    expect(started).toHaveLength(3);
    m.want(null);
    expect(started[2].gain).toBe(0);
    ctx.currentTime = 11;
    m.want(null);
    expect(started[2].stopped).toBe(true);
  });

  it("asks once for a track that failed to arrive", async () => {
    const asked: string[] = [],
      { m } = opened((p) => {
        asked.push(p);
        return Promise.reject(new Error("gone"));
      });
    for (let i = 0; i < 3; i++) {
      m.want("menu");
      await flush();
    }
    expect(asked.filter((p) => p === MUSIC_FILE.menu)).toHaveLength(1);
  });

  it("brings a fading loop back when wanted again, so menus opened and shut keep one copy playing on", async () => {
    const { ctx, m, started } = opened();
    await flush();
    m.want("menu");
    m.want(null);
    ctx.currentTime = 1;
    m.want("menu");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ gain: MUSIC_GAIN.menu, stopped: false });
    m.want(null);
    ctx.currentTime = 20;
    m.want(null);
    expect(started[0].stopped).toBe(true);
  });

  it("plays no stinger with the music off, so the plain end is heard; the mix sets that level", async () => {
    const { m } = opened();
    await flush();
    m.level = 0;
    expect(m.sting("win")).toBe(false);
    const s = new Sfx(() => {
      throw new Error("no sound here");
    });
    s.mix(levels({ ...defaults().audio, music: 0 }, false));
    expect(s.music.level).toBe(0);
  });

  it("lifts a step's dip when a stinger starts", async () => {
    const { ctx, m, gains } = opened();
    await flush();
    m.want("menu");
    m.duck(0);
    ctx.currentTime = 0.2;
    expect(m.sting("lose")).toBe(true);
    expect(gains[1].gain.calls.slice(-2)).toEqual(["cancel", "set 1"]);
  });

  describe("the front door's menu loop", () => {
    const door = () => {
      const f = fakeCtx(),
        urls: string[] = [],
        heard: (() => void)[] = [];
      const store = {
        value: { ...defaults(), audio: { ...defaults().audio, master: 0.8, music: 0.5, muteOnBlur: true } },
        subscribe: (l: (s: Settings) => void) => {
          heard.push(() => l(store.value));
          return () => {};
        },
      };
      const page = { hidden: false, addEventListener: (_: string, l: () => void) => heard.push(l) };
      menuLoop(f.ctx as unknown as AudioContext, store, page as unknown as Document, (url) => {
        urls.push(url);
        return Promise.resolve({ path: url } as unknown as ArrayBuffer);
      });
      const [music, master] = f.gains;
      return { ...f, urls, store, page, music: music.gain, master: master.gain, tell: () => heard.forEach((l) => l()) };
    };
    it("plays once it arrives, at the saved levels, through the master and the soft limiter play uses", async () => {
      const { started, music, master, gains, shapers, ctx } = door();
      expect([music.target, master.target]).toEqual([0.5, 0.8]);
      expect([gains[0].to, gains[1].to]).toEqual([gains[1], shapers[0]]);
      expect([shapers[0].curve, shapers[0].to]).toEqual([limiterCurve(), ctx.destination]);
      expect(started).toHaveLength(0);
      await flush();
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({ loop: true, gain: MUSIC_GAIN.menu });
    });
    it("follows a change to Music or Master made after it started", () => {
      const d = door();
      d.store.value = { ...d.store.value, audio: { ...d.store.value.audio, music: 0.2, master: 0.3 } };
      d.tell();
      expect([d.music.target, d.master.target]).toEqual([0.2, 0.3]);
    });
    it("falls silent while the tab is hidden with mute when hidden on, and comes back when shown", () => {
      const d = door();
      d.page.hidden = true;
      d.tell();
      expect(d.master.target).toBe(0);
      d.page.hidden = false;
      d.tell();
      expect(d.master.target).toBe(0.8);
    });
    it("fetches the menu track alone: the door plays no stinger", async () => {
      const d = door();
      await flush();
      expect(d.urls).toEqual([`/audio/${MUSIC_FILE.menu}.m4a`]);
    });
  });

  it("says a stinger not yet arrived did not play", () => {
    const { ctx } = fakeCtx(),
      m = new Music();
    m.open(ctx as unknown as AudioContext, ctx.createGain() as unknown as AudioNode, () => new Promise(() => {}));
    expect(m.sting("lose")).toBe(false);
  });
});
