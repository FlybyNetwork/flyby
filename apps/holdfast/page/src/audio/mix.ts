import type { AudioOutput, AudioSettings, Settings } from "../core/settings.ts";

/** The buses every sound goes through: hits feed effects, effects the output stage, that the master, the master the limiter.
 *  The interface's cues, the ambience and the music feed the master past the output stage: never squeezed with the gunfire, never lifted by it. */
export const BUSES = ["master", "effects", "hits", "interface", "ambience", "music"] as const;
export type Bus = (typeof BUSES)[number];
export type Levels = Record<Bus, number> & { output: AudioOutput };

/** The output stage per preset: a compressor (threshold and knee in dB, attack and release in seconds) and the gain after
 *  it, which with the compressor's own makeup sets where quiet sounds land.
 *  Headphones has none: the full range, and no compressor's look-ahead delay. */
export const OUTPUTS: Record<
  AudioOutput,
  { threshold: number; knee: number; ratio: number; attack: number; release: number; makeup: number } | null
> = {
  headphones: null,
  speakers: { threshold: -20, knee: 12, ratio: 3, attack: 0.003, release: 0.25, makeup: 0.66 },
  night: { threshold: -36, knee: 6, ratio: 12, attack: 0.002, release: 0.3, makeup: 0.186 },
};

/** The master output's limiter, a curve on everything played: 2.2 times the level into tanh, which flattens a shot's
 *  first milliseconds by 2 to 3 dB. */
export function limiterCurve(size = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) curve[i] = Math.tanh(((i / (size - 1)) * 2 - 1) * 2.2);
  return curve;
}

/** Each bus's gain from the settings; `hidden`: the tab is hidden, which silences the master when mute is on. */
export function levels(a: AudioSettings, hidden: boolean): Levels {
  return {
    master: hidden && a.muteOnBlur ? 0 : a.master,
    effects: a.sfx,
    interface: a.interface,
    ambience: a.ambience,
    music: a.music,
    hits: a.hitSounds ? a.hitVolume : 0,
    output: a.output,
  };
}

/** Keeps `to` mixed as the settings and the page say: now, on every settings change and when the page is hidden or shown.
 *  Returns what stops it. */
export function keepMixed(
  settings: { value: Settings; subscribe(f: (s: Settings) => void): () => void },
  page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">,
  to: { mix(l: Levels): void },
): () => void {
  const mix = () => to.mix(levels(settings.value.audio, page.hidden));
  mix();
  const unsubscribe = settings.subscribe(mix);
  page.addEventListener("visibilitychange", mix);
  return () => {
    unsubscribe();
    page.removeEventListener("visibilitychange", mix);
  };
}
