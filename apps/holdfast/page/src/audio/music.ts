// Music: a soft loop in the menus and the break between matches, a low loop while the last play areas close, and a
// stinger at a match's end saying whether the player won. Which plays is decided here; sfx.ts gives it the music bus.
import { type Scoreboard } from "../net/scoreboard.ts";
import type { Cue } from "./cues.ts";
import { keepMixed, limiterCurve } from "./mix.ts";
import { audioBytes, decoded } from "./files.ts";

type Track = "menu";
type Sting = "win" | "lose";
/** Under public/audio, without the extension (CC0). */
export const MUSIC_FILE: Record<Track | Sting, string> = { menu: "music/menu", win: "music/win", lose: "music/lose" };
/** Each one's gain on the music bus: the tension loop sits well under other players' footsteps. */
export const MUSIC_GAIN: Record<Track | Sting, number> = { menu: 0.45, win: 0.6, lose: 0.6 };
/** Seconds for a loop to fade in or out. */
const FADE_S = 2;
/** The music's level under another player's step, and seconds it stays there after the step. */
const STEP_DUCK = 0.35,
  DUCK_HOLD = 0.8;

/** The menu loop plays in the break between matches; nothing does in play, while joining or on a lost link. */
export const trackOf = (m: { link: string; over: boolean }): Track | null =>
  m.link === "playing" && m.over ? "menu" : null;

/** The stinger for a match just ended: none for a player not on the board, for a round nobody won or one whose result is not known yet. */
export function stingOf(b: Pick<Scoreboard, "rows">, seat: number): Sting | null {
  const rows = b.rows(seat),
    own = rows.find((r) => r.you);
  return !own ? null : own.won ? "win" : rows.some((r) => r.won) ? "lose" : null;
}

/** A frame's cues (cues.ts OnlineCues, which leaves out a lost link and a join mid-match) with a match's end told as
 *  the player's stinger where the board names one and the player saw that match start (`sawStart`); else the plain end. */
export const withSting = (
  cues: readonly Cue[],
  b: Parameters<typeof stingOf>[0],
  seat: number,
  sawStart: boolean,
): (Cue | Sting)[] => cues.map((c) => (c === "end" && sawStart ? (stingOf(b, seat) ?? c) : c));

type Loop = { track: Track; src: AudioBufferSourceNode; gain: GainNode };
/** Plays the loops and stingers on the music bus. A stinger holds the loops back until it ends. */
export class Music {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private load: (path: string) => Promise<AudioBuffer> = () => Promise.reject(new Error("not open"));
  private buffers = new Map<string, AudioBuffer | null>();
  private playing: Loop | null = null;
  /** Loops fading out, each stopped once silent; one wanted again before then comes back rather than playing twice. */
  private fading: (Loop & { end: number })[] = [];
  private wanted: Track | null = null;
  private quietUntil = 0;
  /** The music bus's level from the settings (Sfx.mix): at 0 a stinger is not heard, so it does not play. */
  level = 1;

  /** Opens on `bus` once sound can start; `now` are asked for at once, the rest when wanted. */
  open(
    ctx: AudioContext,
    bus: AudioNode,
    load: (path: string) => Promise<AudioBuffer>,
    now: readonly (Track | Sting)[] = ["menu", "win", "lose"],
  ): void {
    this.ctx = ctx;
    this.load = load;
    this.out = ctx.createGain();
    this.out.connect(bus);
    for (const k of now) this.buffer(k);
  }

  private buffer(k: Track | Sting): AudioBuffer | null {
    const path = MUSIC_FILE[k];
    if (!this.buffers.has(path)) {
      this.buffers.set(path, null);
      // A failure stays silent, as Sfx.clip's does: the file is not asked for again every frame.
      this.load(path).then(
        (b) => {
          this.buffers.set(path, b);
          if (this.wanted === k) this.want(k);
        },
        () => {},
      );
    }
    return this.buffers.get(path) ?? null;
  }

  /** The loop wanted now, called each frame: a change fades one out and the other in; one not arrived starts when it has. */
  want(track: Track | null): void {
    const c = this.ctx;
    this.wanted = track;
    if (!c) return;
    const t = c.currentTime,
      now = t < this.quietUntil ? null : track;
    for (const f of this.fading) if (t >= f.end) f.src.stop();
    this.fading = this.fading.filter((f) => t < f.end);
    if (this.playing?.track === now) return;
    this.fadeOut(FADE_S);
    if (!now) return;
    const back = this.fading.find((f) => f.track === now);
    if (back) {
      this.fading.splice(this.fading.indexOf(back), 1);
      back.gain.gain.cancelScheduledValues(t);
      back.gain.gain.setTargetAtTime(MUSIC_GAIN[now], t, FADE_S / 3);
      this.playing = { track: now, src: back.src, gain: back.gain };
      return;
    }
    const buf = this.buffer(now);
    if (!buf) return;
    const src = c.createBufferSource(),
      gain = c.createGain();
    src.buffer = buf;
    src.loop = true;
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(MUSIC_GAIN[now], t, FADE_S / 3);
    src.connect(gain).connect(this.out!);
    src.start(t);
    this.playing = { track: now, src, gain };
  }

  private fadeOut(seconds: number): void {
    const p = this.playing,
      c = this.ctx;
    if (!p || !c) return;
    p.gain.gain.cancelScheduledValues(c.currentTime);
    p.gain.gain.setTargetAtTime(0, c.currentTime, seconds / 3);
    this.fading.push({ ...p, end: c.currentTime + seconds * 2 });
    this.playing = null;
  }

  /** Plays a stinger over a quick fade of the loop; false when it has not arrived or the music is off, so the caller
   *  sounds the plain end. */
  sting(s: Sting): boolean {
    const c = this.ctx,
      buf = c && this.level > 0 && this.buffer(s);
    if (!c || !buf) return false;
    this.fadeOut(0.3);
    // A step's dip just before the end would turn the stinger down.
    this.out!.gain.cancelScheduledValues(c.currentTime);
    this.out!.gain.setValueAtTime(1, c.currentTime);
    const src = c.createBufferSource(),
      gain = c.createGain();
    src.buffer = buf;
    gain.gain.value = MUSIC_GAIN[s];
    src.connect(gain).connect(this.out!);
    src.start(c.currentTime);
    this.quietUntil = c.currentTime + buf.duration;
    return true;
  }

  /** Another player's step sounds at `at`: the music dips under it and comes back. */
  duck(at: number): void {
    const g = this.out?.gain;
    if (!g || !this.playing) return;
    g.cancelScheduledValues(at);
    g.setTargetAtTime(STEP_DUCK, at, 0.03);
    g.setTargetAtTime(1, at + DUCK_HOLD, 0.4);
  }
}

/** The menu loop on a page without the game's sound (the front door): on `ctx`, made in a gesture, through the music
 *  and master buses and limiter play uses (sfx.ts), kept at the settings' levels as they change and the page hides
 *  until the function returned is called. */
export function menuLoop(
  ctx: AudioContext,
  settings: Parameters<typeof keepMixed>[0],
  page: Parameters<typeof keepMixed>[1],
  get = audioBytes,
): () => void {
  const music = ctx.createGain(),
    master = ctx.createGain(),
    squash = ctx.createWaveShaper(),
    m = new Music();
  squash.curve = limiterCurve();
  music.connect(master).connect(squash).connect(ctx.destination);
  const stop = keepMixed(settings, page, {
    mix: (l) => {
      m.level = l.music;
      for (const [g, v] of [
        [music, l.music],
        [master, l.master],
      ] as const)
        g.gain.setTargetAtTime(v, ctx.currentTime, 0.007);
    },
  });
  m.open(ctx, music, (p) => get(`/audio/${p}.m4a`).then((b) => decoded(ctx, b, p)), ["menu"]);
  m.want("menu");
  return stop;
}
