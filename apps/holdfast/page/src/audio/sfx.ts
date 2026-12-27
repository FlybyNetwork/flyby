import type { WeaponDef } from "../sim/weapons.ts";
import { GUN_SOUND, VARIATIONS, fireFile, foleyFile, soundFiles } from "./gunSounds.ts";
import { readPack } from "./pack.ts";
import { audioBytes, decoded } from "./files.ts";
import { earlyFetches } from "../core/early.ts";
import { BUSES, OUTPUTS, levels, limiterCurve, type Bus, type Levels } from "./mix.ts";
import type { Confirm, Cue } from "./cues.ts";
import { Ambience } from "./ambience.ts";
import { Music } from "./music.ts";
import {
  FAR_TAIL,
  FLAT,
  OWN_SEND,
  ROOMS,
  SEND,
  SPACES,
  farSend,
  impulse,
  muffleOf,
  stagesOf,
  type Hearing,
  type Room,
  type Space,
} from "./space.ts";
import { defaults, type AudioOutput } from "../core/settings.ts";
import {
  STEP_COUNT,
  STEP_SETS,
  TWIG_TAKES,
  STEP_REACH,
  leftAt,
  packOf,
  packTakes,
  reachOf,
  stepFile,
  twigFile,
  type Muffle,
  type Surface,
  type V3,
} from "./steps.ts";

// Guns play their recordings; until a shot's recording has loaded a synthesised report stands in. Steps are recordings
// too. Impacts, the hit confirmations and the interface's cues (cues.ts) are synthesised.
/** The stand-in report: crack loudness, body filter start (Hz), thump start pitch (Hz), thump loudness, tail seconds. */
const REPORT = { crack: 1, body: 3000, thump: 140, low: 0.8, tail: 0.8 };
export const SOUND_SPEED = 343;
/** Out to NEAR metres a shot falls 3.3 dB a doubling, so one beside the player is still nearer than one 5 m off. */
const NEAR = 25;
/** Where a shot falls silent, metres. */
export const SHOT_REACH = 700;
/** Another's shot is captioned out to this share of its reach: past it one still plays, but too faint to be clearly heard. */
const CAPTIONED = 0.65;
/** The loudness of a shot `metres` off: full within 2 m, 0.6 at 5 m, 0.25 at NEAR; past it 6 dB a doubling as real
 *  sound falls, eased to silence at `reach`. */
export const farGain = (metres: number, reach = Infinity) => {
  const near = Math.min(1, (2 / Math.min(metres, NEAR)) ** 0.55);
  return metres <= NEAR ? near : near * (NEAR / metres) * Math.max(0, 1 - (metres / reach) ** 4);
};
/** The low-pass corner (Hz) of a shot `metres` off: air takes the high notes first. 0 when nothing is cut. */
export const farCut = (metres: number) => {
  const hz = 16000 * (50 / metres) ** 0.75;
  return hz >= 20000 ? 0 : Math.max(2500, hz);
};
/** A hit the player made rings back from its target on the old, gentler curve, so a far one still answers. */
const ringGain = (seconds: number) => 1 / (1 + seconds * 2.5);
/** A bullet striking the world, by its metres from the ears: gone at 35 m. */
export const impactGain = (metres: number) => Math.max(0, 1 - metres / 35) ** 2;
/** The quietest a sound is played at: an impact under it is not played, and nothing under it but a shot (CAPTIONED) is captioned. */
const QUIETEST = 0.02;
/** A sound placed in the world: its source's `key` for the muffling, its shares in the surroundings' reverb and the
 *  far tail, and its distance low-pass corner (farCut). */
interface Voice {
  key: string;
  room?: number;
  far?: number;
  hz?: number;
}

/** Another's sound the player hears, for the sound captions: what it was, whose (`who` as Sfx.shot), where from and how
 *  much of it is left. */
export interface Heard {
  kind: "shot" | "steps" | "impact" | "area";
  who: string;
  from: V3;
  level: number;
  muffled?: boolean;
  /** An area caption's text. */ words?: string;
}
/** No more impacts than one in this many seconds are sounded: a burst into a wall is a patter, not a roar.
 *  One within this share of the last sounded distance is heard all the same: a farther strike does not hide one by the head. */
const IMPACT_EVERY = 0.1,
  IMPACT_NEARER = 0.5;
/** Shots of one gun sounding at once: a new one past this cuts the oldest. */
export const VOICES = 3;
/** An earlier shot's tail is turned down to this when the next starts, so automatic fire does not pile up. */
export const DUCK = 0.35;
/** A gun whose recordings carry a reflection some 0.35 s after the shot, heard as an echo in the open: its shot is
 *  faded from `from` seconds in, at the time constant `over`, which leaves the reflection 30 dB down. */
export const DRY: Record<string, { from: number; over: number }> = { warden: { from: 0.15, over: 0.07 } };

type Gun = Pick<WeaponDef, "id" | "class">;
interface Playing {
  src: AudioBufferSourceNode;
  gain: GainNode;
  end: number;
  level: number;
  far?: GainNode;
  reach?: number;
  fade?: number;
}
const apart = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A take of n chosen at random that is none of the last few played (`recent`, oldest first): never one of the last
 *  three when there are five or more to choose from, so no take comes twice running and none comes round in a pattern
 *  of two or three; with fewer takes, as many of the last as leaves two to choose between. */
export function freshTake(recent: readonly number[], n: number, rand = Math.random): number {
  if (n < 2) return 0;
  const barred = new Set(recent.slice(-(n === 2 ? 1 : Math.min(3, n - 2))));
  const free = Array.from({ length: n }, (_, k) => k).filter((k) => !barred.has(k));
  return free[Math.floor(rand() * free.length)];
}

/** A take of n chosen at random, never the last one again. */
export function nextTake(last: number, n: number, rand = Math.random): number {
  if (n < 2) return 0;
  if (last < 0 || last >= n) return Math.floor(rand() * n);
  const k = Math.floor(rand() * (n - 1));
  return k >= last ? k + 1 : k;
}

/** Puts moments of the rules' run on the audio clock a fixed lead ahead, so shots keep the spacing the rules gave them
 *  and not the frame they were stepped in. It re-anchors when a moment would fall in the past or too far ahead. */
class AudioClock {
  private offset = NaN;
  private placed = -Infinity;
  constructor(
    private readonly lead = 0.05,
    private readonly slack = 0.1,
  ) {}
  time(sim: number, now: number): number {
    let t = sim + this.offset;
    if (!(t >= now && t <= now + this.lead + this.slack)) {
      this.offset = now + this.lead - sim;
      t = now + this.lead;
    }
    this.placed = Math.max(this.placed, t);
    return t;
  }
  /** `sim` as the clock stands, for what follows a moment already placed (a strike after its shot): it never moves the
   *  clock, so a re-anchor in a caught-up frame cannot put it before what was placed ahead of it. No later than the
   *  lead and slack ahead: online the rules' ticks can gain on the clock with no time passing. */
  after(sim: number, now: number): number {
    return Math.min(
      Math.max(now, this.placed, Number.isNaN(this.offset) ? now : sim + this.offset),
      now + this.lead + this.slack,
    );
  }
}

type Loader = (ctx: BaseAudioContext, path: string) => Promise<AudioBuffer>;
/** A pack that failed to arrive, or was not a pack, is not fetched again until this many milliseconds have passed. */
export const RETRY_MS = 2000;
/** The failure of a packed take whose pack has not been obtained: the only failure worth asking again for. */
class PackMissing extends Error {}
/** Loads a recording by its path under public/audio. Any other than a packed take is fetched from its own file, once
 *  a call. A packed take is cut from its pack, fetched once and then settled for good: decoded, or failed (not in the
 *  pack, or not decodable). `get` gives a URL's bytes, `now` the time in milliseconds. */
export function loader(
  get: (url: string) => Promise<ArrayBuffer>,
  now: () => number = () => performance.now(),
): Loader & { early(path: string): void } {
  const packs = new Map<string, Promise<{ buf: ArrayBuffer; index: Map<string, [number, number]> }>>();
  const failedAt = new Map<string, number>();
  const takes = new Map<string, Promise<AudioBuffer>>();
  const obtain = (pack: string, early = false) => {
    let p = packs.get(pack);
    if (!p) {
      const at = failedAt.get(pack);
      if (at !== undefined && now() - at < RETRY_MS)
        return Promise.reject(new PackMissing(`the ${pack} pack failed under ${RETRY_MS} ms ago`));
      p = get(`/audio/packs/${pack}.pack`).then((buf) => {
        return { buf, index: readPack(buf) };
      });
      packs.set(pack, p);
      p.catch(() => {
        packs.delete(pack);
        if (!early) failedAt.set(pack, now());
      });
    }
    return p.catch((e) => {
      throw new PackMissing(`the ${pack} pack: ${e instanceof Error ? e.message : e}`);
    });
  };
  const loose = earlyFetches<ArrayBuffer>(),
    file = (path: string) => () => get(`/audio/${path}.m4a`);
  const load: Loader = (c, path) => {
    const pack = packOf(path);
    if (!pack) return loose.take(path, file(path)).then((b) => decoded(c, b, path));
    return (
      takes.get(path) ??
      obtain(pack).then(({ buf, index }) => {
        if (!takes.has(path)) {
          const at = index.get(path);
          takes.set(
            path,
            at
              ? decoded(c, buf.slice(at[0], at[0] + at[1]), path)
              : Promise.reject(new Error(`${path} is not in the ${pack} pack`)),
          );
        }
        return takes.get(path)!;
      })
    );
  };
  // Fetched, not decoded: decoding needs the sound's context, which the browser starts only after a click in play. A
  // pack's early failure is dropped, so the preload asks again.
  const early = (path: string) => {
    const pack = packOf(path);
    if (pack) obtain(pack, true).catch(() => {});
    else loose.start(path, file(path));
  };
  return Object.assign(load, { early });
}
const fetchClip = loader(audioBytes);

const lifts = new WeakMap<AudioBuffer, number>();
/** The gain that keeps a stereo recording's energy when it is folded to one channel (the mean of its two): at most
 *  6 dB, for one whose sides nearly cancel. */
export function foldLift(b: AudioBuffer): number {
  let k = lifts.get(b);
  if (k === undefined) {
    const l = b.getChannelData(0),
      r = b.getChannelData(1);
    let both = 0,
      folded = 0;
    for (let i = 0; i < l.length; i++) {
      both += l[i] * l[i] + r[i] * r[i];
      folded += ((l[i] + r[i]) / 2) ** 2;
    }
    k = folded > 0 ? Math.min(2, Math.sqrt(both / 2 / folded)) : 1;
    lifts.set(b, k);
  }
  return k;
}

/** A head's ring: pitch (Hz), seconds, loudness. */
const HEAD = [
  [2600, 0.18, 0.16],
  [3900, 0.12, 0.1],
  [5200, 0.08, 0.06],
] as const;
/** A kill's chime over its knock: pitch, start, seconds, loudness. */
const KILL = [
  [1320, 0.03, 0.25, 0.14],
  [1760, 0.09, 0.22, 0.09],
] as const;
const STEP_VOLUME = 0.04;
/** Hovers and slider steps closer than this (s) sound once. */
export const CUE_GAP = 0.05;
/** Each interface cue's notes: pitch (Hz), start (s), seconds, loudness, wave, and the pitch it slides to. */
export const CUES: Record<Cue, readonly (readonly [number, number, number, number, OscillatorType, number?])[]> = {
  open: [[520, 0, 0.1, 0.06, "sine", 780]],
  close: [[780, 0, 0.1, 0.06, "sine", 520]],
  hover: [[1800, 0, 0.025, 0.03, "sine"]],
  click: [[1200, 0, 0.04, 0.08, "triangle", 900]],
  tab: [[900, 0, 0.06, 0.07, "triangle", 1100]],
  step: [[1500, 0, 0.018, 0.04, "sine"]],
  start: [
    [523, 0, 0.3, 0.12, "triangle"],
    [659, 0.1, 0.3, 0.12, "triangle"],
    [784, 0.2, 0.35, 0.12, "triangle"],
  ],
  end: [
    [784, 0, 0.3, 0.12, "triangle"],
    [659, 0.1, 0.3, 0.12, "triangle"],
    [523, 0.2, 0.45, 0.12, "triangle"],
  ],
};
/** What Sfx.preload fetches for these guns: their shots and handling, and every step, landing and twig. */
export function preloadPaths(guns: Gun[]): string[] {
  const n = (count: number, file: (k: number) => string) => Array.from({ length: count }, (_, k) => file(k));
  return [
    ...new Set([
      ...guns.flatMap((g) => soundFiles(g.id)),
      ...Object.entries(STEP_COUNT).flatMap(([set, takes]) => n(takes, (k) => stepFile(set, k))),
      ...n(TWIG_TAKES, twigFile),
    ]),
  ];
}

/** Starts fetching what Sfx.preload will ask for these guns. */
export const fetchSoundsEarly = (guns: Gun[]): void => {
  for (const p of preloadPaths(guns)) fetchClip.early(p);
};

export class Sfx {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  /** Recordings by path under public/audio: null while one is on its way or when there is none. */
  private recorded = new Map<string, AudioBuffer | null>();
  private primed = new Set<string>();
  /** Reload parts still to sound: stopped when the rules end the reload or the gun goes away. */
  private handling: Playing[] = [];
  private placed: Playing[] = [];
  /** Other shooters' reports, by when each starts: those not yet begun are dropped by hush. */
  private theirs: { src: AudioScheduledSourceNode; at: number }[] = [];
  private body: V3 | null = null;
  private ear: V3 | null = null;
  private voices = new Map<string, Playing[]>();
  private takes = new Map<string, number>();
  private readonly clock = new AudioClock();
  /** The world's beds and spot sounds (ambience.ts), on their own bus. */
  readonly ambience = new Ambience();
  /** The menu's loops and the match-end stingers (music.ts), on their own bus. */
  readonly music = new Music();
  /** Hit sounds (the marker's ping and thud) on; the settings page turns them off. */
  hits = true;
  /** Told of each sound of another's as it starts (heardNow), on the delay it is played with: the captions. */
  heardBy: ((h: Heard) => void) | null = null;
  /** The clock heardNow is read on, in seconds. */
  heardClock: () => number = () => performance.now() / 1000;
  private due: { h: Heard; at: number }[] = [];
  /** Sounds placed by the head's shape (HRTF), or by loudness between the ears alone. */
  hrtf = true;
  /** The surroundings and what stands between the ears and each sound (space.ts), for play's world. */
  hearing: Hearing | null = null;
  /** The reverbs' inputs once there is a world to hear: `room`, crossfaded by space; `far`, the outdoor tail of far gunfire. */
  reverb: { room: GainNode; far: GainNode; spaces: Record<Space, GainNode> } | null = null;
  /** Another's sound, heard `delay` seconds from now unless hush comes first. None under QUIETEST, but a
   *  shot, which is told by its distance (CAPTIONED). */
  private tell(h: Heard, delay: number): void {
    if (this.heardBy && h.who !== "own" && (h.kind === "shot" || h.level >= QUIETEST))
      this.due.push({ h, at: this.heardClock() + delay });
  }
  /** Tells heardBy of each sound of another's that has started by now: each frame. */
  heardNow(): void {
    const now = this.heardClock();
    if (!this.due.some((d) => d.at <= now)) return;
    const left = this.due.filter((d) => d.at > now);
    for (const d of this.due) if (d.at <= now) this.heardBy?.(d.h);
    this.due = left;
  }

  /** The mix's buses once sound can start (mix.ts), and the gain after the output stage's compressor. */
  buses: (Record<Bus, GainNode> & { makeup: GainNode }) | null = null;
  private squeeze: DynamicsCompressorNode | null = null;
  private mixed: Levels = levels(defaults().audio, false);
  /** The output whose stage the effects go through now. */
  private wired: AudioOutput | null = null;

  constructor(
    private readonly make: () => AudioContext = () => new AudioContext(),
    private readonly load: Loader = fetchClip,
  ) {}

  /** Lets sound start: called inside each click and key press, the one place Safari allows it. */
  wake(): void {
    this.ready();
  }

  /** Browsers only let sound start after a click or key press: called from those, it does nothing until then. */
  private ready(): AudioContext | null {
    if (!this.open()) return null;
    // Refused outside a gesture; the next one asks again.
    if (this.ctx!.state === "suspended") this.ctx!.resume().catch(() => {});
    return this.ctx;
  }

  private open(): AudioContext | null {
    if (!this.ctx) {
      try {
        this.ctx = this.make();
      } catch {
        return null;
      }
      const squash = this.ctx.createWaveShaper();
      squash.curve = limiterCurve();
      squash.connect(this.ctx.destination);
      const gain = () => this.ctx!.createGain();
      const b = {
        master: gain(),
        effects: gain(),
        hits: gain(),
        interface: gain(),
        ambience: gain(),
        music: gain(),
        makeup: gain(),
      };
      this.squeeze = this.ctx.createDynamicsCompressor();
      this.squeeze.connect(b.makeup).connect(b.master);
      b.master.connect(squash);
      b.hits.connect(b.effects);
      b.interface.connect(b.master);
      b.ambience.connect(b.master);
      this.ambience.open(this.ctx, b.ambience);
      b.music.connect(b.master);
      const c = this.ctx;
      this.music.open(c, b.music, (p) => this.load(c, p));
      this.buses = b;
      this.bus = b.effects;
      this.mix(this.mixed, true);
      this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return this.ctx;
  }

  /** A burst of filtered noise: loudness falling to nothing over `decay` seconds. */
  private hiss(
    at: number,
    gain: number,
    decay: number,
    type: BiquadFilterType,
    from: number,
    to = from,
    q = 0.7,
    out: AudioNode = this.bus!,
  ): AudioScheduledSourceNode {
    const c = this.ctx!,
      src = c.createBufferSource(),
      f = c.createBiquadFilter(),
      g = c.createGain();
    src.buffer = this.noise;
    src.loopStart = Math.random();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, at);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, to), at + decay);
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.0008, at + decay);
    src.connect(f).connect(g).connect(out);
    src.start(at, Math.random());
    src.stop(at + decay + 0.02);
    return src;
  }

  private tone(
    at: number,
    gain: number,
    decay: number,
    from: number,
    to = from,
    type: OscillatorType = "sine",
    out: AudioNode = this.bus!,
  ): AudioScheduledSourceNode {
    const c = this.ctx!,
      o = c.createOscillator(),
      g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), at + decay);
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.0008, at + decay);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + decay + 0.02);
    return o;
  }

  /** Sets every bus's level and the output stage's preset: now, or when sound can start. */
  mix(l: Levels, now = false): void {
    this.mixed = l;
    this.music.level = l.music;
    const b = this.buses,
      c = this.squeeze,
      t = this.ctx?.currentTime ?? 0;
    if (!b || !c) return;
    // A short ramp, so a mute or a slider moved while sound plays does not click.
    for (const k of BUSES)
      if (now) b[k].gain.value = l[k];
      else b[k].gain.setTargetAtTime(l[k], t, 0.007);
    if (l.output === this.wired) return;
    this.wired = l.output;
    const o = OUTPUTS[l.output];
    b.effects.disconnect();
    if (!o) {
      b.effects.connect(b.master);
      return;
    }
    [c.threshold.value, c.knee.value, c.ratio.value, c.attack.value, c.release.value] = [
      o.threshold,
      o.knee,
      o.ratio,
      o.attack,
      o.release,
    ];
    b.makeup.gain.value = o.makeup;
    b.effects.connect(c);
  }

  /** A recording from public/audio, asked for when it is wanted and neither here nor on its way, with every other
   *  take of its pack: null until it has arrived. A failure stays silent, except a packed take whose pack was not
   *  obtained: that is asked for again when next wanted (the loader spaces out the pack's fetches). */
  private clip(path: string): AudioBuffer | null {
    if (!this.recorded.has(path)) {
      const pack = packOf(path);
      for (const p of pack ? packTakes(pack) : [path]) {
        if (this.recorded.has(p)) continue;
        this.recorded.set(p, null);
        this.load(this.ctx!, p).then(
          (b) => this.recorded.set(p, b),
          (e) => this.failed(p, e),
        );
      }
    }
    return this.recorded.get(path) ?? null;
  }

  private failed(path: string, e: unknown): void {
    if (e instanceof PackMissing && this.recorded.get(path) === null) this.recorded.delete(path);
  }

  /** Asks for every sound of a gun, so they have arrived by the time it fires, reloads or is put away. */
  prime(gun: Gun): void {
    if (!this.ctx || this.primed.has(gun.id)) return;
    this.primed.add(gun.id);
    for (const path of soundFiles(gun.id)) this.clip(path);
  }

  /** Where the ears are and which way they face, and where the body's own sounds (steps, landings) are made:
   *  its feet. Called each frame; with the camera pulled back from the body its steps are heard from that far off. */
  hear(ear: V3, facing: V3, body: V3): void {
    // A non-finite pose (a camera or body not yet placed) would throw from every AudioParam it reaches, each frame.
    if (!ear.every(Number.isFinite) || !facing.every(Number.isFinite) || !body.every(Number.isFinite)) return;
    this.body = body;
    this.ear = ear;
    const h = this.hearing;
    h?.frame(ear, this.heardClock());
    const l = this.ctx?.listener;
    if (!l) return;
    if (h) {
      const r = this.reverbs(h);
      for (const k of SPACES) r.spaces[k].gain.setTargetAtTime(SEND[k] * h.weights[k], this.ctx!.currentTime, 0.05);
    }
    if (l.positionX) {
      [l.positionX.value, l.positionY.value, l.positionZ.value] = ear;
      [l.forwardX.value, l.forwardY.value, l.forwardZ.value] = facing;
      [l.upX.value, l.upY.value, l.upZ.value] = [0, 1, 0];
    } else {
      l.setPosition(...ear);
      l.setOrientation(...facing, 0, 1, 0);
    }
    const now = this.ctx!.currentTime;
    this.placed = this.placed.filter((p) => p.end > now);
    for (const p of this.placed) if (p.far) p.far.gain.value = leftAt(apart(ear, body), p.reach!);
  }

  /** A point in the world to play a sound from: the side it is heard on only; its loudness is the caller's. With a
   *  `voice`, muffled by what stands between its source and the ears (Hearing.occlusion) and sent to the reverbs as
   *  muffled, so a shot through walls has a dull echo too. A voice's distance low-pass comes first, ahead of the muffle. */
  private spot(where: V3, buffer?: AudioBuffer, voice?: Voice): AudioNode {
    const into = this.occluded(where, buffer, voice);
    if (!voice?.hz) return into;
    const f = this.ctx!.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = voice.hz;
    f.Q.value = FLAT;
    f.connect(into);
    return f;
  }

  private occluded(where: V3, buffer?: AudioBuffer, voice?: Voice): AudioNode {
    const [into, pan] = this.panner(where, buffer);
    pan.connect(this.bus!);
    const a = voice && this.hearing ? this.hearing.occlusion(voice.key, where) : 0;
    if (!voice || (!(a > 0.01) && !(this.reverb && ((voice.room ?? 0) > 0 || (voice.far ?? 0) > 0)))) return into;
    const c = this.ctx!,
      g = c.createGain();
    g.connect(into);
    this.send(g, voice.room ?? 0, voice.far);
    if (!(a > 0.01)) return g;
    const m = muffleOf(a),
      f = c.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = m.hz;
    g.gain.value = m.gain;
    f.connect(g);
    const two = stagesOf(a);
    if (!two) return f;
    // Past what land alone reaches a second flat stage: at a thin wall 24 dB an octave, darker above the corner.
    const s = c.createBiquadFilter();
    s.type = "lowpass";
    s.frequency.value = two.top;
    s.Q.value = FLAT;
    f.Q.value = two.q;
    s.connect(f);
    return s;
  }

  /** The reverbs, made once there are a world and sound: one per space, fed by `room` through its share, and the far tail. */
  private reverbs(h: Hearing): NonNullable<Sfx["reverb"]> {
    if (this.reverb) return this.reverb;
    const c = this.ctx!,
      made = (r: Room) => {
        const v = c.createConvolver(),
          [l, rr] = impulse(r, c.sampleRate),
          b = c.createBuffer(2, l.length, c.sampleRate);
        b.getChannelData(0).set(l);
        b.getChannelData(1).set(rr);
        // The impulse carries its own level (space.ts impulse); the browser's normalising would sink it some 15 dB.
        v.normalize = false;
        // One channel in, two out: a stereo recording would be convolved four ways.
        v.channelCount = 1;
        v.channelCountMode = "explicit";
        v.buffer = b;
        v.connect(this.bus!);
        return v;
      };
    const room = c.createGain(),
      far = c.createGain();
    far.connect(made(FAR_TAIL));
    const spaces = Object.fromEntries(
      SPACES.map((k) => {
        const g = c.createGain();
        g.gain.value = SEND[k] * h.weights[k];
        room.connect(g).connect(made(ROOMS[k]));
        return [k, g];
      }),
    ) as Record<Space, GainNode>;
    return (this.reverb = { room, far, spaces });
  }

  /** `from`'s sound into the surroundings' reverb at `room` and the far tail at `far`; footsteps and handling never come here. */
  private send(from: AudioNode, room: number, far = 0): void {
    const r = this.reverb,
      c = this.ctx!;
    if (!r) return;
    for (const [to, by] of [
      [r.room, room],
      [r.far, far],
    ] as const)
      if (by > 0) {
        const g = c.createGain();
        g.gain.value = by;
        from.connect(g).connect(to);
      }
  }

  /** A panner at `where` with no fall-off of its own, and what to feed it. It takes one channel: given a stereo
   *  recording, the HRTF panner filters each ear's channel apart, so the recording's own left and right blur the side
   *  and dull the top. A stereo recording is fed through the lift that keeps its energy once folded to one channel.
   *  The equal-power panner gives one channel cos 45° in each ear ahead, so without HRTF it is lifted by √2 as well. */
  private panner(where: V3, buffer?: AudioBuffer): [into: AudioNode, pan: PannerNode] {
    const pan = this.ctx!.createPanner();
    pan.panningModel = this.hrtf ? "HRTF" : "equalpower";
    pan.rolloffFactor = 0;
    pan.channelCount = 1;
    pan.channelCountMode = "explicit";
    [pan.positionX.value, pan.positionY.value, pan.positionZ.value] = where;
    const by = (buffer && buffer.numberOfChannels > 1 ? foldLift(buffer) : 1) * (this.hrtf ? 1 : Math.SQRT2);
    if (by === 1) return [pan, pan];
    const lift = this.ctx!.createGain();
    lift.gain.value = by;
    lift.connect(pan);
    return [lift, pan];
  }

  private play(
    path: string,
    at: number,
    rate = 1,
    out: Playing[] | null = null,
    level = 1,
    reach = 0,
    where?: V3,
    muffled: Muffle | null = null,
    voice?: Voice,
  ): Playing | null {
    const c = this.ctx!,
      buffer = this.clip(path);
    if (!buffer) return null;
    const src = c.createBufferSource(),
      gain = c.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    gain.gain.value = level;
    let far: GainNode | undefined;
    if (reach > 0 && this.body && this.ear) {
      // The body's own sound is centred, one channel in both ears, as a shooter's own steps are: placed under the
      // ears, the least gap to one side swung it fully into that ear. Only the ears' distance from the body turns it down.
      const fold = c.createGain();
      fold.channelCount = 1;
      fold.channelCountMode = "explicit";
      fold.gain.value = buffer.numberOfChannels > 1 ? foldLift(buffer) : 1;
      far = c.createGain();
      far.gain.value = leftAt(apart(this.ear, this.body), reach);
      src.connect(gain).connect(far).connect(fold).connect(this.bus!);
    } else {
      let tail: AudioNode = gain;
      if (muffled) {
        const f = c.createBiquadFilter();
        f.type = "lowpass";
        f.frequency.value = muffled.hz;
        tail = gain.connect(f);
      }
      src.connect(gain);
      if (where) tail.connect(this.spot(where, buffer, voice));
      else {
        tail.connect(this.bus!);
        if (voice) this.send(tail, voice.room ?? 0, voice.far);
      }
    }
    src.start(at);
    const p = { src, gain, end: at + buffer.duration / rate, level, far, reach };
    if (far) this.placed.push(p);
    out?.push(p);
    return p;
  }

  /** Every recording of these guns and of every step, landing and twig, fetched and decoded before play
   *  begins, so nothing is first asked for (and missed) in the middle of it. `each` hears how many have arrived. */
  async preload(guns: Gun[], each?: (done: number, of: number) => void): Promise<void> {
    const c = this.ready();
    if (!c) return;
    const paths = preloadPaths(guns).filter((p) => !this.recorded.get(p));
    let done = 0;
    await Promise.all(
      paths.map((p) => {
        this.recorded.set(p, null);
        return this.load(c, p)
          .then(
            (b) => {
              this.recorded.set(p, b);
            },
            (e) => this.failed(p, e),
          )
          .then(() => each?.(++done, paths.length));
      }),
    );
    for (const g of guns) this.primed.add(g.id);
  }

  /** The gun in the hands, told once the player has clicked into the game: that click starts the sound, which the
   *  browser kept from starting on the loading screen, so the first shot is not what starts it; and the gun's
   *  recordings are asked for if they were not loaded, so the first shot is the recording and not the stand-in. */
  hold(gun: Gun): void {
    if (this.ready() && !this.primed.has(gun.id)) this.prime(gun);
  }

  /** A shot of `gun`. `sim` is the moment of the rules' run it was due, in seconds; left out, it sounds now. `who` keeps
   *  one shooter's voices and takes apart from another's with the same gun: their shots are not on one clock. `metres`:
   *  how far off it was fired, heard that much later and turned down by farGain; left out, at the listener. `travels`
   *  false: heard at once all the same, for a shot with no flash or flight to see whose hit lands as it fires. */
  shot(gun: Gun, sim?: number, who = "own", metres?: number, from?: V3, travels = true): void {
    const c = this.ready();
    if (c) this.prime(gun);
    const travel = metres === undefined ? 0 : metres / SOUND_SPEED;
    const t = (c ? this.at(c, sim) : 0) + (travels ? travel : 0),
      reach = SHOT_REACH,
      level = metres === undefined ? 1 : farGain(metres, reach);
    if (from && (metres ?? 0) <= CAPTIONED * reach)
      this.tell({ kind: "shot", who, from, level }, c ? t - c.currentTime : t);
    // Past the gun's reach nothing is built: a silent shot would still cost its panner.
    if (!c || !(level > 0)) return;
    this.ambience.duck(t, level);
    const key = `${who}:${gun.id}`,
      take = nextTake(this.takes.get(key) ?? -1, VARIATIONS),
      file = fireFile(gun.id, take);
    const voice: Voice = {
      key: who,
      room: who === "own" ? OWN_SEND : 1,
      far: metres === undefined ? 0 : farSend(metres),
      hz: metres === undefined ? 0 : farCut(metres),
    };
    if (!this.clip(file)) {
      for (const s of this.report(t, level, from, voice)) if (who !== "own") this.owe(s, t);
      return;
    }
    this.takes.set(key, take);
    // The earlier shots' tails are turned down, and the oldest cut, so no more than VOICES of this gun sound at once.
    const voices = (this.voices.get(key) ?? []).filter((v) => v.end > t),
      cut = voices.length - (VOICES - 1);
    voices.forEach((v, i) => {
      if (i < cut) {
        v.gain.gain.setTargetAtTime(0, Math.max(c.currentTime, t - 0.01), 0.002);
        v.src.stop(t);
      }
      // A voice already fading is left to: turning it to the duck level would bring its tail back up.
      else if (!(v.fade! <= t)) v.gain.gain.setTargetAtTime(DUCK * v.level, t, 0.015);
    });
    const kept = voices.slice(Math.max(0, cut));
    const p = this.play(file, t, 1, kept, level, 0, from, null, voice),
      dry = DRY[gun.id];
    if (p && dry) {
      p.fade = t + dry.from;
      p.gain.gain.setTargetAtTime(0, p.fade, dry.over);
    }
    if (who !== "own") this.owe(p?.src, t);
    this.voices.set(key, kept);
  }

  private owe(src: AudioScheduledSourceNode | undefined, at: number): void {
    if (!src) return;
    const now = this.ctx!.currentTime;
    this.theirs = this.theirs.filter((s) => s.at > now);
    this.theirs.push({ src, at });
  }

  /** The death cam's replay begins or ends, so the others are heard on the other clock: their reports not
   *  yet begun never are, those sounding play out untouched, and each shooter's next shot starts its voices afresh. */
  hush(): void {
    const now = this.heardClock();
    this.due = this.due.filter((d) => d.at <= now);
    this.ambience.hush();
    this.hearing?.jump();
    const c = this.ctx;
    if (!c) return;
    for (const s of this.theirs)
      if (s.at > c.currentTime) {
        s.src.stop();
        s.src.disconnect();
      }
    this.theirs = [];
    for (const [key, voices] of this.voices) {
      if (key.startsWith("own:")) continue;
      for (const v of voices) v.gain.gain.cancelScheduledValues(c.currentTime);
      this.voices.delete(key);
    }
  }

  /** The synthesised report, for a shot whose recording has not arrived. */
  private report(t: number, level: number, from: V3 | undefined, voice: Voice): AudioScheduledSourceNode[] {
    const { crack, body, thump, low, tail } = REPORT,
      pitch = 0.96 + Math.random() * 0.08;
    let out: AudioNode;
    if (from) out = this.spot(from, undefined, voice);
    else {
      out = this.ctx!.createGain();
      out.connect(this.bus!);
      this.send(out, voice.room ?? 0, voice.far);
    }
    return [
      this.hiss(t, 0.9 * crack * level, 0.05, "highpass", 1200 * pitch, undefined, undefined, out),
      this.hiss(t, 0.8 * level, 0.16, "lowpass", body * pitch, 260, undefined, out),
      this.tone(t, 0.9 * low * level, 0.14, thump * pitch, thump * 0.3, undefined, out),
      // The report coming back off the surroundings.
      this.hiss(t + 0.03, 0.16 * crack * level, tail, "bandpass", 700, 240, 0.5, out),
    ];
  }

  /** The trigger pulled on an empty gun. */
  dry(gun: Gun): void {
    const c = this.ready();
    if (!c) return;
    this.prime(gun);
    if (this.play(foleyFile(GUN_SOUND[gun.id].dry), c.currentTime)) return;
    this.hiss(c.currentTime, 0.25, 0.015, "bandpass", 3200, 3200, 3);
    this.tone(c.currentTime, 0.1, 0.02, 900, 500, "square");
  }

  /** `sim` on the audio clock, as the shots are placed; left out, now. */
  private at(c: AudioContext, sim?: number): number {
    return sim === undefined ? c.currentTime : this.clock.time(sim, c.currentTime);
  }
  /** A strike's `sim` on the audio clock, never moving it (AudioClock.after); left out, now. */
  private struck(c: AudioContext, sim?: number): number {
    return sim === undefined ? c.currentTime : this.clock.after(sim, c.currentTime);
  }

  /** The gun's reload parts, each at its fraction of the reload's `seconds` from `sim` (as for a shot). */
  reload(gun: Gun, seconds: number, empty: boolean, sim?: number): void {
    const c = this.ready();
    if (!c) return;
    this.cancelReload();
    const s = GUN_SOUND[gun.id],
      t = this.at(c, sim);
    const parts = [...s.reload, ...(empty ? s.empty : [])];
    for (const p of parts) this.play(foleyFile(p[0]), t + p[1] * seconds, p[2], this.handling);
  }

  /** Silences the reload parts not yet over. */
  cancelReload(): void {
    for (const h of this.handling) {
      h.src.stop();
      h.src.disconnect();
    }
    this.handling = [];
  }

  /** A bullet into something soft or solid, heard `delay` seconds after now or after `sim`, the moment of the rules' run it
   *  struck (as for a shot). `always`: the player's own fall, not a hit marker, so the hit sounds setting leaves it. */
  thud(delay: number, always = false, sim?: number): void {
    if (!this.hits && !always) return;
    const c = this.ready();
    if (!c) return;
    const t = this.struck(c, sim) + delay,
      far = ringGain(delay),
      out = always ? this.bus! : this.buses!.hits;
    this.hiss(t, 0.5 * far, 0.07, "lowpass", 1400, 300, undefined, out);
    this.tone(t, 0.35 * far, 0.05, 120, 60, undefined, out);
  }

  /** A bullet striking the world `metres` from the ears: quieter with distance, silent past its reach, and thinned.
   *  `sim` as for thud. */
  impact(metres: number, where?: V3, sim?: number, who = "own"): void {
    const level = impactGain(metres);
    if (level < QUIETEST) return;
    const c = this.ready();
    if (where)
      this.tell(
        { kind: "impact", who, from: where, level },
        (c ? this.struck(c, sim) - c.currentTime : 0) + metres / SOUND_SPEED,
      );
    if (!c || (c.currentTime - this.lastImpact.at < IMPACT_EVERY && metres > IMPACT_NEARER * this.lastImpact.metres))
      return;
    this.lastImpact = { at: c.currentTime, metres };
    const t = this.struck(c, sim) + metres / SOUND_SPEED,
      out = where
        ? this.spot(where, undefined, { key: `@${Math.round(where[0] / 2)},${Math.round(where[2] / 2)}`, room: 1 })
        : this.bus!;
    this.hiss(t, 0.16 * level, 0.07, "lowpass", 1400, 300, undefined, out);
    this.tone(t, 0.08 * level, 0.05, 120, 60, undefined, out);
  }
  private lastImpact = { at: -1, metres: 0 };

  /** What a confirmed hit adds over its hit sound (cues.ts confirmOf), timed as thud: a head's bright ring, a kill's
   *  knock and rising chime, both for a kill by the head. Under the hit sounds' setting and volume. */
  confirmed(kind: Confirm, delay = 0, sim?: number): void {
    if (!this.hits) return;
    const c = this.ready();
    if (!c) return;
    const t = this.struck(c, sim) + delay,
      out = this.buses!.hits;
    if (kind !== "kill") for (const [f, decay, g] of HEAD) this.tone(t, g, decay, f, f, "sine", out);
    if (kind === "head") return;
    this.tone(t, 0.3, 0.09, 220, 120, "sine", out);
    for (const [f, at, decay, g] of KILL) this.tone(t + at, g, decay, f, f, "triangle", out);
  }

  /** The interface's cues (cues.ts), on its own bus, never placed. Hovers and slider steps closer than CUE_GAP apart
   *  sound once. Hovers are dropped while the audio clock is held. */
  cue(kind: Cue): void {
    const now = this.heardClock();
    if ((kind === "hover" || kind === "step") && now - (this.lastCue.get(kind) ?? -Infinity) < CUE_GAP) return;
    const c = this.ready();
    // A held clock (before the first gesture, or interrupted) would sound every hover queued at once on resuming.
    if (c && c.state !== "running" && kind === "hover") return;
    this.lastCue.set(kind, now);
    if (!c) return;
    const t = c.currentTime,
      out = this.buses!.interface;
    for (const [f, at, decay, g, type, to] of CUES[kind]) this.tone(t + at, g, decay, f, to ?? f, type, out);
    if (kind === "click") this.hiss(t, 0.05, 0.012, "bandpass", 4000, 4000, 3, out);
    if (kind === "open" || kind === "close")
      this.hiss(t, 0.05, 0.12, "bandpass", kind === "open" ? 800 : 2400, kind === "open" ? 2400 : 800, 1.2, out);
  }
  private lastCue = new Map<Cue, number>();

  /** A footstep on `surface`, `loud` 0 to 1, `delay` seconds from now: a recording, never the same take twice running,
   *  a little off pitch each time. `from`: another body's step (othersStep), played where its foot came down. */
  step(
    surface: Surface,
    loud: number,
    delay = 0,
    set = STEP_SETS[surface],
    from?: { where: V3; left: number; muffled: Muffle | null; who?: string },
  ): void {
    if (from && loud > 0)
      this.tell(
        { kind: "steps", who: from.who ?? "other", from: from.where, level: from.left, muffled: !!from.muffled },
        delay,
      );
    const c = this.ready();
    if (!c || !(loud > 0)) return;
    const at = c.currentTime + delay;
    if (from) this.music.duck(at);
    for (let k = 0; k < STEP_COUNT[set]; k++) this.clip(stepFile(set, k));
    for (let k = 0; k < TWIG_TAKES; k++) this.clip(twigFile(k));
    // Each step a little off pitch and up to 3 dB down, so no two sound the same.
    const take = this.turn(set, STEP_COUNT[set]),
      rate = 1 + (Math.random() * 2 - 1) * 0.26;
    const p = from
      ? this.play(stepFile(set, take), at, rate, null, 1, 0, from.where, from.muffled)
      : this.play(stepFile(set, take), at, rate, null, 1, reachOf(loud));
    if (p) p.gain.gain.value = 0.9 * loud * STEP_VOLUME * (1 - Math.random() * 0.29) * (from?.left ?? 1);
  }

  /** The next take of `n` under a name, never the one before. */
  private turn(name: string, n: number): number {
    const recent = this.recent.get(name) ?? [],
      take = freshTake(recent, n);
    this.recent.set(name, [...recent, take].slice(-3));
    return take;
  }
  private recent = new Map<string, number[]>();

  /** Something dry giving way under a foot: sharper and louder than the step it comes with. */
  twig(loud: number): void {
    const c = this.ready();
    if (!c || !(loud > 0)) return;
    const p = this.play(
      twigFile(this.turn("twig", TWIG_TAKES)),
      c.currentTime + 0.02,
      0.9 + Math.random() * 0.2,
      null,
      1,
      STEP_REACH.jog,
    );
    if (p) p.gain.gain.value = Math.min(1, 0.5 + loud) * STEP_VOLUME;
  }
}
