import { describe, expect, it } from "vitest";
import { defaults, type AudioSettings, type Settings } from "../core/settings.ts";
import { BUSES, OUTPUTS, keepMixed, levels, type Levels, limiterCurve } from "./mix.ts";

const audio = (patch: Partial<AudioSettings> = {}): AudioSettings => ({ ...defaults().audio, ...patch });

describe("the mix levels", () => {
  it("gives the master, effects and hit sounds their sliders, hit sounds only while they are on", () => {
    const l = levels(audio({ master: 0.7, sfx: 0.9, hitVolume: 0.6, output: "speakers" }), false);
    expect(l).toEqual({
      master: 0.7,
      effects: 0.9,
      hits: 0.6,
      interface: defaults().audio.interface,
      ambience: defaults().audio.ambience,
      music: defaults().audio.music,
      output: "speakers",
    });
    expect(levels(audio({ music: 0.3 }), false).music).toBe(0.3);
    expect(levels(audio({ interface: 0.25 }), false).interface).toBe(0.25);
    expect(levels(audio({ hitSounds: false, hitVolume: 0.6 }), false).hits).toBe(0);
    expect(
      Object.keys(l)
        .filter((k) => k !== "output")
        .sort(),
    ).toEqual([...BUSES].sort());
  });

  it("silences everything while the tab is hidden when mute is on, and leaves it playing when off", () => {
    expect(levels(audio({ master: 0.8, muteOnBlur: true }), true).master).toBe(0);
    expect(levels(audio({ master: 0.8, muteOnBlur: true }), false).master).toBe(0.8);
    expect(levels(audio({ master: 0.8, muteOnBlur: false }), true).master).toBe(0.8);
  });

  it("gives headphones no output stage, and the others one", () => {
    expect(OUTPUTS.headphones).toBeNull();
    expect(OUTPUTS.night!.ratio).toBeGreaterThan(OUTPUTS.speakers!.ratio);
    expect(OUTPUTS.night!.threshold).toBeLessThan(OUTPUTS.speakers!.threshold);
    expect(defaults().audio.output).toBe("headphones");
  });

  it("mixes at once, on each settings change, and mutes when the page is hidden and brings it back when shown", () => {
    let listener: (s: Settings) => void = () => {};
    const store = {
      value: { ...defaults(), audio: audio({ master: 0.5 }) },
      subscribe: (f: (s: Settings) => void) => {
        listener = f;
        return () => {
          listener = () => {};
        };
      },
    };
    const page = Object.assign(new EventTarget(), { hidden: false }),
      mixed: Levels[] = [];
    const stop = keepMixed(store, page as unknown as Document, { mix: (l) => mixed.push(l) });
    expect(mixed.map((l) => l.master)).toEqual([0.5]);
    store.value = { ...store.value, audio: audio({ master: 0.3 }) };
    listener(store.value);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    store.value = { ...store.value, audio: audio({ master: 0.3, muteOnBlur: false }) };
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(mixed.map((l) => l.master)).toEqual([0.5, 0.3, 0, 0.3, 0.3]);
    stop();
    listener(store.value);
    page.dispatchEvent(new Event("visibilitychange"));
    expect(mixed, "stopped").toHaveLength(5);
  });
});

it("limits softly", () => {
  limiterCurve(101).forEach((v, i) => expect(v).toBeCloseTo(Math.tanh(2.2 * ((i / 100) * 2 - 1)), 6));
});
