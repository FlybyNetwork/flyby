import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  actionsOn,
  apart,
  PALETTES,
  unbind,
  wheelCode,
  ACTIONS,
  bindHeld,
  bindIs,
  keysOf,
  second,
  autoDue,
  wheelHeld,
  offWheel,
  offWheelSaid,
  CROSSHAIR_ALPHA,
  CROSSHAIR_PX,
  FEED_LINES_RANGE,
  HUD_SCALE_RANGE,
  MAP_SCALE_RANGE,
  BIND_LABELS,
  DEFAULT_BINDS,
  defaults,
  FIXED_KEYS,
  KEY_GROUPS,
  keyStep,
  loadedFrom,
  lookScale,
  onStep,
  parseHex,
  PRESETS,
  rebind,
  RETICLE_COLOURS,
  RETICLE_DEFAULT,
  RETICLE_LEVELS,
  RETICLE_SHAPES,
  RETICLE_SIZE_RANGE,
  reticleOf,
  SENSITIVITY,
  SCOPE_BLUR,
  SettingsStore,
  visitTier,
  toHex,
  VERTICAL,
} from "./settings.ts";
import { unreadKey } from "./storage.ts";
import { loadingTips } from "../play/loadingTips.ts";
import { defaultReticle, reticleColours, reticles, validateReticle } from "../play/armouryReticle.ts";
import { COVER_CELL, coverFor, fillCover, packCover, PLANT_FAR } from "../play/scatter.ts";

const stored = (video: object | null) =>
  new SettingsStore({ getItem: () => (video ? JSON.stringify({ video }) : null), setItem: () => {} }).value.video;

describe("saved settings", () => {
  it("a save without one of the tier settings takes it from its own preset", () => {
    for (const preset of ["low", "medium", "high", "ultra"] as const) {
      const { anisotropy: _, ...old } = { preset, ...PRESETS[preset] };
      expect(stored(old).anisotropy, preset).toBe(PRESETS[preset].anisotropy);
    }
    expect([PRESETS.low.anisotropy, PRESETS.ultra.anisotropy]).toEqual([1, 16]);
  });

  it("a saved value wins over its preset, and a custom or unknown preset falls back to the default", () => {
    expect(stored({ preset: "ultra", anisotropy: 2, renderScale: 0.5 })).toMatchObject({
      anisotropy: 2,
      renderScale: 0.5,
      textureSize: 2048,
    });
    expect(stored({ preset: "custom" }).anisotropy).toBe(PRESETS.medium.anisotropy);
    expect(stored({ preset: "gone" }).anisotropy).toBe(PRESETS.medium.anisotropy);
    expect(stored(null)).toMatchObject({ preset: "medium", anisotropy: 4 });
  });

  it("starts from the defaults when the browser blocks the site's storage", () => {
    const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(new SettingsStore().value).toEqual(defaults());
    } finally {
      if (was) Object.defineProperty(globalThis, "localStorage", was);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("a ?preset= tier holds for that visit only: the next visit is the saved tier again", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const visit = new SettingsStore(storage);
    visitTier(visit, "?play&preset=low");
    expect(visit.value.video).toMatchObject({ preset: "low", ...PRESETS.low });
    visit.update({ audio: { master: 0.5 } });
    expect(new SettingsStore(storage).value.video).toMatchObject({ preset: "medium", ...PRESETS.medium });
    visitTier(visit, "?play&preset=nonsense");
    expect(visit.value.video.preset).toBe("low");
  });

  it("a graphics change made under a ?preset= tier is saved on top of that tier, and choosing that tier saves it", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const visit = new SettingsStore(storage);
    visitTier(visit, "?play&preset=low");
    expect(visit.tierUnsaved).toBe(true);
    visit.update({ video: { preset: "custom", fov: 100 } });
    expect(new SettingsStore(storage).value.video).toMatchObject({ ...PRESETS.low, preset: "custom", fov: 100 });
    expect(visit.tierUnsaved).toBe(false);

    kept.clear();
    const again = new SettingsStore(storage);
    visitTier(again, "?preset=ultra");
    expect(kept.size).toBe(0);
    again.applyPreset("ultra");
    expect(new SettingsStore(storage).value.video).toMatchObject({ preset: "ultra", ...PRESETS.ultra });
  });

  it("a tier Auto shows without saving is what a graphics row changes, and is not saved by itself", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    new SettingsStore(storage).autoPicked("medium", "another card");
    const visit = new SettingsStore(storage),
      before = kept.get("holdfast.port.settings");
    visit.showTier("low", true);
    expect(visit.value.video).toMatchObject({ preset: "low", auto: true });
    expect(kept.get("holdfast.port.settings")).toBe(before);
    visit.update({ video: { preset: "custom", sharpen: 0.33 } });
    expect(new SettingsStore(storage).value.video).toEqual(visit.value.video);
    expect(visit.value.video).toMatchObject({ ...PRESETS.low, preset: "custom", sharpen: 0.33, auto: false });
  });

  it("holds a saved picture setting to what the menu offers, one of the wrong kind to its tier's", () => {
    const low = { preset: "low", ...PRESETS.low };
    expect(
      stored({ ...low, exposure: "x", renderScale: null, anisotropy: 3, frameCap: 50, motionBlur: "1" }),
    ).toMatchObject({
      exposure: 1,
      renderScale: PRESETS.low.renderScale,
      anisotropy: PRESETS.low.anisotropy,
      frameCap: 0,
      motionBlur: PRESETS.low.motionBlur,
    });
    expect(
      stored({ ...low, exposure: 0, renderScale: 0, anisotropy: "16", frameCap: "60", motionBlur: -1 }),
    ).toMatchObject({
      exposure: 0.8,
      renderScale: 0.5,
      anisotropy: PRESETS.low.anisotropy,
      frameCap: 0,
      motionBlur: 0,
    });
    expect(stored({ ...low, renderScale: 50, motionBlur: 50 })).toMatchObject({ renderScale: 1, motionBlur: 1 });
    expect(
      stored({ ...low, exposure: 0.9, renderScale: 0.7, anisotropy: 16, frameCap: 144, motionBlur: 0.4 }),
    ).toMatchObject({ exposure: 0.9, renderScale: 0.7, anisotropy: 16, frameCap: 144, motionBlur: 0.4 });
  });

  it("takes the default for a field of the wrong kind in any section, and keeps the fields beside it", () => {
    const load = (doc: object) => new SettingsStore({ getItem: () => JSON.stringify(doc), setItem: () => {} }).value;
    const d = defaults(),
      kind = (v: unknown) => (Array.isArray(v) ? "list" : v === null ? "null" : typeof v);
    for (const section of ["video", "audio", "controls", "hud"] as const)
      for (const [k, was] of Object.entries(d[section])) {
        for (const bad of [5, {}, [], null, "zz", true]) {
          // autoCard is a card's name or null.
          if ((kind(bad) === kind(was) && typeof was !== "string") || (k === "autoCard" && kind(bad) === "string"))
            continue;
          const got = load({ video: { auto: true }, [section]: { ...d[section], [k]: bad } });
          expect(got[section], `${section}.${k} = ${JSON.stringify(bad)}`).toEqual(d[section]);
          expect(() => loadingTips(got.controls)).not.toThrow();
        }
      }
    for (const section of ["video", "audio", "controls", "hud"])
      for (const bad of [5, "zz", [1], null, true]) {
        const got = load({ controls: { invertY: true }, audio: { master: 0.3 }, [section]: bad });
        expect(got, `${section} = ${JSON.stringify(bad)}`).toEqual({
          ...d,
          controls: { ...d.controls, invertY: section !== "controls" },
          audio: { ...d.audio, master: section === "audio" ? d.audio.master : 0.3 },
        });
      }
  });

  it("takes the default for a key that is no text or a choice the game does not offer, a tiered one its tier's", () => {
    const load = (doc: object) => new SettingsStore({ getItem: () => JSON.stringify(doc), setItem: () => {} }).value;
    for (const bad of [5, {}, null, true]) {
      const { controls } = load({
        controls: { binds: { ...DEFAULT_BINDS, crouch: bad, jump: "KeyG", mantle: "KeyG" } },
      });
      expect(controls.binds).toEqual({ ...DEFAULT_BINDS, jump: "KeyG", mantle: "KeyG" });
      expect(() => loadingTips(controls)).not.toThrow();
    }
    expect(stored({ preset: "epic", auto: false })).toMatchObject({ preset: "medium", auto: false });
    expect(
      stored({ preset: "low", auto: false, textureSize: 777, gi: "full", aa: "msaa", sharpen: 9, scopeBlur: -1 }),
    ).toMatchObject({
      preset: "low",
      textureSize: PRESETS.low.textureSize,
      gi: PRESETS.low.gi,
      aa: PRESETS.low.aa,
      sharpen: 1,
      scopeBlur: 0,
    });
    expect(
      stored({ preset: "custom", auto: false, textureSize: 2048, gi: "off", aa: "off", sharpen: 0.2, scopeBlur: 0 }),
    ).toMatchObject({ preset: "custom", textureSize: 2048, gi: "off", aa: "off", sharpen: 0.2, scopeBlur: 0 });
    expect(load({ controls: { verticalSensitivity: -3 } }).controls.verticalSensitivity).toBe(0.5);
    expect(load({ hud: { accent: [1, 2, 900] } }).hud.accent).toEqual(defaults().hud.accent);
  });

  it("auto-reload is on by default, on for a save without it, and a switch off is kept", () => {
    const kept = new Map<string, string>([["holdfast.port.settings", JSON.stringify({ controls: { invertY: true } })]]);
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    expect(defaults().controls.autoReload).toBe(true);
    const visit = new SettingsStore(storage);
    expect(visit.value.controls.autoReload).toBe(true);
    visit.update({ controls: { autoReload: false } });
    expect(new SettingsStore(storage).value.controls).toMatchObject({ autoReload: false, invertY: true });
  });

  it("keeps a copy of text it cannot read before anything is saved over it, and none of text it can", () => {
    const KEY = "holdfast.port.settings",
      kept = new Map([[KEY, '{"video":{"fov":9']]);
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const visit = new SettingsStore(storage);
    expect(visit.value).toEqual(defaults());
    visit.autoPicked("low", "a card");
    expect(kept.get(unreadKey(KEY))).toBe('{"video":{"fov":9');
    expect(new SettingsStore(storage).value.video.preset).toBe("low");
    expect(kept.size).toBe(2);
    expect(
      new SettingsStore({
        getItem: () => "{",
        setItem: () => {
          throw new Error("full");
        },
      }).value,
    ).toEqual(defaults());
  });

  it("writes nothing over text it cannot read until a copy of it is kept", () => {
    const KEY = "holdfast.port.settings",
      kept = new Map([[KEY, '{"video":{"fov":9']]);
    let full = true;
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (full && k !== KEY) throw new Error("full");
        kept.set(k, v);
      },
    };
    const visit = new SettingsStore(storage);
    visit.autoPicked("low", "a card");
    expect(visit.value.video.preset).toBe("low");
    expect([...kept]).toEqual([[KEY, '{"video":{"fov":9']]);
    full = false;
    visit.update({ video: { fov: 100 } });
    expect(kept.get(unreadKey(KEY))).toBe('{"video":{"fov":9');
    expect(new SettingsStore(storage).value.video).toMatchObject({ preset: "low", fov: 100 });
  });

  it("notes which sections of a save it could not read, and none for a new player or one unknown value", () => {
    const lost = (raw: string | null) =>
      new SettingsStore({ getItem: (k) => (k === "holdfast.port.settings" ? raw : null), setItem: () => {} }).defaulted;
    for (const raw of ['{"video":{"fov":9', "[]", "null"])
      expect(lost(raw), raw).toEqual(["video", "audio", "controls", "hud"]);
    expect(lost('{"video":[1],"hud":5,"audio":{}}')).toEqual(["video", "hud"]);
    for (const raw of [null, "{}", '{"video":{"preset":"epic"}}']) expect(lost(raw), String(raw)).toEqual([]);
  });

  it("keeps a copy of a save, or a section of one, that is no object, and none for one unknown value or a missing section", () => {
    const KEY = "holdfast.port.settings";
    const copyOf = (raw: string) => {
      const kept = new Map([[KEY, raw]]);
      new SettingsStore({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) }).update({
        audio: { master: 0.4 },
      });
      expect(JSON.parse(kept.get(KEY)!).audio.master, raw).toBe(0.4);
      return kept.get(unreadKey(KEY));
    };
    for (const raw of ["[]", "5", "null", '"text"', '{"video":[1],"hud":{}}', '{"controls":5}', '{"audio":null}'])
      expect(copyOf(raw), raw).toBe(raw);
    for (const raw of ["{}", '{"video":{"preset":"epic"}}', '{"controls":{"invertY":7}}'])
      expect(copyOf(raw), raw).toBeUndefined();
  });

  it("takes a change for this visit without saving it, and a later saved change does not carry it into storage", () => {
    const kept = new Map<string, string>(),
      KEY = "holdfast.port.settings";
    const storage = {
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => void kept.set(k, v),
      },
      store = new SettingsStore(storage);
    const was = store.value.video.gi,
      other = was === "off" ? "ao" : "off";
    let told = 0;
    store.subscribe(() => told++);
    store.update({ video: { gi: other } }, false);
    expect([store.value.video.gi, told, kept.has(KEY)]).toEqual([other, 1, false]);
    store.update({ audio: { ...store.value.audio } });
    expect(store.value.video.gi).toBe(other);
    expect(JSON.parse(kept.get(KEY)!).video.gi).toBe(was);
    // The next visit starts from what was saved.
    expect(new SettingsStore(storage).value.video.gi).toBe(was);
  });

  it("a first visit is on Auto at medium, with no card scored yet; a card with no name is scored once", () => {
    expect(stored(null)).toMatchObject({ preset: "medium", auto: true, autoCard: null });
    expect(autoDue(stored(null), "")).toBe(true);
    expect(autoDue({ ...stored(null), autoCard: "" }, "")).toBe(false);
    expect(autoDue({ ...stored(null), autoCard: "" }, "apple metal-3")).toBe(true);
    expect(autoDue({ ...stored(null), auto: false }, "")).toBe(false);
  });

  it("a change that is not a tier, on a ?preset= visit, saves neither that tier nor an end to Auto", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const visit = new SettingsStore(storage);
    visit.autoPicked("high", "apple metal-3");
    visitTier(visit, "?play&preset=low");
    visit.update({ video: { fov: 100, exposure: 0.9 } });
    expect(new SettingsStore(storage).value.video).toMatchObject({
      preset: "high",
      ...PRESETS.high,
      auto: true,
      fov: 100,
    });
    expect(visit.value.video.preset).toBe("low");
  });

  it("Auto's pick is kept with the card it scored, and choosing a tier in the menu ends Auto for good", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const first = new SettingsStore(storage);
    first.autoPicked("high", "nvidia ampere");
    expect(new SettingsStore(storage).value.video).toMatchObject({
      preset: "high",
      ...PRESETS.high,
      auto: true,
      autoCard: "nvidia ampere",
    });
    first.applyPreset("low");
    expect(new SettingsStore(storage).value.video).toMatchObject({ preset: "low", auto: false });
    first.update({ video: { renderScale: 0.8, preset: "custom" } });
    expect(new SettingsStore(storage).value.video.auto).toBe(false);
  });

  it("choosing Auto again forgets the card, so the next load scores it afresh; a sound change keeps Auto", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const store = new SettingsStore(storage);
    store.autoPicked("high", "nvidia ampere");
    store.applyPreset("ultra");
    store.chooseAuto();
    store.update({ audio: { master: 0.3 } });
    expect(new SettingsStore(storage).value.video).toMatchObject({ preset: "ultra", auto: true, autoCard: null });
  });

  it("a ?preset= tier shows for the visit without ending the saved Auto", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    const visit = new SettingsStore(storage);
    visit.autoPicked("medium", "apple metal-3");
    visitTier(visit, "?play&preset=low");
    expect(visit.value.video.preset).toBe("low");
    expect(new SettingsStore(storage).value.video).toMatchObject({ preset: "medium", auto: true });
  });
});

describe("what play is built from at load", () => {
  it("changes with the tier, the texture size, the filtering and the keys, and not with what play applies live", () => {
    const store = new SettingsStore(null),
      at = () => loadedFrom(store.value),
      from = at();
    store.update({ video: { showFps: true, fov: 100 }, audio: { master: 0.3 }, hud: { feedLines: 2 } });
    expect(at()).toBe(from);
    for (const patch of [
      { video: { textureSize: 512 as const } },
      { video: { anisotropy: 2 as const } },
      { controls: { binds: { ...DEFAULT_BINDS, jump: "KeyJ" } } },
    ]) {
      const s = new SettingsStore(null),
        was = loadedFrom(s.value);
      s.update(patch);
      expect(loadedFrom(s.value)).not.toBe(was);
    }
    store.applyPreset("low");
    expect(at()).not.toBe(from);
  });
});

describe("the sharp defaults", () => {
  it("medium draws every pixel, and a save keeps no grain, darkened corners of its own or colour fringe", () => {
    expect(stored(null)).toMatchObject({ preset: "medium", renderScale: 1, grain: 0, chromaticAberration: 0 });
    for (const vignette of [0, 4])
      expect(stored({ preset: "high", grain: 0.35, vignette, chromaticAberration: 0.25, fov: 100 })).toMatchObject({
        grain: 0,
        vignette: defaults().video.vignette,
        chromaticAberration: 0,
        fov: 100,
      });
  });
});

describe("the settings page fields", () => {
  const load = (saved: object) => new SettingsStore({ getItem: () => JSON.stringify(saved), setItem: () => {} }).value;

  it("keeps every bus volume, the hit sound volume, the output and mute when hidden for the next visit", () => {
    const kept = new Map<string, string>(),
      storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const mix = {
      master: 0.4,
      sfx: 0.5,
      interface: 0.35,
      ambience: 0.25,
      hitVolume: 0.6,
      output: "night" as const,
      muteOnBlur: false,
    };
    new SettingsStore(storage).update({ audio: mix });
    expect(new SettingsStore(storage).value.audio).toMatchObject(mix);
  });

  it("loads and changes the sound settings as they play: levels held in 0 to 1, a known output, real switches, nothing else kept", () => {
    const d = defaults().audio;
    const old = load({
      audio: {
        master: 3,
        sfx: "loud",
        hitVolume: -1,
        output: "tv",
        hitSounds: "yes",
        muteOnBlur: 0,
        hrtf: false,
        music: 3,
        ui: 0.8,
        interface: 7,
        ambience: -2,
      },
    });
    expect(old.audio).toEqual({
      master: 1,
      sfx: d.sfx,
      interface: 1,
      ambience: 0,
      music: 1,
      hitVolume: 0,
      output: "headphones",
      hitSounds: d.hitSounds,
      muteOnBlur: d.muteOnBlur,
      hrtf: false,
    });
    const store = new SettingsStore({ getItem: () => null, setItem: () => {} });
    store.update({ audio: { master: Number.NaN, sfx: 2 } });
    expect([store.value.audio.master, store.value.audio.sfx]).toEqual([d.master, 1]);
    expect(load({ audio: { music: 0.3 } }).audio.music).toBe(0.3);
    // 0.5 was the first level, and saved with whatever else they set. Whoever chooses it since then keeps it.
    expect(load({ audio: { music: 0.5 }, controls: { bindsVersion: 3 } }).audio.music).toBe(d.music);
    expect(load({ audio: { music: 0.5 }, controls: { bindsVersion: defaults().controls.bindsVersion } }).audio.music).toBe(0.5);
    store.update({ audio: { music: -1 } });
    expect(store.value.audio.music).toBe(0);
  });

  it("a save with only some settings keeps those, takes the default for the rest, and drops what the page does not read", () => {
    const some = load({
        video: { preset: "high", fov: 100, showFps: true },
        audio: { master: 0.5 },
        controls: { sensitivity: 2, toggleCrouch: true, binds: { jump: "KeyK" } },
      }),
      d = defaults();
    expect(some.video).toEqual({ ...d.video, preset: "high", ...PRESETS.high, fov: 100, showFps: true });
    expect(some.audio).toEqual({ ...d.audio, master: 0.5 });
    expect(some.controls).toEqual({ ...d.controls, toggleCrouch: true, binds: { ...DEFAULT_BINDS, jump: "KeyK" } });
    expect(some.hud).toEqual(d.hud);
  });
  it("a saved look figure off the scale or off its step loads held to 1 to 100 and whole, and one not a number takes 50", () => {
    expect(load({ controls: { hipLook: 0, aimLook: 250 } }).controls).toMatchObject({ hipLook: 1, aimLook: 100 });
    expect(load({ controls: { hipLook: 37.6, aimLook: 70 } }).controls).toMatchObject({ hipLook: 38, aimLook: 70 });
    expect(load({ controls: { hipLook: "x", aimLook: null } }).controls).toMatchObject({ hipLook: 50, aimLook: 50 });
  });
  it("a hud change is saved and read back by the next visit", () => {
    const kept = new Map<string, string>(),
      storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    new SettingsStore(storage).update({ hud: { feedLines: 2, crosshair: [255, 0, 0] } });
    expect(new SettingsStore(storage).value.hud).toMatchObject({ feedLines: 2, crosshair: [255, 0, 0] });
  });
  it("sound captions and the colour-blind palette start off, are kept for the next visit, and a bad save is taken back to off", () => {
    expect(defaults().hud).toMatchObject({ captions: false, palette: "off" });
    const kept = new Map<string, string>(),
      storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    for (const palette of PALETTES) {
      new SettingsStore(storage).update({ hud: { captions: true, palette } });
      expect(new SettingsStore(storage).value.hud).toMatchObject({ captions: true, palette });
    }
    kept.set("holdfast.port.settings", JSON.stringify({ hud: { captions: "yes", palette: "sepia" } }));
    expect(new SettingsStore(storage).value.hud).toMatchObject({ captions: false, palette: "off" });
  });

  it("the crosshair's shape starts at the game's own look, and a change is kept for the next visit", () => {
    expect(defaults().hud).toMatchObject({
      crosshair: [61, 255, 122],
      crosshairAlpha: 1,
      crosshairLength: 7,
      crosshairGap: 4,
      crosshairThickness: 2,
      crosshairDot: false,
      crosshairOutline: true,
      crosshairOutlineWidth: 1,
    });
    const kept = new Map<string, string>(),
      storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const shape = {
      crosshairLength: 12,
      crosshairGap: 0,
      crosshairThickness: 1,
      crosshairDot: true,
      crosshairOutline: false,
      crosshairOutlineWidth: 3,
      crosshair: [60, 230, 255] as [number, number, number],
      crosshairAlpha: 0.6,
    };
    new SettingsStore(storage).update({ hud: shape });
    expect(new SettingsStore(storage).value.hud).toMatchObject(shape);
  });

  it("a crosshair size out of its range is taken back into it and to whole px; one of the wrong kind is its default", () => {
    const hud = (h: object) => load({ hud: h }).hud,
      d = defaults().hud;
    expect(
      hud({ crosshairLength: 99, crosshairGap: -3, crosshairThickness: 0, crosshairOutlineWidth: 9 }),
    ).toMatchObject({
      crosshairLength: CROSSHAIR_PX.crosshairLength[1],
      crosshairGap: 0,
      crosshairThickness: 1,
      crosshairOutlineWidth: CROSSHAIR_PX.crosshairOutlineWidth[1],
    });
    expect(
      hud({ crosshairLength: 5.6, crosshairGap: "wide", crosshairDot: "yes", crosshairOutline: null }),
    ).toMatchObject({ crosshairLength: 6, crosshairGap: d.crosshairGap, crosshairDot: false, crosshairOutline: true });
    const store = new SettingsStore(null);
    store.update({ hud: { crosshairThickness: 40 } });
    expect(store.value.hud.crosshairThickness).toBe(CROSSHAIR_PX.crosshairThickness[1]);
  });

  it("a crosshair colour or opacity of the wrong kind is its default; an opacity out of range is taken back into it", () => {
    const hud = (h: object) => load({ hud: h }).hud,
      d = defaults().hud;
    for (const bad of [null, "red", "#3dff7a", [1, 2], [0, 0, 300], [0, -1, 0], [0, 0.5, 0], [0, "a", 0], {}])
      expect(hud({ crosshair: bad }).crosshair).toEqual(d.crosshair);
    expect(hud({ crosshair: [255, 230, 60] }).crosshair).toEqual([255, 230, 60]);
    for (const bad of [null, "0.5", true, {}])
      expect(hud({ crosshairAlpha: bad }).crosshairAlpha).toBe(d.crosshairAlpha);
    expect([0, 3, 0.4].map((a) => hud({ crosshairAlpha: a }).crosshairAlpha)).toEqual([
      CROSSHAIR_ALPHA[0],
      CROSSHAIR_ALPHA[1],
      0.4,
    ]);
    const store = new SettingsStore(null);
    store.update({ hud: { crosshair: null as never, crosshairAlpha: "x" as never } });
    expect(store.value.hud).toMatchObject({ crosshair: d.crosshair, crosshairAlpha: d.crosshairAlpha });
  });

  it("a save without the HUD scale takes its default; one out of range is taken back into it", () => {
    const hud = (h: object) => load({ hud: h }).hud;
    expect(hud({ feedLines: 3 })).toMatchObject({ feedLines: 3, scale: 1 });
    expect(hud({ scale: 1.1 })).toMatchObject({ scale: 1.1 });
    expect(hud({ scale: 9 }).scale).toBe(HUD_SCALE_RANGE[1]);
    expect(hud({ scale: 0.1 }).scale).toBe(0.75);
    expect(hud({ scale: "big" }).scale).toBe(1);
    expect(hud({ feedLines: 3 }).mapScale).toBe(1);
    expect(hud({ mapScale: 9 }).mapScale).toBe(MAP_SCALE_RANGE[1]);
    expect(hud({ mapScale: null }).mapScale).toBe(1);
  });

  it("kill feed lines: a save past the feed's five is taken back to five, a whole number, and one not a number is the default", () => {
    const lines = (n: unknown) => load({ hud: { feedLines: n } }).hud.feedLines;
    expect([lines(8), lines(5), lines(0), lines(-2), lines(2.6), lines("x")]).toEqual([
      5,
      5,
      0,
      0,
      3,
      defaults().hud.feedLines,
    ]);
    expect(FEED_LINES_RANGE).toEqual([0, 5]);
  });

  it("the red dot size: a save without it is its own size; one out of range or not a number is held to it", () => {
    const hud = (h: object) => load({ hud: h }).hud;
    expect(defaults().hud.reticleSize).toBe(1);
    expect(hud({ feedLines: 3 }).reticleSize).toBe(1);
    expect(hud({ reticleSize: 1.35 }).reticleSize).toBe(1.35);
    expect(hud({ reticleSize: 9 }).reticleSize).toBe(RETICLE_SIZE_RANGE[1]);
    expect(hud({ reticleSize: 0.1 }).reticleSize).toBe(RETICLE_SIZE_RANGE[0]);
    expect(hud({ reticleSize: "big" }).reticleSize).toBe(1);
    const store = new SettingsStore(null);
    store.update({ hud: { reticleSize: 3 } });
    expect(store.value.hud.reticleSize).toBe(RETICLE_SIZE_RANGE[1]);
  });

  it("a HUD or map scale written from outside the menu is held in its range at once; one not a number is 1", () => {
    const store = new SettingsStore(null);
    store.update({ hud: { scale: 7, mapScale: 0 } });
    expect([store.value.hud.scale, store.value.hud.mapScale]).toEqual([HUD_SCALE_RANGE[1], MAP_SCALE_RANGE[0]]);
    store.update({ hud: { scale: NaN, mapScale: "big" as never } });
    expect([store.value.hud.scale, store.value.hud.mapScale]).toEqual([1, 1]);
  });
});

describe("look sensitivity", () => {
  it("defaults to 50 from the hip and aimed, and 50 turns 0.0022 rad a count", () => {
    const c = defaults().controls;
    expect([c.hipLook, c.aimLook]).toEqual([50, 50]);
    expect(lookScale(c, "hip")[0]).toBeCloseTo(0.0022, 12);
  });
  it("hip and aim each read their own figure, then the vertical multiplier, and invert flips up and down only", () => {
    const c = { ...defaults().controls, hipLook: 100, aimLook: 10, verticalSensitivity: 0.5, invertY: true };
    const [hx, hy] = lookScale(c, "hip"),
      [ax, ay] = lookScale(c, "aim");
    [
      [hx, 0.0044],
      [hy, -0.0022],
      [ax, 0.00044],
      [ay, -0.00022],
    ].forEach(([got, want]) => expect(got).toBeCloseTo(want, 12));
  });
  const c = defaults().controls;
  it("the same figure turns as far a count from the hip and aimed, in step with the figure", () => {
    for (const n of [1, 17, 50, 73, 100]) {
      const s = { ...c, hipLook: n, aimLook: n };
      for (const aim of ["hip", "aim"] as const)
        expect(lookScale(s, aim)[0], `${n} ${aim}`).toBeCloseTo((0.0022 * n) / 50, 15);
    }
  });
});

describe("rebinding", () => {
  const ok = (r: ReturnType<typeof rebind>) => {
    if (!("binds" in r)) throw new Error(r.refused);
    return r;
  };
  it("a key in use does both actions and says so; no other action moves", () => {
    const r = ok(rebind(DEFAULT_BINDS, "crouch", "KeyR"));
    expect(r.binds).toEqual({ ...DEFAULT_BINDS, crouch: "KeyR" });
    expect(r.said).toBe("Crouch now on KeyR; KeyR also does Reload.");
  });
  it("two actions on one key: a press or a hold of it works both", () => {
    const r = ok(rebind(DEFAULT_BINDS, "right", "KeyR")),
      held = new Set(["KeyR"]);
    expect(actionsOn(r.binds, "KeyR")).toEqual(["right", "reload"]);
    expect([
      bindIs(r.binds, "right", "KeyR"),
      bindIs(r.binds, "reload", "KeyR"),
      bindHeld(held, r.binds, "right"),
      bindHeld(held, r.binds, "reload"),
    ]).toEqual([true, true, true, true]);
    const two = ok(rebind(DEFAULT_BINDS, second("right"), "KeyR"));
    expect(keysOf(two.binds, "right")).toEqual(["KeyD", "KeyR"]);
    expect(two.said).toBe("Move right's second key now on KeyR; KeyR also does Reload.");
  });
  it("refuses each pair one press cannot do, or where it would undo or stop the other, either way round, with its reason", () => {
    expect(rebind(DEFAULT_BINDS, "back", "KeyW")).toEqual({
      refused:
        "KeyW is Move forward's, and Move back and Move forward pull opposite ways. Take it off Move forward first",
    });
    const pairs = [
      ["forward", "back", "pull opposite ways"],
      ["left", "right", "pull opposite ways"],
      ["reticleNext", "reticlePrev", "pull opposite ways"],
      ["jump", "crouch", "a jump stands the body up"],
      ["sprint", "crouch", "a sprint needs the body standing"],
      ["sprint", "walk", "two speeds"],
      ["sprint", "fire", "firing stops a sprint"],
      ["sprint", "ads", "aiming stops a sprint"],
    ];
    for (const [a, b, why] of pairs)
      for (const [x, y] of [
        [a, b],
        [b, a],
      ])
        for (const slot of [x, second(x)])
          expect(rebind(DEFAULT_BINDS, slot, DEFAULT_BINDS[y]), `${slot} on ${y}`).toEqual({
            refused: expect.stringContaining(why),
          });
  });
  it("refuses rejoin a wheel turn, which cannot press it, and takes a mouse button", () => {
    for (const [slot, code] of [
      ["rejoin", "WheelUp"],
      [second("rejoin"), "WheelDown"],
    ])
      expect(rebind(DEFAULT_BINDS, slot, code), slot).toMatchObject({
        refused: expect.stringContaining("a wheel turn can't do that"),
      });
    expect(rebind(DEFAULT_BINDS, "rejoin", "Mouse4")).toHaveProperty("binds.rejoin", "Mouse4");
  });
  it("the first and the second key both work the action, alone or together", () => {
    const b = ok(rebind(DEFAULT_BINDS, second("fire"), "KeyK")).binds;
    expect([
      bindIs(b, "fire", "Mouse0"),
      bindIs(b, "fire", "KeyK"),
      bindIs(b, "fire", "KeyL"),
      bindIs(b, "fire", ""),
    ]).toEqual([true, true, false, false]);
    expect([
      bindHeld(new Set(["KeyK"]), b, "fire"),
      bindHeld(new Set(["Mouse0"]), b, "fire"),
      bindHeld(new Set(), b, "fire"),
    ]).toEqual([true, true, false]);
    expect(keysOf(DEFAULT_BINDS, "fire")).toEqual(["Mouse0"]);
  });
  it("jump takes climb over along on its second key too, unless climb over has its own", () => {
    const b = ok(rebind(DEFAULT_BINDS, second("jump"), "KeyK")).binds;
    expect([b[second("jump")], b[second("mantle")], bindHeld(new Set(["KeyK"]), b, "mantle")]).toEqual([
      "KeyK",
      "KeyK",
      true,
    ]);
    const own = ok(rebind(DEFAULT_BINDS, second("mantle"), "KeyL")).binds;
    expect(ok(rebind(own, second("jump"), "KeyK")).binds).toMatchObject({
      [second("jump")]: "KeyK",
      [second("mantle")]: "KeyL",
    });
    // Jump's two keys changing places take climb over's along.
    const swapped = ok(rebind(b, "jump", "KeyK")).binds;
    expect([keysOf(swapped, "jump"), keysOf(swapped, "mantle")]).toEqual([
      ["KeyK", "Space"],
      ["KeyK", "Space"],
    ]);
  });
  it("after any two rebinds, no key holds a pair that cannot share it", () => {
    const slots = [
      "forward",
      "back",
      "left",
      "right",
      "jump",
      "mantle",
      "crouch",
      "sprint",
      "walk",
      "fire",
      "reload",
    ].flatMap((a) => [a, second(a)]);
    const codes = ["KeyW", "KeyS", "KeyA", "KeyD", "Space", "KeyC", "ShiftLeft", "AltLeft", "Mouse0", "KeyR", "KeyK"];
    for (const a of slots)
      for (const c of codes) {
        const one = rebind(DEFAULT_BINDS, a, c);
        if (!("binds" in one)) continue;
        for (const b of slots)
          for (const d of codes) {
            const two = rebind(one.binds, b, d);
            if (!("binds" in two)) continue;
            for (const k of codes) {
              const on = actionsOn(two.binds, k);
              if (on.some((x, n) => on.slice(n + 1).some((y) => apart(x, y))))
                throw new Error(`${a} on ${c}, then ${b} on ${d}: ${k} does ${on}`);
            }
          }
      }
  }, 30_000);
  it("jump takes climb over along while they share a key; climb over moved alone parts from it and joins again", () => {
    expect(ok(rebind(DEFAULT_BINDS, "jump", "KeyK")).binds).toMatchObject({ jump: "KeyK", mantle: "KeyK" });
    const parted = ok(rebind(DEFAULT_BINDS, "mantle", "KeyK"));
    expect([parted.binds.jump, parted.binds.mantle]).toEqual(["Space", "KeyK"]);
    expect(parted.said).toBe("Climb over now on KeyK; Jump stays on Space.");
    expect(ok(rebind(parted.binds, "mantle", "Space")).binds).toEqual(DEFAULT_BINDS);
    expect(ok(rebind(DEFAULT_BINDS, "mantle", "Space")).binds).toEqual(DEFAULT_BINDS);
  });
  it("a key that is already the action's other one changes places with it", () => {
    const b = ok(rebind(DEFAULT_BINDS, second("reload"), "KeyK")).binds;
    const r = ok(rebind(b, "reload", "KeyK"));
    expect(keysOf(r.binds, "reload")).toEqual(["KeyK", "KeyR"]);
    expect(r.said).toBe("Reload now on KeyK; its second key is now KeyR.");
  });
  it("a key is taken off one action of several by clearing it there", () => {
    const b = ok(rebind(DEFAULT_BINDS, "right", "KeyR")).binds;
    const r = ok(unbind(b, "right"));
    expect([r.binds.right, r.binds.reload, r.said]).toEqual(["", "KeyR", "Move right's first key, KeyR, is cleared."]);
    expect(ok(unbind(r.binds, "right")).said).toBe("Move right has no first key.");
  });
  it("each action works on its default key, and on the key it is moved to instead", () => {
    expect(
      [
        ["scoreboard", "Tab"],
        ["rejoin", "Enter"],
        ["rejoin", "NumpadEnter"],
        ["reticleNext", "PageUp"],
        ["reticlePrev", "PageDown"],
      ].every(([a, c]) => bindIs(DEFAULT_BINDS, a, c)),
    ).toBe(true);
    const moved = [
      ["scoreboard", "KeyK"],
      ["rejoin", "KeyL"],
      ["reticleNext", "Mouse3"],
      [second("reload"), "Mouse4"],
    ].reduce((b, [a, c]) => ok(rebind(b, a, c)).binds, DEFAULT_BINDS);
    expect([
      bindIs(moved, "scoreboard", "KeyK"),
      bindIs(moved, "scoreboard", "Tab"),
      bindIs(moved, "reload", "KeyR"),
      bindIs(moved, "reload", "Mouse4"),
    ]).toEqual([true, false, true, true]);
    expect([
      bindIs(moved, "rejoin", "KeyL"),
      bindIs(moved, "rejoin", "Enter"),
      bindIs(moved, "rejoin", "NumpadEnter"),
      moved.reticleNext,
    ]).toEqual([true, false, true, "Mouse3"]);
  });
  it("a save keeps the keys of the actions the game reads, first and second, and the rest take their defaults", () => {
    const binds = (saved: object) =>
      new SettingsStore({ getItem: () => JSON.stringify({ controls: { binds: saved } }), setItem: () => {} }).value
        .controls.binds;
    expect(binds({ use: "KeyF", reload: "KeyK", forward: "ArrowUp" })).toEqual({
      ...DEFAULT_BINDS,
      reload: "KeyK",
      forward: "ArrowUp",
    });
    expect(binds({ [second("fire")]: "KeyF", crouch: "" })).toEqual({
      ...DEFAULT_BINDS,
      [second("fire")]: "KeyF",
      crouch: "",
    });
  });
  it("every action has a row, a label and a second key, empty but for rejoin", () => {
    expect([...ACTIONS].sort()).toEqual(Object.keys(BIND_LABELS).sort());
    expect(Object.keys(DEFAULT_BINDS).sort()).toEqual([...ACTIONS, ...ACTIONS.map(second)].sort());
    expect(ACTIONS.filter((a) => DEFAULT_BINDS[second(a)]).map((a) => [a, DEFAULT_BINDS[second(a)]])).toEqual([
      ["rejoin", "NumpadEnter"],
    ]);
  });
  it("keeps Escape for the menu and the browser's own keys, and nothing else", () => {
    expect(rebind(DEFAULT_BINDS, "reload", "Escape")).toEqual({ refused: "Escape is kept for the menu" });
    expect(rebind(DEFAULT_BINDS, second("reload"), "Escape")).toEqual({ refused: "Escape is kept for the menu" });
    expect(rebind(DEFAULT_BINDS, "reload", "F11")).toMatchObject({ refused: expect.stringContaining("browser") });
    expect(Object.keys(FIXED_KEYS).sort()).toEqual(["Escape", "F10", "F11", "F12", "F9", "MetaLeft", "MetaRight"]);
  });
  it("a save keeps a bind version higher than the page has, and a lower one is raised to it", () => {
    const at = (bindsVersion: number) =>
      new SettingsStore({
        getItem: () => JSON.stringify({ controls: { binds: DEFAULT_BINDS, bindsVersion } }),
        setItem: () => {},
      });
    expect(at(5).value.controls.bindsVersion).toBe(5);
    expect(at(0).value.controls.bindsVersion).toBe(defaults().controls.bindsVersion);
  });
});

describe("brightness", () => {
  it("only darkens: a save or a change above the presets' exposure is held to it", () => {
    const s = new SettingsStore({ getItem: () => JSON.stringify({ video: { exposure: 1.2 } }), setItem: () => {} });
    expect(s.value.video.exposure).toBe(1);
    s.update({ video: { exposure: 1.15 } });
    expect(s.value.video.exposure).toBe(1);
    s.update({ video: { exposure: 0.85 } });
    expect(s.value.video.exposure).toBe(0.85);
  });
});

describe("cover a body hides behind", () => {
  it("ferns and shrubs stand at the same places, sizes and reach on every preset and custom; only the grass fill differs", () => {
    const presets = [...Object.keys(PRESETS), "custom", "unknown"],
      cells = new Map<number, number[][]>();
    for (let x = -120; x < 120; x += 3)
      for (let z = -120; z < 120; z += 3) {
        const key = Math.floor(x / COVER_CELL) * 4096 + Math.floor(z / COVER_CELL);
        cells.set(key, [
          ...(cells.get(key) ?? []),
          [
            2 + (Math.abs(x + z) % 2),
            x + 0.7,
            0,
            z + 0.3,
            x * 0.1,
            1 + (z % 5) * 0.05,
            ((((x * 7 + z * 13) % 100) + 100) % 100) / 100,
          ],
        ]);
      }
    const placed = (preset: string) => {
      const { reach, plantReach } = coverFor(preset),
        sizes = Float64Array.from([1, 1, 0.6, 1.6, 0.6, 1.6]);
      const matrices = Array.from(sizes, () => new Float32Array(30000 * 16)),
        grows = Array.from(sizes, () => new Float32Array(30000 * 4)),
        counts = new Int32Array(6);
      fillCover(
        new Map(),
        packCover(cells, plantReach),
        5,
        -3,
        reach,
        plantReach,
        sizes,
        matrices,
        grows,
        counts,
        30000,
        PLANT_FAR,
      );
      return {
        reach,
        plantReach,
        plants: [2, 3, 4, 5].map((k) => [
          counts[k],
          [...matrices[k].subarray(0, counts[k] * 16)],
          [...grows[k].subarray(0, counts[k] * 4)],
        ]),
      };
    };
    const high = placed("high");
    expect(high.plants.reduce((n, [c]) => n + (c as number), 0)).toBeGreaterThan(1000);
    for (const p of presets) expect(placed(p), p).toEqual(high);
    expect(coverFor("low").grassShare).toBeLessThan(coverFor("ultra").grassShare);
    // The settings keep no preset chosen before custom, so custom and unknown fill in as the default preset does.
    for (const p of ["custom", "unknown"]) expect(coverFor(p).grassShare, p).toBe(coverFor("medium").grassShare);
  });
});

describe("keys the browser acts on", () => {
  it("refuses Cmd and F9 to F12, and takes Ctrl", () => {
    for (const code of ["ControlLeft", "ControlRight"])
      expect(rebind(DEFAULT_BINDS, "crouch", code)).toHaveProperty("binds.crouch", code);
    for (const code of ["MetaLeft", "MetaRight", "F9", "F10", "F11", "F12"])
      expect(rebind(DEFAULT_BINDS, "crouch", code)).toHaveProperty("refused");
  });
});

describe("sliders", () => {
  it("take a typed value onto the slider's range and step", () => {
    expect([
      onStep(SENSITIVITY, 250),
      onStep(SENSITIVITY, 0),
      onStep(SENSITIVITY, -3),
      onStep(SENSITIVITY, 37.6),
      onStep(SENSITIVITY, 50),
    ]).toEqual([100, 1, 1, 38, 50]);
    expect(onStep(VERTICAL, 0.123)).toBe(0.5);
  });
});

describe("the crosshair colour typed", () => {
  it("reads six or three hex digits, with or without #, and refuses the rest", () => {
    expect(parseHex("#3dff7a")).toEqual([61, 255, 122]);
    expect(parseHex(" 3F7 ")).toEqual([51, 255, 119]);
    for (const bad of ["", "#12345", "zzzzzz", "#1234567", "red"]) expect(parseHex(bad)).toBeNull();
    expect(toHex([61, 255, 122])).toBe("#3dff7a");
  });
});

describe("the Keys tab", () => {
  const rows = KEY_GROUPS.flatMap((g) => g.rows);
  it("lists every bound action once", () => {
    const bound = rows.filter((r): r is string => typeof r === "string");
    expect([...bound].sort()).toEqual([...ACTIONS].sort());
    for (const a of bound) expect(BIND_LABELS[a]).toBeTruthy();
  });
  it("lists the scoreboard, rejoin and the red dot as rows to rebind; only the menu is a fixed one", () => {
    for (const a of ["scoreboard", "rejoin", "reticleNext", "reticlePrev"]) expect(rows, a).toContain(a);
    expect(rows.filter((r) => typeof r !== "string")).toEqual([{ label: "Menu", keys: ["Escape"] }]);
  });
  it("lists every key the game reads itself, and nothing the game does not keep", () => {
    const fixed = rows.flatMap((r) => (typeof r === "string" ? [] : r.keys));
    for (const [code, what] of Object.entries(FIXED_KEYS))
      if (!what.startsWith("the browser")) expect(fixed, code).toContain(code);
    for (const code of fixed) expect(FIXED_KEYS[code], code).toBeTruthy();
  });
});

describe("a slider moved by the arrow keys", () => {
  it("moves the value by at least one step of its rounding, both ways, across the whole range", () => {
    for (const scale of [SENSITIVITY, VERTICAL, { min: 0, max: 1, step: 0.01 }, { min: 0, max: 8, step: 1 }]) {
      for (let k = 0; ; k++) {
        const v = onStep(scale, scale.min + k * scale.step);
        if (v > scale.max) break;
        if (v < scale.max) expect(keyStep(scale, v, 1) - v, `${v} up`).toBeGreaterThanOrEqual(scale.step - 1e-9);
        if (v > scale.min) expect(v - keyStep(scale, v, -1), `${v} down`).toBeGreaterThanOrEqual(scale.step - 1e-9);
        if (v === scale.max) break;
      }
    }
  });
});

describe("the red dot preference", () => {
  const store = (kept: Map<string, string>) =>
    new SettingsStore({
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    });
  const saving = (hud: object) =>
    store(new Map([["holdfast.port.settings", JSON.stringify({ hud })]])).value.hud.reticle;

  it("starts at the workshop default and is kept between visits", () => {
    const kept = new Map<string, string>();
    expect(store(kept).value.hud.reticle).toEqual({ reticle: "dot", colour: "red", brightness: 6 });
    store(kept).update({ hud: { reticle: { reticle: "ring", colour: "cyan", brightness: 10 } } });
    expect(store(kept).value.hud.reticle).toEqual({ reticle: "ring", colour: "cyan", brightness: 10 });
  });

  it("takes the default in place of a saved preference that is not valid, and drops what no setting reads", () => {
    const d = { reticle: "dot", colour: "red", brightness: 6 };
    for (const bad of [
      { reticle: "star", colour: "red", brightness: 6 },
      { reticle: "ring", colour: "pink", brightness: 6 },
      { reticle: "ring", colour: "red", brightness: 11 },
      { reticle: "ring", colour: "red", brightness: 0 },
      { reticle: "ring", colour: "red", brightness: 5.5 },
      { reticle: "ring", colour: "red", brightness: "6" },
      "ring",
      null,
      7,
    ])
      expect(saving({ reticle: bad }), JSON.stringify(bad)).toEqual(d);
    expect(saving({})).toEqual(d);
    expect(saving({ reticle: { reticle: "cross", colour: "cyan", brightness: 1, glow: 3 } })).toEqual({
      reticle: "cross",
      colour: "cyan",
      brightness: 1,
    });
    expect(reticleOf(undefined)).toEqual(d);
  });

  it("holds a bad change in play to the default too, and the other HUD settings stay", () => {
    const s = store(new Map());
    s.update({ hud: { reticle: { reticle: "ring", colour: "red", brightness: 42 } } });
    expect(s.value.hud.reticle).toEqual({ reticle: "dot", colour: "red", brightness: 6 });
    expect(s.value.hud.scale).toBe(1);
  });

  it("holds the sight's own lists, default and level range as plain data, without the sight's module", () => {
    expect([RETICLE_SHAPES, RETICLE_COLOURS, RETICLE_DEFAULT]).toEqual([reticles, reticleColours, defaultReticle]);
    const [lo, hi] = RETICLE_LEVELS,
      at = (brightness: number) => ({ ...defaultReticle, brightness });
    for (const n of [lo, hi]) {
      expect(() => validateReticle(at(n))).not.toThrow();
      expect(reticleOf(at(n)).brightness).toBe(n);
    }
    for (const n of [lo - 1, hi + 1]) {
      expect(() => validateReticle(at(n))).toThrow();
      expect(reticleOf(at(n))).toEqual(defaultReticle);
    }
    expect(readFileSync(new URL("./settings.ts", import.meta.url), "utf8")).not.toMatch(
      /from '[^']*(armouryReticle|three)/,
    );
  });
});

describe("the fire mode default", () => {
  it("is full auto, and a saved one that is not auto or single loads as it", () => {
    expect(defaults().controls.fireMode).toBe("auto");
    const load = (fireMode: string) =>
      new SettingsStore({ getItem: () => JSON.stringify({ controls: { fireMode } }), setItem: () => {} }).value.controls
        .fireMode;
    expect(load("semi")).toBe("auto");
    expect(load("single")).toBe("single");
    expect(load("auto")).toBe("auto");
  });
});

describe("mouse binds", () => {
  it("the side buttons and each way of the wheel bind like any key and keep through a save", () => {
    expect([wheelCode(-120), wheelCode(3), wheelCode(0)]).toEqual(["WheelUp", "WheelDown", ""]);
    let saved = "";
    const disk = {
      getItem: () => saved || null,
      setItem: (_: string, v: string) => {
        saved = v;
      },
    };
    let binds = DEFAULT_BINDS;
    for (const [action, code] of [
      ["reload", "Mouse3"],
      ["walk", "Mouse4"],
      ["reticleNext", "WheelUp"],
      ["reticlePrev", "WheelDown"],
      ["jump", "KeyT"],
    ]) {
      const r = rebind(binds, action, code);
      if (!("binds" in r)) throw new Error(`${code}: ${r.refused}`);
      binds = r.binds;
    }
    new SettingsStore(disk).update({ controls: { binds } });
    expect(new SettingsStore(disk).value.controls.binds).toEqual(binds);
    expect(binds).toMatchObject({
      reload: "Mouse3",
      walk: "Mouse4",
      reticleNext: "WheelUp",
      reticlePrev: "WheelDown",
      jump: "KeyT",
      mantle: "KeyT",
    });
    // The left button may do another action beside fire.
    const left = rebind(DEFAULT_BINDS, "reload", "Mouse0");
    expect("binds" in left && [left.binds.reload, left.binds.fire]).toEqual(["Mouse0", "Mouse0"]);
  });
  it("refuses a wheel turn to an action held down, and one that would share it with one, and takes one set to toggle", () => {
    const held = wheelHeld(defaults().controls),
      id = (c: string) => c;
    expect([...held].sort()).toEqual([
      "ads",
      "back",
      "crouch",
      "forward",
      "left",
      "right",
      "scoreboard",
      "sprint",
      "walk",
    ]);
    for (const a of held)
      for (const slot of [a, second(a)])
        expect(rebind(DEFAULT_BINDS, slot, "WheelUp", id, held), slot).toMatchObject({
          refused: expect.stringContaining("held down"),
        });
    expect(rebind({ ...DEFAULT_BINDS, ads: "WheelDown" }, "reload", "WheelDown", id, held)).toMatchObject({
      refused: "Aim is held down, and a wheel turn cannot be held. Give it a key or a mouse button",
    });
    expect(
      rebind({ ...DEFAULT_BINDS, reticlePrev: "WheelDown" }, second("reload"), "WheelDown", id, held),
    ).toMatchObject({ said: "Reload's second key now on WheelDown; WheelDown also does Red dot: shape before." });
    expect(
      "binds" in
        rebind(DEFAULT_BINDS, "crouch", "WheelDown", id, wheelHeld({ ...defaults().controls, toggleCrouch: true })),
    ).toBe(true);
  });
  it("a held action left on the wheel locks no other rebind: only what the bind moves is checked", () => {
    const held = wheelHeld(defaults().controls),
      id = (c: string) => c,
      stuck = { ...DEFAULT_BINDS, ads: "WheelUp" };
    expect(rebind(stuck, "reload", "KeyT", id, held)).toMatchObject({ binds: { reload: "KeyT", ads: "WheelUp" } });
    expect("refused" in rebind(stuck, "crouch", "WheelUp", id, held)).toBe(true);
  });
  it("takes a held action off the wheel onto its default key, or unbinds it when that key is taken, and says which", () => {
    const held = wheelHeld(defaults().controls);
    const r = offWheel({ ...DEFAULT_BINDS, ads: "WheelUp", crouch: "WheelDown", reload: DEFAULT_BINDS.crouch }, held);
    expect(r.moved).toEqual(["crouch", "ads"]);
    expect([r.binds.ads, r.binds.crouch, r.binds.reload]).toEqual([DEFAULT_BINDS.ads, "", DEFAULT_BINDS.crouch]);
    expect(offWheelSaid(r.moved, r.binds)).toBe(
      `Crouch and Aim are held down, and a wheel turn cannot be held: Crouch is unbound; Aim is back on ${DEFAULT_BINDS.ads}.`,
    );
    expect(offWheel({ ...DEFAULT_BINDS, reload: "WheelUp" }, held).moved).toEqual([]);
  });
});

describe("rejoin keeps a key", () => {
  it("refuses clearing its last key, first or second, and lets one of two go", () => {
    expect(unbind({ ...DEFAULT_BINDS, [second("rejoin")]: "" }, "rejoin")).toEqual({
      refused: expect.stringMatching(/needs a key/),
    });
    expect(unbind({ ...DEFAULT_BINDS, rejoin: "" }, second("rejoin"))).toHaveProperty("refused");
    expect(unbind(DEFAULT_BINDS, "rejoin")).toHaveProperty("binds.rejoin", "");
  });
});

describe("climb over on jump's second key", () => {
  it("goes along only while climb over keeps jump's first key", () => {
    const split = (
      rebind({ ...DEFAULT_BINDS, mantle: "KeyG" }, second("jump"), "KeyK") as { binds: Record<string, string> }
    ).binds;
    expect([split[second("jump")], split[second("mantle")]]).toEqual(["KeyK", ""]);
  });
  it("stays where it is while neither has a first key", () => {
    const b = { ...DEFAULT_BINDS, jump: "", mantle: "" };
    const r = rebind(b, second("jump"), "KeyK") as { binds: Record<string, string> };
    expect([r.binds[second("jump")], r.binds[second("mantle")]]).toEqual([
      "KeyK",
      DEFAULT_BINDS[second("mantle")] ?? "",
    ]);
  });
});

describe("a save edited past the menu", () => {
  it("is held to what the menu can set: the field of view, the glow and the shadows", () => {
    const load = (video: object) =>
      new SettingsStore({ getItem: () => JSON.stringify({ video }), setItem: () => {} }).value.video;
    expect(load({ fov: 170, bloom: 0, shadowQuality: 0 })).toMatchObject({
      fov: 103,
      bloom: PRESETS.low.bloom,
      shadowQuality: 1,
    });
    expect(load({ fov: 20, bloom: 4, shadowQuality: 9 })).toMatchObject({ fov: 80, bloom: 1, shadowQuality: 3 });
    const d = defaults().video;
    expect(load({ fov: "wide", bloom: null, shadowQuality: "off" })).toMatchObject({
      fov: d.fov,
      bloom: d.bloom,
      shadowQuality: d.shadowQuality,
    });
    expect(load({ fov: 95, bloom: 0.8, shadowQuality: 2 })).toMatchObject({ fov: 95, bloom: 0.8, shadowQuality: 2 });
  });
});
