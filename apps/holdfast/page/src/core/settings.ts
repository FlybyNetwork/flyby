import { browserStore, isRecord, keep as save, keepUnread } from "./storage.ts";
export type Preset = "low" | "medium" | "high" | "ultra" | "custom";
const AA_MODES = ["traa", "fxaa", "off"] as const;
export type AAMode = (typeof AA_MODES)[number];
const GI_MODES = ["off", "ao", "ssgi"] as const;
const TEXTURE_SIZES = [512, 1024, 2048] as const;
const ANISOTROPY = [1, 2, 4, 8, 16] as const;
const FIRE_MODES = ["auto", "single"] as const;

export interface VideoSettings {
  preset: Preset;
  renderScale: number;
  fov: number;
  shadowQuality: 0 | 1 | 2 | 3;
  gi: (typeof GI_MODES)[number];
  ssr: boolean;
  aa: AAMode;
  bloom: number;
  motionBlur: number;
  /** How far the gun in hand and the world round a magnifying scope's glass go out of focus at full aim, 0 to 1; alike on every preset. */
  scopeBlur: number;
  sharpen: number;
  grain: number;
  vignette: number;
  chromaticAberration: number;
  exposure: number;
  textureSize: (typeof TEXTURE_SIZES)[number];
  /** Anisotropic filtering of the city's textures, read when it loads; the card's maximum caps it. */
  anisotropy: (typeof ANISOTROPY)[number];
  showFps: boolean;
  /** Entering play, and each click or key in play after leaving full screen, asks for full screen. */
  fullScreen: boolean;
  /** The tier is Auto's: picked by a hidden benchmark on loading (src/core/gpu.ts) until a tier is chosen in the menu. */
  auto: boolean;
  /** The card Auto's tier was scored on ('' for a card with no name); null or another card: the next load scores it. */
  autoCard: string | null;
  /** Frames drawn a second at most; 0 draws one each time the screen shows one. */
  frameCap: number;
}

const OUTPUT_NAMES = ["headphones", "speakers", "night"] as const;
export type AudioOutput = (typeof OUTPUT_NAMES)[number];
export interface AudioSettings {
  master: number;
  sfx: number;
  /** Menus, the play area's warnings, a match's start and end. */ interface: number;
  /** The world's sea, wind, birds and distant sounds. */ ambience: number;
  /** The menu and break loop, the last areas' loop and the match-end stingers. */ music: number;
  hitSounds: boolean;
  hitVolume: number;
  output: AudioOutput;
  muteOnBlur: boolean;
  hrtf: boolean;
}

export interface ControlSettings {
  /** Look sensitivity from the hip and aimed, 1 to 100 (SENSITIVITY): the same figure turns as far a count in both. */
  hipLook: number;
  aimLook: number;
  /** The form the save is in (BINDS_VERSION). */
  bindsVersion: number;
  verticalSensitivity: number;
  invertY: boolean;
  toggleCrouch: boolean;
  toggleSprint: boolean;
  toggleWalk: boolean;
  toggleAds: boolean;
  /** An empty magazine reloads when fire is held as it runs out or pressed on it. */
  autoReload: boolean;
  /** The fire mode an automatic starts on when first in hand: picked up, or drawn at a spawn or respawn. */
  fireMode: (typeof FIRE_MODES)[number];
  binds: Record<string, string>;
}

/** The hip crosshair's shape, px (CROSSHAIR_PX): each arm's length, the gap from the centre, the lines' thickness, a centre
 *  dot, and a dark outline of `crosshairOutlineWidth`. */
export interface CrosshairShape {
  crosshairLength: number;
  crosshairGap: number;
  crosshairThickness: number;
  crosshairDot: boolean;
  crosshairOutline: boolean;
  crosshairOutlineWidth: number;
}
export interface HudSettings extends CrosshairShape {
  crosshair: [number, number, number];
  crosshairAlpha: number;
  /** The HUD accent colour (lines, glows, the selected slot, the map arrow). */ accent: [number, number, number];
  feedLines: number;
  netLine: boolean;
  deathCam: boolean;
  /** The HUD blocks' size, 0.75 to 1.5 (HUD_SCALE_RANGE), each about its own corner; the crosshair is not scaled. */ scale: number;
  /** The minimap's own size over the HUD scale, MAP_SCALE_RANGE, from its corner. */ mapScale: number;
  /** The red dot's shape, colour and brightness: the player's own, and shown to whoever watches through their eyes. */ reticle: ReticlePref;
  /** The red dot's mark's size over its own, RETICLE_SIZE_RANGE; the player's own only. */ reticleSize: number;
  /** Short captions for the sounds of others heard in a fight, with the way they came from. */ captions: boolean;
  /** The colours that tell sides, kills, armour, low health and the play area apart, for a kind of colour blindness. */ palette: Palette;
}
/** The colour-blind palettes (src/play/palette.ts); off is the game's own colours. */
export const PALETTES = ["off", "protanopia", "deuteranopia", "tritanopia"] as const;
export type Palette = (typeof PALETTES)[number];

export interface Settings {
  video: VideoSettings;
  audio: AudioSettings;
  controls: ControlSettings;
  hud: HudSettings;
}
type Section = keyof Settings;

type Tier = Omit<
  VideoSettings,
  | "preset"
  | "auto"
  | "autoCard"
  | "fov"
  | "exposure"
  | "showFps"
  | "fullScreen"
  | "frameCap"
  | "grain"
  | "vignette"
  | "chromaticAberration"
  | "scopeBlur"
>;
/** The Scope blur setting's default */
export const SCOPE_BLUR = 0.6;

export const PRESETS: Record<Exclude<Preset, "custom">, Tier> = {
  low: {
    renderScale: 0.7,
    shadowQuality: 1,
    gi: "off",
    ssr: false,
    aa: "fxaa",
    bloom: 0.6,
    motionBlur: 0,
    sharpen: 0.87,
    textureSize: 512,
    anisotropy: 1,
  },
  medium: {
    renderScale: 1,
    shadowQuality: 2,
    gi: "ao",
    ssr: false,
    aa: "fxaa",
    bloom: 1,
    motionBlur: 0,
    sharpen: 0.81,
    textureSize: 1024,
    anisotropy: 4,
  },
  high: {
    renderScale: 1,
    shadowQuality: 2,
    gi: "ssgi",
    ssr: true,
    aa: "traa",
    bloom: 1,
    motionBlur: 0,
    sharpen: 0.81,
    textureSize: 1024,
    anisotropy: 8,
  },
  ultra: {
    renderScale: 1,
    shadowQuality: 3,
    gi: "ssgi",
    ssr: true,
    aa: "traa",
    bloom: 1,
    motionBlur: 0,
    sharpen: 0.81,
    textureSize: 2048,
    anisotropy: 16,
  },
};

/** The first key of every action the game reads through a bind, each with its row on the Keys tab. */
const FIRST: Record<string, string> = {
  forward: "KeyW",
  back: "KeyS",
  left: "KeyA",
  right: "KeyD",
  jump: "Space",
  mantle: "Space",
  crouch: "KeyC",
  sprint: "ShiftLeft",
  walk: "AltLeft",
  fire: "Mouse0",
  ads: "Mouse2",
  reload: "KeyR",
  reticleNext: "PageUp",
  reticlePrev: "PageDown",
  scoreboard: "Tab",
  numbers: "KeyN",
  rejoin: "Enter",
};
/** The second keys a fresh player starts with; every other action's is empty. */
const SECOND: Record<string, string> = { rejoin: "NumpadEnter" };
/** Where an action's second key is kept in the binds, beside its first under its own name. */
export const second = (action: string) => `${action}.2`;
/** The action a place in the binds is for, first or second. */
const actionOf = (slot: string) => slot.replace(/\.2$/, "");
/** Every action bound, in the order of FIRST. */
export const ACTIONS = Object.keys(FIRST);
export const DEFAULT_BINDS: Record<string, string> = Object.fromEntries(
  ACTIONS.flatMap((a) => [
    [a, FIRST[a]],
    [second(a), SECOND[a] ?? ""],
  ]),
);

/** The keys that work `action`, first then second; none when it is unbound. */
export const keysOf = (binds: Record<string, string>, action: string): string[] =>
  [binds[action], binds[second(action)]].filter((k): k is string => !!k);
/** Whether `code` works `action`, by its first or second key. */
export const bindIs = (binds: Record<string, string>, action: string, code: string): boolean =>
  !!code && keysOf(binds, action).includes(code);
/** Whether a key held works `action`. */
export const bindHeld = (held: ReadonlySet<string>, binds: Record<string, string>, action: string): boolean =>
  keysOf(binds, action).some((k) => held.has(k));
/** The actions `code` works, each once: a press of it does them all. */
export const actionsOn = (binds: Record<string, string>, code: string): string[] =>
  code
    ? [
        ...new Set(
          Object.keys(binds)
            .filter((s) => binds[s] === code)
            .map(actionOf),
        ),
      ]
    : [];

export const BIND_LABELS: Record<string, string> = {
  forward: "Move forward",
  back: "Move back",
  left: "Move left",
  right: "Move right",
  jump: "Jump",
  mantle: "Climb over",
  crouch: "Crouch",
  sprint: "Sprint",
  walk: "Walk",
  fire: "Fire",
  ads: "Aim",
  reload: "Reload",
  reticleNext: "Red dot: next shape",
  reticlePrev: "Red dot: shape before",
  scoreboard: "Scoreboard, held",
  numbers: "Numbers of the connection",
  rejoin: "Join again after the link is lost (online)",
};

/** The bind code of a wheel turn, up or down; '' for a turn with no up or down in it. */
export const wheelCode = (deltaY: number) => (deltaY < 0 ? "WheelUp" : deltaY > 0 ? "WheelDown" : "");
/** A key the game reads itself, listed on the Keys tab and not changed there. */
export interface FixedKey {
  label: string;
  keys: string[];
}
/** The Keys tab: every action the game reads, grouped; a string is a bound action. */
export const KEY_GROUPS: { name: string; rows: (string | FixedKey)[] }[] = [
  { name: "Movement", rows: ["forward", "back", "left", "right", "jump", "mantle", "crouch", "sprint", "walk"] },
  { name: "Combat", rows: ["fire", "ads", "reload", "reticleNext", "reticlePrev"] },
  { name: "Interface", rows: [{ label: "Menu", keys: ["Escape"] }, "scoreboard", "numbers", "rejoin"] },
];

export function defaults(): Settings {
  return {
    video: {
      preset: "medium",
      ...PRESETS.medium,
      fov: 90,
      exposure: 1,
      showFps: false,
      fullScreen: false,
      auto: true,
      autoCard: null,
      frameCap: 0,
      grain: 0,
      vignette: 0.35,
      chromaticAberration: 0,
      scopeBlur: SCOPE_BLUR,
    },
    audio: {
      master: 0.8,
      sfx: 1,
      interface: 0.8,
      ambience: 1,
      music: 0.18,
      hitSounds: true,
      hitVolume: 1,
      output: "headphones",
      muteOnBlur: true,
      hrtf: true,
    },
    controls: {
      hipLook: 50,
      aimLook: 50,
      bindsVersion: BINDS_VERSION,
      verticalSensitivity: 1,
      invertY: false,
      toggleCrouch: false,
      toggleSprint: false,
      toggleWalk: false,
      toggleAds: false,
      autoReload: true,
      fireMode: "auto",
      binds: { ...DEFAULT_BINDS },
    },
    hud: {
      crosshair: [61, 255, 122],
      crosshairAlpha: 1,
      crosshairLength: 7,
      crosshairGap: 4,
      crosshairThickness: 2,
      crosshairDot: false,
      crosshairOutline: true,
      crosshairOutlineWidth: 1,
      accent: [220, 171, 85],
      feedLines: 5,
      netLine: false,
      deathCam: true,
      scale: 1,
      mapScale: 1,
      reticle: { ...RETICLE_DEFAULT },
      reticleSize: 1,
      captions: false,
      palette: "off",
    },
  };
}

const KEY = "holdfast.port.settings";
/** 3: full screen only for who asks. 4: quieter music. */
const BINDS_VERSION = 4;
/** Brightness only darkens: every preset draws at exposure 1, and no setting may show a player more than a preset does. */
export const EXPOSURE_RANGE = [0.8, 1] as const;
const fair = (v: VideoSettings): VideoSettings => ({
  ...v,
  exposure: Math.min(EXPOSURE_RANGE[1], Math.max(EXPOSURE_RANGE[0], v.exposure)),
});
export const FOV_RANGE = [80, 103] as const;
/** The glow's range: kept near alike for everyone, as glare hides things. */
export const BLOOM_RANGE = [PRESETS.low.bloom, 1] as const;
export const RENDER_SCALE_RANGE = [0.5, 1] as const;
export const MOTION_BLUR_RANGE = [0, 1] as const;
/** The frame caps the menu offers; 0 is the screen's own rate. */
export const FRAME_CAPS = [0, 30, 60, 120, 144, 240] as const;
/** The choices a setting that is one of a list has. */
const OFFERED: { readonly [S in Section]: { readonly [K in keyof Settings[S]]?: readonly Settings[S][K][] } } = {
  video: {
    preset: [...(Object.keys(PRESETS) as Preset[]), "custom"],
    gi: GI_MODES,
    aa: AA_MODES,
    textureSize: TEXTURE_SIZES,
    anisotropy: ANISOTROPY,
    frameCap: FRAME_CAPS,
  },
  audio: { output: OUTPUT_NAMES },
  controls: { fireMode: FIRE_MODES },
  hud: { palette: PALETTES },
};
/** Whether `v` is the kind of value `d` is, part by part; null stands for a text not yet set. */
const alike = (v: unknown, d: unknown): boolean =>
  d === null
    ? v === null || typeof v === "string"
    : Array.isArray(d)
      ? Array.isArray(v) && v.length === d.length && d.every((x, i) => alike(v[i], x))
      : isRecord(d)
        ? isRecord(v) && Object.entries(d).every(([k, x]) => alike(v[k], x))
        : typeof d === "number"
          ? Number.isFinite(v)
          : typeof v === typeof d;
/** The fields `d` has, as saved, with `d`'s own value for one of the wrong kind or no choice the game offers. */
const fitted = <T extends object>(v: T, d: T, offered: { readonly [K in keyof T]?: readonly T[K][] }): T => {
  const out = { ...d };
  for (const k of Object.keys(d) as (keyof T)[]) if (offered[k]?.includes(v[k]) ?? alike(v[k], d[k])) out[k] = v[k];
  return out;
};
const VIDEO_RANGES = {
  exposure: EXPOSURE_RANGE,
  renderScale: RENDER_SCALE_RANGE,
  motionBlur: MOTION_BLUR_RANGE,
  fov: FOV_RANGE,
  bloom: BLOOM_RANGE,
  sharpen: [0, 1],
  scopeBlur: [0, 1],
  shadowQuality: [1, 3],
} as const;
/** A video part of the right kinds held to what the menu can set. */
const videoOf = (v: VideoSettings): VideoSettings => {
  const held = Object.fromEntries(
    Object.entries(VIDEO_RANGES).map(([k, [lo, hi]]) => [
      k,
      Math.min(hi, Math.max(lo, v[k as keyof typeof VIDEO_RANGES])),
    ]),
  ) as Pick<VideoSettings, keyof typeof VIDEO_RANGES>;
  return { ...v, ...held, shadowQuality: Math.round(held.shadowQuality) as VideoSettings["shadowQuality"] };
};
/** The HUD scale's range; a saved one outside it, or not a number, is taken back into it. */
export const HUD_SCALE_RANGE = [0.75, 1.5] as const;
export const RETICLE_SIZE_RANGE = [0.5, 2] as const;
/** The map size's range: at the largest HUD scale its top end keeps the map clear of the health block (visorMath.test.ts). */
export const MAP_SCALE_RANGE = [0.75, 1.3] as const;
/** Kill feed lines to keep, none to five; the feed never shows more (visorMath feedFits). */
export const FEED_LINES_RANGE = [0, 5] as const;
const within = (v: unknown, [lo, hi]: readonly [number, number]) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 1;
/** The crosshair's sizes in whole px, lowest and highest. */
export const CROSSHAIR_PX = {
  crosshairLength: [1, 16],
  crosshairGap: [0, 12],
  crosshairThickness: [1, 6],
  crosshairOutlineWidth: [1, 3],
} as const;
/** The crosshair's opacity, faintest to full. */
export const CROSSHAIR_ALPHA = [0.1, 1] as const;
const isRgb = (c: unknown): c is [number, number, number] =>
  Array.isArray(c) && c.length === 3 && c.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
const crossOf = (h: HudSettings): Pick<HudSettings, keyof CrosshairShape | "crosshair" | "crosshairAlpha"> => {
  const d = defaults().hud,
    px = (k: keyof typeof CROSSHAIR_PX) => {
      const v = h[k],
        [lo, hi] = CROSSHAIR_PX[k];
      return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d[k];
    };
  const on = (k: "crosshairDot" | "crosshairOutline") => (typeof h[k] === "boolean" ? h[k] : d[k]);
  return {
    crosshair: isRgb(h.crosshair) ? [...h.crosshair] : d.crosshair,
    crosshairAlpha: within(h.crosshairAlpha, CROSSHAIR_ALPHA),
    crosshairLength: px("crosshairLength"),
    crosshairGap: px("crosshairGap"),
    crosshairThickness: px("crosshairThickness"),
    crosshairDot: on("crosshairDot"),
    crosshairOutline: on("crosshairOutline"),
    crosshairOutlineWidth: px("crosshairOutlineWidth"),
  };
};
const linesOf = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(FEED_LINES_RANGE[1], Math.max(FEED_LINES_RANGE[0], Math.round(v)))
    : defaults().hud.feedLines;
/** The HUD settings with each scale and crosshair size held in its range; a scale not a number is 1, a crosshair
 *  field of the wrong kind its default. Taken on load and on every change. */
const hudOf = (h: HudSettings): HudSettings => ({
  ...h,
  ...crossOf(h),
  accent: isRgb(h.accent) ? h.accent : defaults().hud.accent,
  scale: within(h.scale, HUD_SCALE_RANGE),
  mapScale: within(h.mapScale, MAP_SCALE_RANGE),
  feedLines: linesOf(h.feedLines),
  reticle: reticleOf(h.reticle),
  reticleSize: within(h.reticleSize, RETICLE_SIZE_RANGE),
  captions: typeof h.captions === "boolean" ? h.captions : false,
  palette: (PALETTES as readonly unknown[]).includes(h.palette) ? h.palette : "off",
});
/** The red dot's marks and colours, as plain data kept equal to the sight's own lists (settings.test.ts). */
export const RETICLE_SHAPES = ["dot", "ring", "cross", "diamond", "chevron"] as const;
export const RETICLE_COLOURS = ["red", "green", "cyan"] as const;
export const RETICLE_LEVELS = [1, 10] as const;
export interface ReticlePref {
  reticle: string;
  colour: string;
  brightness: number;
}
export const RETICLE_DEFAULT: Readonly<ReticlePref> = { reticle: "dot", colour: "red", brightness: 6 };
/** A saved red dot as the game takes it: its three fields when valid, the default in place of anything else. */
export function reticleOf(r: unknown): ReticlePref {
  const { reticle, colour, brightness } = (r ?? {}) as Partial<ReticlePref>;
  const ok =
    (RETICLE_SHAPES as readonly unknown[]).includes(reticle) &&
    (RETICLE_COLOURS as readonly unknown[]).includes(colour) &&
    Number.isInteger(brightness) &&
    brightness! >= RETICLE_LEVELS[0] &&
    brightness! <= RETICLE_LEVELS[1];
  return ok ? { reticle: reticle!, colour: colour!, brightness: brightness! } : { ...RETICLE_DEFAULT };
}
/** The sound settings as they play: each level held in 0..1, a known output and real switches, the default in place of
 *  anything else, and nothing a save holds that no setting reads. Taken on load and on every change. */
const audioOf = (a: AudioSettings): AudioSettings => {
  const d = defaults().audio,
    level = (v: unknown, or: number) =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : or;
  const on = (v: unknown, or: boolean) => (typeof v === "boolean" ? v : or);
  return {
    master: level(a.master, d.master),
    sfx: level(a.sfx, d.sfx),
    interface: level(a.interface, d.interface),
    ambience: level(a.ambience, d.ambience),
    music: level(a.music, d.music),
    hitVolume: level(a.hitVolume, d.hitVolume),
    hitSounds: on(a.hitSounds, d.hitSounds),
    muteOnBlur: on(a.muteOnBlur, d.muteOnBlur),
    hrtf: on(a.hrtf, d.hrtf),
    output: OUTPUT_NAMES.includes(a.output) ? a.output : d.output,
  };
};
type Listener = (s: Settings) => void;

export class SettingsStore {
  value: Settings;
  /** What storage holds: `value` without this visit's unsaved changes. */
  private saved: Settings;
  /** Stored text this build cannot read, whole or in part: nothing is saved over it until a copy is kept. */
  private unread: string | null = null;
  private listeners = new Set<Listener>();
  /** The tier this visit shows from the address and storage does not hold: the next kept graphics change saves on top of it. */
  private shownTier: Partial<VideoSettings> | null = null;
  /** Sections of the save that could not be read and are at their defaults, all of them when none could: the menu says so once and empties it. */
  defaulted: Section[] = [];

  private refused = false;

  constructor(
    private storage:
      (Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>) | null = browserStore(),
  ) {
    this.value = this.saved = this.load();
  }

  private load(): Settings {
    const d = defaults();
    let raw: string | null | undefined;
    try {
      raw = this.storage?.getItem(KEY);
      if (!raw) return d;
      const saved = JSON.parse(raw) as Partial<Settings>;
      if (!isRecord(saved)) throw new Error("the saved settings are no object");
      // A section that is none is dropped alone, so it does not take the others with it.
      for (const k of Object.keys(d) as Section[])
        if (k in saved && !isRecord(saved[k])) {
          delete saved[k];
          this.unread = raw;
          this.defaulted.push(k);
        }
      // A tier setting that cannot be read takes the save's own preset's.
      const preset = saved.video?.preset,
        tier = preset && preset !== "custom" && OFFERED.video.preset!.includes(preset) ? PRESETS[preset] : {};
      // Full screen was on for everyone at first, and saved with whatever else they set.
      if (saved.video && (saved.controls?.bindsVersion ?? 0) < 3) saved.video.fullScreen = false;
      // The music's first level, which a save has with whatever else they set.
      if (saved.audio?.music === 0.5 && (saved.controls?.bindsVersion ?? 0) < 4) saved.audio.music = d.audio.music;
      const kept: Record<string, string> = Object.fromEntries(
        Object.entries(saved.controls?.binds ?? {}).filter(
          ([a, k]) => a in DEFAULT_BINDS && typeof k === "string" && !FIXED_KEYS[k],
        ),
      );
      const binds = { ...d.controls.binds, ...kept };
      const looks = Object.fromEntries(
        (["hipLook", "aimLook"] as const).map((k) => [
          k,
          Number.isFinite(saved.controls?.[k]) ? onStep(SENSITIVITY, saved.controls![k]!) : d.controls[k],
        ]),
      );
      const controls = fitted(
        {
          ...d.controls,
          ...saved.controls,
          ...looks,
          bindsVersion: Math.max(BINDS_VERSION, Number(saved.controls?.bindsVersion) || 0),
          binds,
        },
        d.controls,
        OFFERED.controls,
      );
      controls.verticalSensitivity = Math.min(VERTICAL.max, Math.max(VERTICAL.min, controls.verticalSensitivity));
      return {
        // No screen sets grain, vignette or fringe, so a save holds only an older default of them, or an edit by hand.
        video: videoOf(
          fitted(
            {
              ...d.video,
              ...tier,
              ...saved.video,
              grain: d.video.grain,
              vignette: d.video.vignette,
              chromaticAberration: d.video.chromaticAberration,
            },
            { ...d.video, ...tier },
            OFFERED.video,
          ),
        ),
        audio: audioOf(fitted({ ...d.audio, ...saved.audio }, d.audio, OFFERED.audio)),
        controls,
        hud: hudOf(fitted({ ...d.hud, ...saved.hud }, d.hud, OFFERED.hud)),
      };
    } catch {
      this.unread = raw ?? null;
      if (raw) this.defaulted = Object.keys(d) as Section[];
      return d;
    }
  }

  /** `keep` false changes this visit only: it is not saved, and a later saved change does not carry it into storage. */
  update(
    patch: {
      video?: Partial<VideoSettings>;
      audio?: Partial<AudioSettings>;
      controls?: Partial<ControlSettings>;
      hud?: Partial<HudSettings>;
    },
    keep = true,
  ): void {
    // A tier set (in the menu, or a row making it Custom) ends Auto, unless the patch says otherwise.
    const ends = patch.video?.preset !== undefined && patch.video.auto === undefined ? { auto: false } : {};
    const merge = (v: Settings): Settings => ({
      video: fair({ ...v.video, ...patch.video, ...ends }),
      audio: audioOf({ ...v.audio, ...patch.audio }),
      controls: { ...v.controls, ...patch.controls },
      hud: hudOf({ ...v.hud, ...patch.hud }),
    });
    this.value = merge(this.value);
    if (keep) {
      // Only a tier change (a preset, or a row making it Custom) keeps the address's tier under it.
      const carry = patch.video?.preset !== undefined && this.shownTier;
      const under = carry ? { ...this.saved, video: { ...this.saved.video, ...this.shownTier } } : this.saved;
      if (carry) this.shownTier = null;
      this.saved = merge(under);
      if (this.unread !== null && this.storage && keepUnread(KEY, this.unread, this.storage)) this.unread = null;
      this.refused = this.unread !== null || !save(KEY, JSON.stringify(this.saved), this.storage);
    }
    for (const l of this.listeners) l(this.value);
  }

  /** Whether the browser keeps what is changed: tried with a write of its own, so it is known before the first change. */
  get keeps(): boolean {
    return !this.refused && save(`${KEY}.try`, "1", this.storage) && save(`${KEY}.try`, null, this.storage);
  }

  /** Whether this visit shows a tier, from the address or Auto's check, that is not saved: choosing it in the menu saves it. */
  get tierUnsaved(): boolean {
    return this.shownTier !== null;
  }

  /** Shows `preset` for this visit without saving it (visitTier); `auto`: it is Auto's, which stays on. */
  showTier(preset: Exclude<Preset, "custom">, auto = false): void {
    this.shownTier = { preset, ...PRESETS[preset] };
    this.update({ video: { ...this.shownTier, auto } }, false);
  }

  applyPreset(preset: Exclude<Preset, "custom">): void {
    this.update({ video: { preset, ...PRESETS[preset] } });
  }

  /** Auto's pick, kept with the card it was scored on. */
  autoPicked(preset: Exclude<Preset, "custom">, card: string): void {
    this.update({ video: { preset, ...PRESETS[preset], auto: true, autoCard: card } });
  }

  /** Auto chosen in the menu: the tier stays until the next load scores the card again. */
  chooseAuto(): void {
    this.update({ video: { auto: true, autoCard: null } });
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

/** Whether Auto scores `card` on this load: on Auto, and not yet scored on that card. */
export const autoDue = (v: VideoSettings, card: string) => v.auto && v.autoCard !== card;

/** What play is built from as it loads (the surfaces' and city's textures, the scatter by tier, the tips' keys): a change
 *  to it at the front door applies by loading play afresh. */
export const loadedFrom = (s: Settings): string =>
  JSON.stringify([s.video.preset, s.video.textureSize, s.video.anisotropy, s.controls.binds]);

/** ?preset=low|medium|high|ultra: that graphics tier for this visit, not saved by visiting; a graphics change made in it
 *  is saved on top of it. */
export function visitTier(store: SettingsStore, search: string): void {
  const tier = new URLSearchParams(search).get("preset");
  if (tier === "low" || tier === "medium" || tier === "high" || tier === "ultra") store.showTier(tier);
}

/** A slider's range and step. */
export interface SliderScale {
  min: number;
  max: number;
  step: number;
}
/** Look sensitivity, hip and aimed: whole numbers 1 to 100, 50 the default. The vertical multiplier has 1 mid-track. */
export const SENSITIVITY: SliderScale = { min: 1, max: 100, step: 1 };
export const VERTICAL: SliderScale = { min: 0.5, max: 1.5, step: 0.01 };
/** `v` held to the scale's ends and put on its step. */
export const onStep = (s: SliderScale, v: number) =>
  Number(Math.min(s.max, Math.max(s.min, Math.round(v / s.step) * s.step)).toFixed(6));

/** Where one arrow press on a slider's track takes `v`, `dir` 1 or -1: one step. */
export const keyStep = (s: SliderScale, v: number, dir: 1 | -1) => onStep(s, v + dir * s.step);

/** A colour typed as hex (#3dff7a, 3dff7a or #3f7), or null. */
export function parseHex(s: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim());
  if (!m) return null;
  const d = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(d.slice(i, i + 2), 16)) as [number, number, number];
}
export const toHex = (c: readonly number[]) => `#${c.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;

export type Aim = "hip" | "aim";

/**
 * Radians of turn per pixel of mouse movement, across and up, as aimed: the up figure carries the vertical multiplier and the invert.
 * Straight from the aim state's figure, no zoom factor: 50 turns 0.0022 rad a count, and twice the figure twice as far.
 */
export function lookScale(c: ControlSettings, aim: Aim): [number, number] {
  const x = (0.0022 / 50) * (aim === "aim" ? c.aimLook : c.hipLook);
  return [x, x * c.verticalSensitivity * (c.invertY ? -1 : 1)];
}

/** Keys the game reads for itself, not through a bind: a bind to one would fire both. Escape opens the menu. */
export const FIXED_KEYS: Record<string, string> = {
  Escape: "the menu",
  // Cmd with W or T closes or opens a tab, and a page cannot stop it. Ctrl may be bound: its chords are held where the
  // browser lets them be (controls.ts ctrlKept, keyboardLock.ts) and the menu warns where it cannot.
  ...Object.fromEntries(
    ["MetaLeft", "MetaRight", "F9", "F10", "F11", "F12"].map((k) => [
      k,
      "the browser, which closes or reloads the page on it",
    ]),
  ),
};

/** Jump and climb over: one press, told apart by what is in front; jump moved takes climb over along while they share a key. */
const PAIR = ["jump", "mantle"];
const paired = (a: string, b: string) => a !== b && PAIR.includes(a) && PAIR.includes(b);
const OPPOSITE = [
  ["forward", "back"],
  ["left", "right"],
  ["reticleNext", "reticlePrev"],
];
const STANDING = "a sprint needs the body standing";
/** Pairs where one undoes or stops the other (controls.ts boundPress, playMode.ts latch, the rules' movement.rs). */
const UNDOES: [string, string, string][] = [
  ["jump", "crouch", "a jump stands the body up out of the crouch"],
  ["sprint", "crouch", STANDING],
  ["sprint", "walk", "a sprint and a walk ask for two speeds"],
  ["sprint", "fire", "firing stops a sprint"],
  ["sprint", "ads", "aiming stops a sprint"],
];
/** Actions done once a press: a wheel turn cannot hold one, as the game reads them from a key or a button going down. */
const PRESSES = ["rejoin", "numbers"];
/** Why actions `a` and `b` cannot share a key, or null when one press may do both (as two keys pressed together would). */
export function apart(a: string, b: string): string | null {
  if (a === b) return null;
  const both = (x: string, y: string) => (a === x && b === y) || (a === y && b === x);
  if (OPPOSITE.some(([x, y]) => both(x, y))) return `${named([a])} and ${named([b])} pull opposite ways`;
  return UNDOES.find(([x, y]) => both(x, y))?.[2] ?? null;
}

const SECTION_NAMES: Record<Section, string> = {
  video: "Graphics",
  audio: "Sound",
  controls: "Controls and Keys",
  hud: "Interface",
};
export const defaultedSaid = (lost: Section[]): string =>
  lost.length === Object.keys(SECTION_NAMES).length
    ? "Your saved settings could not be read, so every setting is back to its default."
    : `Your saved settings could not be read in part. Back to their defaults: ${lost.map((s) => SECTION_NAMES[s]).join(", ")}.`;

const named = (as: string[]) => as.map((a) => BIND_LABELS[a] ?? a).join(" and ");
/** Whether another action holds `slot`'s key, but jump with climb over: a key put back on its own is not shared unasked. */
const taken = (binds: Record<string, string>, slot: string) => sharers(binds, slot).length > 0;
const sharers = (binds: Record<string, string>, slot: string) =>
  actionsOn(binds, binds[slot]).filter((b) => b !== actionOf(slot) && !paired(b, actionOf(slot)));
/** What `slot`'s key does besides, by the actions' names; '' when nothing, or only what the game itself puts on one key. */
export const alsoDoes = (binds: Record<string, string>, slot: string): string => named(sharers(binds, slot));

/** The actions a wheel turn cannot work, as it is a tap: those only ever held (moving, the scoreboard), and
 *  those set to hold. */
export const wheelHeld = (
  c: Pick<ControlSettings, "toggleCrouch" | "toggleSprint" | "toggleWalk" | "toggleAds">,
): string[] => [
  "forward",
  "back",
  "left",
  "right",
  "scoreboard",
  ...(
    [
      ["crouch", c.toggleCrouch],
      ["sprint", c.toggleSprint],
      ["walk", c.toggleWalk],
      ["ads", c.toggleAds],
    ] as const
  )
    .filter(([, t]) => !t)
    .map(([a]) => a),
];
/** `binds` with each key of an action in `held` on a wheel turn put back on its default, or unbound ('') when that
 *  clashes; `moved` names the actions. */
export function offWheel(
  binds: Record<string, string>,
  held: string[],
): { binds: Record<string, string>; moved: string[] } {
  const next = { ...binds },
    moved: string[] = [];
  for (const a of held)
    for (const s of [a, second(a)]) {
      if (!/^Wheel/.test(next[s] ?? "")) continue;
      if (!moved.includes(a)) moved.push(a);
      next[s] = DEFAULT_BINDS[s] ?? "";
      if (taken(next, s)) next[s] = "";
    }
  return { binds: next, moved };
}
/** What offWheel did, for the player: `binds` as it left them, `key` naming a key. */
export const offWheelSaid = (
  moved: string[],
  binds: Record<string, string>,
  key: (code: string) => string = (c) => c,
): string =>
  `${named(moved)} ${moved.length > 1 ? "are" : "is"} held down, and a wheel turn cannot be held: ${moved.map((a) => `${named([a])} ${keysOf(binds, a).length ? `is back on ${keysOf(binds, a).map(key).join(" and ")}` : "is unbound"}`).join("; ")}.`;

/**
 * `slot` (an action's first key, or its second: second(action)) moved to `code`, with what was said of it. Actions
 * already on `code` keep it, and a press then does them all; a pair that cannot share a key (apart), a held action
 * (`held`, wheelHeld) on a wheel turn with it, or a key the game or the browser keeps is refused. The action's other key
 * on `code` changes places with this one. Jump takes climb over along while they share that key (a second key only while they share their first); a press
 * (rejoin) is refused a wheel turn. `key` names a key.
 */
export function rebind(
  binds: Record<string, string>,
  slot: string,
  code: string,
  key: (code: string) => string = (c) => c,
  held: string[] = [],
): { binds: Record<string, string>; said: string } | { refused: string } {
  if (FIXED_KEYS[code]) return { refused: `${key(code)} is kept for ${FIXED_KEYS[code]}` };
  const action = actionOf(slot),
    other = slot === action ? second(action) : action,
    old = binds[slot] ?? "";
  if (old === code) return { binds, said: `${named([action])} is already on ${key(code)}.` };
  if (/^Wheel/.test(code) && PRESSES.includes(action))
    return {
      refused: `${named([action])} is a press, and a wheel turn can't do that. Give it a key or a mouse button`,
    };
  const twin = (s: string) => s.replace(/^jump/, "mantle");
  const moved =
    action === "jump" &&
    (binds[twin(slot)] ?? "") === old &&
    (slot === action || (binds.mantle === binds.jump && !!binds.jump))
      ? PAIR
      : [action];
  const others = actionsOn(binds, code).filter((a) => !moved.includes(a));
  for (const a of moved)
    for (const b of others) {
      const why = apart(a, b);
      if (why) return { refused: `${key(code)} is ${named([b])}'s, and ${why}. Take it off ${named([b])} first` };
    }
  const turned = /^Wheel/.test(code) ? held.filter((a) => moved.includes(a) || others.includes(a)) : [];
  if (turned.length)
    return {
      refused: `${named(turned)} is held down, and a wheel turn cannot be held. Give it a key or a mouse button`,
    };
  const next = { ...binds, [slot]: code };
  if (moved.length > 1) next[twin(slot)] = code;
  const traded = binds[other] === code;
  if (traded) next[other] = old;
  if (traded && moved.length > 1 && binds[twin(other)] === code) next[twin(other)] = old;
  let said = `${named(moved)}${slot === action ? "" : "'s second key"} now on ${key(code)}`;
  if (action === "mantle" && old && binds[slot.replace(/^mantle/, "jump")] === old)
    said += `; ${named(["jump"])} stays on ${key(old)}`;
  if (traded) said += `; its ${other === action ? "first" : "second"} key is now ${old ? key(old) : "unbound"}`;
  if (others.length) said += `; ${key(code)} also does ${named(others)}`;
  return { binds: next, said: `${said}.` };
}

/** `slot` (as rebind's) left with no key, with what was said of it: the way to take a key off one action of several.
 *  Rejoin's last key is refused: with none, a lost link could not be joined again. */
export function unbind(
  binds: Record<string, string>,
  slot: string,
  key: (code: string) => string = (c) => c,
): { binds: Record<string, string>; said: string } | { refused: string } {
  const action = actionOf(slot),
    old = binds[slot] ?? "",
    which = slot === action ? "first" : "second";
  if (action === "rejoin" && old && keysOf(binds, action).length < 2)
    return {
      refused: `${named([action])} needs a key, or a lost link could not be joined again. Give it another key first`,
    };
  return old
    ? { binds: { ...binds, [slot]: "" }, said: `${named([action])}'s ${which} key, ${key(old)}, is cleared.` }
    : { binds, said: `${named([action])} has no ${which} key.` };
}
