import {
  alsoDoes,
  type Palette,
  BIND_LABELS,
  DEFAULT_BINDS,
  keysOf,
  second,
  unbind,
  defaults,
  KEY_GROUPS,
  keyStep,
  wheelCode,
  type FixedKey,
  BLOOM_RANGE,
  EXPOSURE_RANGE,
  FEED_LINES_RANGE,
  FOV_RANGE,
  FRAME_CAPS,
  MOTION_BLUR_RANGE,
  RENDER_SCALE_RANGE,
  HUD_SCALE_RANGE,
  MAP_SCALE_RANGE,
  RETICLE_SIZE_RANGE,
  CROSSHAIR_ALPHA,
  CROSSHAIR_PX,
  onStep,
  parseHex,
  PRESETS,
  rebind,
  wheelHeld,
  offWheel,
  offWheelSaid,
  defaultedSaid,
  SENSITIVITY,
  toHex,
  VERTICAL,
  type AAMode,
  type SliderScale,
  type Preset,
  type Settings,
  type SettingsStore,
  type VideoSettings,
} from "../core/settings.ts";
import { lockPointer } from "./mouseLook.ts";
import { ctrlBindWarning, fullScreenKeys } from "./keyboardLock.ts";
import { fullWanted } from "./fullScreenPush.ts";
import { navButton, navKept, wheelGesture } from "./controls.ts";
import { accentClash, accentHex } from "../core/accent.ts";
import { onSetup, SETUP_SHORT, setupFound } from "../core/setup.ts";
import { defaultReticle, reticleColours, reticles, type ReticleStyle } from "./armouryReticle.ts";

import { type Arena, titleOf } from "../../../src/arenas.ts";
import { CROSS_PARTS, crossCss } from "./crosshair.ts";
import { inviteButton, regionList, type RegionList } from "./regionList.ts";
import type { SightLook } from "../net/sight.ts";

// The in-play menu (Esc) and its settings page, drawn over the game: sized by a font set by
// the screen, a fixed header and footer, the rows scrolling between. Every row changes the game as it is moved and is
// saved at once. Nothing is paused: the match goes on behind it. With no canvas (the
// front door) it is the settings page alone, and closing it calls onClose.
const CSS = `
.hf-set{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgb(8 9 10/.72);z-index:110;font:500 max(13.5px,calc(6px + 1vmin))/1.35 var(--sans);color:#f7f8f8}
.hf-set .panel{display:flex;flex-direction:column;background:#0f1011;border:1px solid #34363c;border-radius:3px}
.hf-set .pause{width:19em;padding:1.1em 1.2em;gap:.6em}
.hf-set .row[hidden]{display:none}
.hf-set .pause h2{margin:.2em 0 .5em}
.hf-set .pause:not(.cred)>button,.hf-set .pause .hf-regions~button{min-height:44px;padding:0 1.1em;font-size:1em;font-weight:500;text-align:left}
.hf-set .pause:not(.cred)>h2+button{background:#f7f8f8;border-color:#f7f8f8;color:#08090a}
.hf-set .pause:not(.cred)>h2+button:hover{background:#dfe1e4}
.hf-set .pause p{margin:0;color:#8a8f98;font-size:.9em}
.hf-set .pause .meta{color:#8a8f98;font-variant-numeric:tabular-nums;border-top:1px solid #212327;padding-top:.6em}
.hf-set .pause p:empty{display:none}
.hf-set .pause.cred{width:min(92vw,40em)}
.hf-set .credits{max-height:min(70vh,36em);overflow-y:auto;padding-right:.6em}
.hf-set .credits section{padding:.7em 0;border-top:1px solid #212327}
.hf-set .credits h3{margin:0 0 .15em;font-size:1.05em}
.hf-set .credits pre{margin:.4em 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font:.8em/1.4 var(--mono);color:#8a8f98}
.hf-set .credits button.jump{display:inline;height:auto;min-height:0;margin:0;padding:0;border:0;background:none;font:inherit;color:var(--live);text-decoration:underline;cursor:pointer}
.hf-set .credits a{color:var(--live);overflow-wrap:anywhere}
.hf-set button.danger{color:#ffb4a8;border-color:rgb(255 125 102/.5)}
.hf-set.peek{background:none}.hf-set.peek .panel{visibility:hidden}.hf-set.peek .row.held{visibility:visible;background:#0f1011}
.hf-set.paged{align-items:flex-start;padding-top:max(1em,calc(50vh - 24em))}
.hf-set .page{width:min(96vw,62em);max-height:min(calc(100vh - 2em),48em);min-height:min(calc(100vh - 2em),24em)}
.hf-set header{padding:.9em 1.2em 0;border-bottom:1px solid #212327}
.hf-set .top{display:flex;justify-content:space-between;align-items:baseline;gap:1em}
.hf-set h2{font-weight:600;font-size:1.4em;line-height:1;margin:0;}
.hf-set .keys{color:#8a8f98}
.hf-set nav{display:flex;gap:.2em;margin-top:.7em;overflow-x:auto}
.hf-set nav button{border-radius:0;border:0;padding:.55em 1em;background:transparent;border-color:transparent;color:#8a8f98}
.hf-set nav button.on{color:#f7f8f8;box-shadow:inset 0 -2px 0 var(--live)}
.hf-set .body{flex:0 1 auto;min-height:0;overflow-y:auto;scrollbar-gutter:stable;padding:.3em 1.2em .8em}
@supports not selector(::-webkit-scrollbar){.hf-set .body{scrollbar-color:#34363c #0f1011}}
.hf-set .body::-webkit-scrollbar{width:.7em}
.hf-set .body::-webkit-scrollbar-thumb:hover{background:#8a8f98}
.hf-set .body::-webkit-scrollbar-track{background:#0f1011}
.hf-set .body::-webkit-scrollbar-thumb{background:#34363c;border-radius:3px}
.hf-set h3{font-weight:600;font-size:.85em;color:#8a8f98;margin:1em 0 .45em}
.hf-set .row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.7fr);align-items:center;gap:1em;min-height:2.5em;padding:.2em .8em;border-top:1px solid #212327}
.hf-set .row:hover,.hf-set .row.hf-hover,.hf-set .row.pick{background:#1a1b1e}
.hf-set .row label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hf-set .val{display:flex;align-items:center;gap:.6em;min-width:0;justify-content:flex-end}
.hf-set .val>.val{flex:1}
.hf-set input[type=range]{flex:1;min-width:6em;margin:0;height:1.6em;accent-color:#b4b8c0}
.hf-set .seg{display:flex;flex-wrap:wrap;gap:.25em;justify-content:flex-end}
.hf-set button{font:600 .92em/1 var(--sans);color:#f7f8f8;background:none;border:1px solid #34363c;border-radius:3px;padding:.5em .8em;cursor:pointer;white-space:nowrap}
.hf-set button:hover,.hf-set button.hf-hover{background:#1a1b1e;border-color:#8a8f98}
.hf-set .seg button.on{color:#08090a;background:#f7f8f8;border-color:#f7f8f8}
.hf-set .key{min-width:8em}
.hf-set .cap{min-width:8em;box-sizing:border-box;text-align:center;padding:.5em .8em;border:1px dashed #34363c;border-radius:3px;color:#b4b8c0;font-weight:600;font-size:.92em}
.hf-set .key.shared{border-color:#ffb38a}
.hf-set .key.wait{color:#08090a;background:var(--live)}
.hf-set .info{color:#8a8f98;font-size:.9em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hf-set input[type=text]{font:inherit;color:#f7f8f8;background:#212327;border:1px solid #34363c;border-radius:3px;padding:.3em .5em;width:12em}
.hf-set input.acc{width:2.6em;height:1.9em;padding:2px;border:1px solid #34363c;border-radius:3px;background:#212327;cursor:pointer}
.hf-set input.acc::-webkit-color-swatch-wrapper{padding:0}
.hf-set input.acc::-webkit-color-swatch{border:0;border-radius:.2em}
.hf-set .info.warn{color:#ffb38a}
.hf-set input::placeholder{color:#8a8f98}
.hf-set input[readonly]{color:#8a8f98;border-style:dashed;background:transparent}
.hf-set input.num{font-family:var(--mono);width:4.4em;flex:none;text-align:right;font-variant-numeric:tabular-nums}
.hf-set button.back{flex:none;padding:.4em .55em;color:#8a8f98}
.hf-set .sw{width:1.75em;height:1.75em;padding:0;border:2px solid rgba(0,0,0,.45)}
.hf-set .seg button.sw.on{border-color:#fff;box-shadow:0 0 0 2px var(--live)}
.hf-set input.hex{width:5.4em;text-align:left}
.hf-set .preview{width:9em;height:5em;border-radius:3px;background:linear-gradient(#7d9bb8 50%,#c9b48f 50%);position:relative;flex:none;overflow:hidden}
.hf-set .preview .xh{position:absolute;left:50%;top:50%}
.hf-set footer{margin-top:auto;display:flex;align-items:center;gap:1em;padding:.7em 1.2em;border-top:1px solid #212327}
.hf-set .helpbox{flex:1;min-width:0;position:relative;display:grid}
.hf-set .helpbox .room{grid-area:1/1;visibility:hidden;min-height:2.7em}
.hf-set .help{position:absolute;inset:0;overflow-y:auto;color:#b4b8c0;display:flex;align-items:safe center}
.hf-set .help.bad{color:#ff9b8a}
body.hf-menu-up #hf-help,body.hf-menu-up #hf-fps{visibility:hidden}
.hf-set button:focus-visible,.hf-set input:focus-visible{outline:2px solid var(--live);outline-offset:1px}
.hf-set nav button:focus-visible{outline-offset:-3px}
.hf-set .row:focus-within{background:#1a1b1e}`;

const KEY_NAMES: Record<string, string> = {
  PageUp: "Page Up",
  PageDown: "Page Down",
  Mouse0: "Left mouse",
  Mouse1: "Middle mouse",
  Mouse2: "Right mouse",
  Mouse3: "Mouse 4",
  Mouse4: "Mouse 5",
  WheelUp: "Wheel up",
  WheelDown: "Wheel down",
  Escape: "Esc",
  Space: "Space",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Semicolon: ";",
  Quote: "'",
  Backslash: "\\",
};
export const keyName = (code: string) =>
  KEY_NAMES[code] ??
  code
    .replace(/^Key|^Digit/, "")
    .replace(
      /^(Shift|Alt|Control|Meta)(Left|Right)$/,
      (_, k: string, side: string) => `${side} ${k === "Control" ? "Ctrl" : k}`,
    )
    .replace(/^Arrow/, "")
    .replace(/^Numpad/, "Num ");

/** A bound key as shown everywhere it is named: 'unbound' when no key is on it. */
const boundName = (code: string | undefined) => keyName(code ?? "") || "unbound";
/** An action's key as named in play's words: its first bound key, else its second, else 'unbound'. */
export const actionKey = (binds: Record<string, string>, action: string) => boundName(keysOf(binds, action)[0]);

const CROSS: Record<string, [number, number, number]> = {
  Green: [61, 255, 122],
  Red: [255, 60, 60],
  Yellow: [255, 230, 60],
  Cyan: [60, 230, 255],
  White: [255, 255, 255],
  Magenta: [255, 80, 220],
};
/** The swatches that stay apart from the world's greens and reds for red-green colour blindness. */
const CROSS_SAFE = new Set(["Yellow", "Cyan", "White", "Magenta"]);

type Patch = Parameters<SettingsStore["update"]>[0];
interface Row {
  label: string;
  help: string;
  el: HTMLElement;
  sync: () => void;
}
interface Tab {
  name: string;
  rows: () => (Row | string)[];
  reset: () => Patch;
}

/** While a slider is held the menu steps aside but for its row, which stays where it is; it comes back on the release, a cancelled pointer or
 *  Escape, and on the returned call (the menu closing or changing page). `on`: the window. */
export function peekWhileHeld(set: Element | null, row: Element | null, on: EventTarget): () => void {
  set?.classList.add("peek");
  row?.classList.add("held");
  const key = (e: Event) => {
    if ((e as KeyboardEvent).key === "Escape") end();
  };
  const end = () => {
    set?.classList.remove("peek");
    row?.classList.remove("held");
    on.removeEventListener("pointerup", end);
    on.removeEventListener("pointercancel", end);
    on.removeEventListener("keydown", key, true);
  };
  on.addEventListener("pointerup", end);
  on.addEventListener("pointercancel", end);
  on.addEventListener("keydown", key, true);
  return end;
}

// The sliders whose effect shows in the game, not in the menu; every other slider keeps the menu up while dragged.
const PEEK_SLIDERS = new Set([
  "Brightness",
  "Field of view",
  "Render scale",
  "Sharpen",
  "Glow",
  "Motion blur",
  "HUD scale",
  "Map size",
]);

/** `status`: the round trip to the match (null while unknown); `leave` ends the session and goes to the start page;
 *  `region` is where the match is, among `arenas`, and `move` ends the session and plays in another. */
export function settingsMenu(
  settings: SettingsStore,
  o: {
    canvas?: HTMLCanvasElement;
    onOpen?: () => void;
    onClose?: () => void;
    status?: () => { ping: number | null; block?: number; name?: string } | null;
    leave?: () => void;
    region?: { arenas: Arena[]; at(): string | undefined; me(): string | undefined; move(to: string): void };
    /** Play under a canvas pushes into full screen (fullScreenPush.ts). */ fullPush?: boolean;
  },
) {
  if (!document.getElementById("hf-set-css")) {
    const s = document.createElement("style");
    s.id = "hf-set-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  // The crosshair's lines are the range's screen furniture; their look is set here, so the game and the settings
  // page's preview follow the setting.
  const crossStyle = document.createElement("style");
  document.head.append(crossStyle);
  // While the player watches through another's eyes the game's lines are that player's (crossFrom); the preview stays their own.
  let watchedCross: SightLook | null = null;
  const paintCross = (s: Settings) => {
    crossStyle.textContent = `${crossCss("#hf-lines", watchedCross ? { ...s.hud, ...watchedCross } : s.hud)}\n${crossCss(".hf-set .preview .xh", s.hud)}`;
  };
  paintCross(settings.value);
  settings.subscribe(paintCross);

  const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  const el = h("div", "hf-set");
  let page: "pause" | "settings" | null = null,
    tab = 0,
    capturing: string | null = null,
    unlockedAt = -Infinity,
    said = "";
  // The waiting row's own button: a click on it binds that mouse button; a click anywhere else lets the wait go.
  let waitOn: HTMLElement | null = null,
    navUp = false;
  // Ends the held slider's step aside (peekWhileHeld).
  let unpeek = () => {};
  const v = () => settings.value,
    D = defaults();
  const set = (patch: Patch) => {
    settings.update(patch);
    syncAll();
  };
  const tier = (patch: Partial<Settings["video"]>) => set({ video: { ...patch, preset: "custom" } });

  const help = h("div", "help"),
    helpBox = h("div", "helpbox"),
    body = h("div", "body"),
    nav = h("nav");
  let rows: Row[] = [];
  const syncAll = () => {
    for (const r of rows) r.sync();
    keepFocus();
  };
  const point = (text: string) => {
    said = "";
    help.classList.remove("bad");
    help.textContent = text;
  };
  const tell = (text: string, wrong = false) => {
    said = text;
    help.classList.toggle("bad", wrong);
    help.textContent = text;
  };
  const idle = () =>
    `Point at a setting to see what it does. Every change is used at once${settings.keeps ? " and kept in this browser." : ", but this browser won't save it: it is gone when you close or reload the page."}`;

  const row = (label: string, helpText: string | (() => string), val: HTMLElement, sync: () => void): Row => {
    const r = h("div", "row"),
      l = h("label", "", label),
      cell = h("div", "val"),
      text = () => (typeof helpText === "string" ? helpText : helpText());
    cell.append(val);
    r.append(l, cell);
    r.onmouseenter = () => {
      if (!capturing) point(text());
    };
    r.onmouseleave = () => {
      if (!capturing && !said) point(idle());
    };
    return {
      label,
      get help() {
        return text();
      },
      el: r,
      sync,
    };
  };
  // A typed value is kept as the box loses the focus: the browser is then moving it where the player clicked or tabbed.
  let committing = false;
  // Every typed box. Enter keeps what was typed and the focus; Escape puts the shown value back first (the menu then steps
  // back and takes the box away while focused, and the browser fires `change` on that), then goes on to the menu.
  const typed = (box: HTMLInputElement, label: string, shown: () => string, commit: (text: string) => void) => {
    box.type = "text";
    box.spellcheck = false;
    box.autocomplete = "off";
    box.setAttribute("aria-label", label);
    box.onchange = () => {
      committing = true;
      try {
        commit(box.value);
      } finally {
        committing = false;
      }
      box.value = shown();
    };
    box.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.stopPropagation();
        box.blur();
        box.focus();
        box.select();
      } else if (e.key === "Escape") box.value = shown();
    };
  };
  // A track, the value as a box that takes a typed number, and a button back to the default (shown when off it).
  const slider = (
    label: string,
    helpText: string,
    scale: SliderScale,
    get: () => number,
    put: (n: number) => void,
    def: () => number,
    show: (n: number) => string = (n) => String(n),
    read: (s: string) => number = Number,
  ) => {
    const wrap = h("div", "val"),
      input = h("input"),
      num = h("input", "num"),
      back = h("button", "back", "↺");
    input.type = "range";
    input.setAttribute("aria-label", label);
    input.min = String(scale.min);
    input.max = String(scale.max);
    input.step = String(scale.step);
    num.inputMode = "decimal";
    back.setAttribute("aria-label", `${label} back to the default`);
    // Only a change is put: on a preset's row a put that changes nothing would still make the preset Custom.
    const to = (n: number) => {
      if (Math.abs(n - get()) > 1e-9) put(n);
    };
    const sync = () => {
      const n = get();
      if (document.activeElement !== input) input.value = String(n);
      if (document.activeElement !== num) num.value = show(n);
      back.style.visibility = Math.abs(n - def()) < 1e-9 ? "hidden" : "";
      back.title = `Back to the default, ${show(def())}`;
    };
    input.oninput = () => {
      const n = Number(input.value);
      to(n);
      num.value = show(n);
    };
    input.onkeydown = (e) => {
      const dir = ({ ArrowRight: 1, ArrowLeft: -1 } as const)[e.key as "ArrowRight"];
      if (!dir || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      to(keyStep(scale, get(), dir));
      input.value = String(get());
      num.value = show(get());
    };
    typed(
      num,
      `${label}, typed`,
      () => show(get()),
      (text) => {
        const t = text.trim(),
          n = read(t.replace(",", "."));
        if (t && Number.isFinite(n)) to(onStep(scale, n));
        sync();
      },
    );
    back.onclick = () => {
      to(def());
      sync();
    };
    if (PEEK_SLIDERS.has(label))
      input.onpointerdown = () => {
        unpeek();
        unpeek = peekWhileHeld(wrap.closest(".hf-set"), wrap.closest(".row"), globalThis);
      };
    // The reset leads the track, so the value boxes end at the right edge with every other row's control.
    wrap.append(back, input, num);
    return row(label, helpText, wrap, sync);
  };
  // A box left with no number in it (a lone %) reads as none, not as 0.
  const fromPct = (s: string) => {
    const t = s.replace("%", "").trim();
    return t ? Number(t) / 100 : NaN;
  };
  // `again`: whether a press on the option already chosen still puts it.
  // A name given as a function is read again on each sync.
  const choice = <T>(
    label: string,
    helpText: string,
    options: [string | (() => string), T][],
    get: () => T,
    put: (t: T) => void,
    again = (_t: T) => false,
  ) => {
    const seg = h("div", "seg"),
      buttons = options.map(([name, t]) => {
        const b = h("button", "", typeof name === "string" ? name : name());
        b.setAttribute("role", "radio");
        b.onclick = () => {
          if (again(t) || JSON.stringify(t) !== JSON.stringify(get())) put(t);
        };
        seg.append(b);
        return [b, t, name] as const;
      });
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", label);
    // One tab stop per row, on the chosen option; arrows move along it.
    return row(label, helpText, seg, () => {
      const now = get();
      for (const [b, t, name] of buttons) {
        if (typeof name !== "string") b.textContent = name();
        const on = JSON.stringify(t) === JSON.stringify(now);
        b.classList.toggle("on", on);
        b.setAttribute("aria-checked", String(on));
        b.tabIndex = on ? 0 : -1;
      }
      if (!buttons.some(([b]) => b.tabIndex === 0)) buttons[0][0].tabIndex = 0;
    });
  };
  // The red dot's look, shared with whoever watches through the player's eyes (all but its size): shape, colour, brightness, size and the way back to the default.
  const dotRows = () => {
    const put = (r: Partial<ReticleStyle>) => set({ hud: { reticle: { ...v().hud.reticle, ...r } } }),
      named = (n: string) => n[0].toUpperCase() + n.slice(1);
    const reset = h("button", "", "Default");
    reset.onclick = () => set({ hud: { reticle: { ...defaultReticle }, reticleSize: D.hud.reticleSize } });
    return [
      choice(
        "Red dot shape",
        `The mark in a red dot sight. ${actionKey(v().controls.binds, "reticleNext")} and ${actionKey(v().controls.binds, "reticlePrev")} change it in play while one is fitted.`,
        reticles.map((r) => [named(r), r]),
        () => v().hud.reticle.reticle,
        (r) => put({ reticle: r }),
      ),
      choice(
        "Red dot colour",
        "The colour of the mark in a red dot sight.",
        reticleColours.map((c) => [named(c), c]),
        () => v().hud.reticle.colour,
        (c) => put({ colour: c }),
      ),
      slider(
        "Red dot brightness",
        "How bright the mark glows, 1 to 10: brighter lets a little more red light bleed round it, so it reads a little larger. Aiming through the sight, the mouse wheel sets it: up is brighter.",
        { min: 1, max: 10, step: 1 },
        () => v().hud.reticle.brightness,
        (n) => put({ brightness: n }),
        () => defaultReticle.brightness,
      ),
      slider(
        "Red dot size",
        "How large the mark is in a red dot sight, half to twice its own size. Only you see it.",
        { min: RETICLE_SIZE_RANGE[0], max: RETICLE_SIZE_RANGE[1], step: 0.05 },
        () => v().hud.reticleSize,
        (n) => set({ hud: { reticleSize: n } }),
        () => D.hud.reticleSize,
        pct,
        fromPct,
      ),
      row(
        "Red dot to default",
        `Puts the mark back to a red ${defaultReticle.reticle} at brightness ${defaultReticle.brightness} and its own size.`,
        reset,
        () => {
          reset.disabled =
            JSON.stringify(v().hud.reticle) === JSON.stringify(defaultReticle) &&
            v().hud.reticleSize === D.hud.reticleSize;
        },
      ),
    ];
  };
  const onOff = (label: string, helpText: string, get: () => boolean, put: (b: boolean) => void) =>
    choice(
      label,
      helpText,
      [
        ["Off", false],
        ["On", true],
      ],
      get,
      put,
    );
  const holdToggle = (label: string, helpText: string, get: () => boolean, put: (b: boolean) => void) =>
    choice(
      label,
      helpText,
      [
        ["Hold", false],
        ["Toggle", true],
      ],
      get,
      (b) => {
        put(b);
        const w = unwheel();
        if (w) tell(w, true);
      },
    );
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const two = (n: number) => n.toFixed(2);

  // A key taken off one action alone (unbind): the way off a key that does several.
  const clear = (slot: string) => {
    const r = unbind(v().controls.binds, slot, keyName);
    if ("refused" in r) return tell(`Not changed: ${r.refused}.`, true);
    set({ controls: { binds: r.binds } });
    fullKeys.binds(r.binds);
    tell(r.said);
    syncAll();
  };
  // Two boxes a row, the first key and the second (second()): either works the action.
  const bindRow = (action: string, label: string) => {
    const val = h("div", "val"),
      also = h("span", "info warn");
    val.append(also);
    const boxes = [action, second(action)].map((slot) => {
      const b = h("button", "key"),
        which = slot === action ? "" : ", second key";
      const wait = () => {
        capturing = slot;
        waitOn = b;
        tell(`${label}${which}: press a key or a mouse button, or turn the wheel. Esc cancels.`);
        syncAll();
      };
      // On the press, so the next press on the box is the button bound; a click from the keyboard (detail 0) starts it
      // too. The right button, or Delete on the box, clears it (a press while binding is the capture's, not the box's).
      b.onmousedown = (e) => {
        if (e.button === 0) wait();
        else if (e.button === 2) clear(slot);
      };
      b.onclick = (e) => {
        if (e.detail === 0) wait();
      };
      b.onkeydown = (e) => {
        if (e.code === "Delete") {
          e.preventDefault();
          clear(slot);
        }
      };
      val.append(b);
      return [slot, b] as const;
    });
    return row(
      label,
      "Click a box, then press a key or a mouse button, or turn the wheel; for the left button, click it again. Either box works the action. A key another action has does both, unless the two cannot share it. Right-click a box, or press Delete on it, to clear it. Jump and Climb over move together until Climb over gets its own.",
      val,
      () => {
        const binds = v().controls.binds;
        also.textContent = also.title = boxes
          .flatMap(([slot]) => {
            const what = alsoDoes(binds, slot);
            return what ? [`${keyName(binds[slot])} also does ${what}`] : [];
          })
          .join("; ");
        for (const [slot, b] of boxes) {
          b.classList.toggle("shared", !!alsoDoes(binds, slot));
          b.classList.toggle("wait", capturing === slot);
          b.textContent =
            capturing === slot
              ? "Press a key"
              : slot === action
                ? boundName(v().controls.binds[slot])
                : keyName(v().controls.binds[slot] ?? "") || "—";
        }
      },
    );
  };
  const fixedRow = (k: FixedKey) => {
    const cell = h("div", "val"),
      shown = k.keys.map(keyName).join(" ");
    cell.append(h("span", "cap", shown));
    return row(k.label, `The game reads ${shown} itself: it cannot be moved.`, cell, () => {});
  };
  const take = (code: string) => {
    const action = capturing!;
    capturing = null;
    if (code === "Escape") {
      tell("Not changed.");
      syncAll();
      return;
    }
    const r = rebind(v().controls.binds, action, code, keyName, wheelHeld(v().controls));
    if ("refused" in r) tell(`Not changed: ${r.refused}.`, true);
    else {
      const before = { ...v().controls.binds };
      set({ controls: { binds: r.binds } });
      fullKeys.binds(r.binds);
      const warn = ctrlBindWarning(before, r.binds);
      tell(warn ? `${r.said} ${warn}` : r.said, !!warn);
    }
    syncAll();
  };
  // A held action left on the wheel (by a switch to hold or a reset) is taken off it; what was done is said where a rebind's is.
  const unwheel = (): string => {
    const r = offWheel(v().controls.binds, wheelHeld(v().controls));
    if (!r.moved.length) return "";
    set({ controls: { binds: r.binds } });
    fullKeys.binds(r.binds);
    return offWheelSaid(r.moved, r.binds, keyName);
  };

  const size = h("span", "info");
  const fullBtn = h("button"),
    fullKeys = fullScreenKeys(document, navigator, () => {
      if (page === "settings") fullRow.sync();
    });
  // The keys are locked in the same click, before full screen is asked for (keyboardLock.ts).
  const goFull = () => {
    fullKeys.ask(v().controls.binds);
    return document.documentElement.requestFullscreen?.() ?? Promise.reject(new Error("no full screen"));
  };
  // Called only from a click or a key press of the player's: Esc is none a browser lets ask, so resuming by it never asks.
  // After Leave full screen the menu's own close does not ask; the prompt in play does, until full screen is back.
  let leftByHand = false;
  document.addEventListener("fullscreenchange", () => {
    if (document.fullscreenElement) leftByHand = false;
  });
  const pushFull = (): Promise<unknown> | null =>
    o.canvas && o.fullPush && fullWanted(document, v().video.fullScreen) ? goFull() : null;
  const closeAsks = () => {
    if (!leftByHand) void pushFull()?.catch(() => {});
  };
  fullBtn.onclick = () => {
    if (document.fullscreenElement) {
      leftByHand = true;
      void document.exitFullscreen();
    } else void goFull().catch(() => tell("The browser would not go full screen.", true));
  };
  const fullWrap = h("div", "val");
  fullWrap.append(size, fullBtn);
  const fullRow = row(
    "Full screen",
    () =>
      `Fills the whole screen with the game. Shown beside it: the window's size and the pixels drawn. A browser only goes full screen on a click, so it is not kept between visits.${fullKeys.worked() ? " In full screen a tap of Esc opens the menu; hold Esc to leave full screen." : ""}`,
    fullWrap,
    () => {
      fullBtn.textContent = document.fullscreenElement ? "Leave full screen" : "Full screen";
      size.textContent = `${innerWidth}×${innerHeight} window${o.canvas ? ` · ${o.canvas.width}×${o.canvas.height} drawn` : ""}`;
    },
  );
  addEventListener("resize", () => {
    if (page === "settings") fullRow.sync();
  });
  document.addEventListener("fullscreenchange", () => {
    if (page === "settings") fullRow.sync();
  });

  // What the start check found wrong with this browser and card, read when shown: the check runs after the door's menu exists.
  const setupText = h("span", "setup");
  const setupRow = row(
    "Your setup",
    () => {
      const f = setupFound();
      return f?.length
        ? f.map((w) => `${w.title} ${w.step}`).join(" ")
        : "The start check looks at the browser and graphics card for anything that would make the game run worse: an old browser, drawing in software, the power-saving chip, Linux.";
    },
    setupText,
    () => {
      const f = setupFound();
      setupText.textContent =
        f === null
          ? "Not checked yet"
          : f.length
            ? f.map((w) => SETUP_SHORT[w.id]).join(" · ")
            : "Nothing found to fix";
      // With nothing to tell it is one row less to read.
      const row = setupText.closest<HTMLElement>(".row");
      if (row) row.hidden = !f?.length;
    },
  );
  onSetup(() => {
    if (page === "settings") setupRow.sync();
  });

  const preview = h("div", "preview"),
    xh = h("span", "xh");
  for (let i = 0; i < CROSS_PARTS; i++) xh.append(h("i"));
  preview.append(xh);
  const previewWrap = h("div", "val");
  previewWrap.append(preview);
  const previewRow = row("Preview", "The crosshair as the game draws it, over sky and ground.", previewWrap, () => {});
  const px = (label: string, helpText: string, k: keyof typeof CROSSHAIR_PX) =>
    slider(
      label,
      helpText,
      { min: CROSSHAIR_PX[k][0], max: CROSSHAIR_PX[k][1], step: 1 },
      () => v().hud[k],
      (n) => set({ hud: { [k]: n } }),
      () => D.hud[k],
      (n) => `${n} px`,
      (t) => parseFloat(t),
    );
  // Swatches for the common colours, and any colour typed as hex.
  const crossRow = (() => {
    const wrap = h("div", "val"),
      seg = h("div", "seg"),
      hex = h("input", "num hex");
    hex.maxLength = 7;
    const pick = (c: [number, number, number]) => {
      if (toHex(c) !== toHex(v().hud.crosshair)) set({ hud: { crosshair: c } });
    };
    const buttons = Object.entries(CROSS).map(([name, c]) => {
      const b = h("button", "sw");
      b.title = CROSS_SAFE.has(name) ? `${name}: clear with colour blindness` : name;
      b.setAttribute("aria-label", name);
      b.style.background = `rgb(${c.join(",")})`;
      b.onclick = () => pick(c);
      seg.append(b);
      return [b, c] as const;
    });
    typed(
      hex,
      "Crosshair colour as hex",
      () => toHex(v().hud.crosshair),
      (text) => {
        const c = parseHex(text);
        if (c) pick(c);
        else if (text.trim()) tell("A colour is six hex digits, as #3dff7a.", true);
      },
    );
    wrap.append(seg, hex);
    return row(
      "Crosshair colour",
      "The colour of the crosshair: pick one, or type any colour as six hex digits (#3dff7a). Yellow, cyan, white and magenta stay clear with red-green colour blindness.",
      wrap,
      () => {
        const now = JSON.stringify(v().hud.crosshair);
        for (const [b, c] of buttons) {
          const on = JSON.stringify(c) === now;
          b.classList.toggle("on", on);
          b.setAttribute("aria-pressed", String(on));
          b.tabIndex = on ? 0 : -1;
        }
        if (!buttons.some(([b]) => b.tabIndex === 0)) buttons[0][0].tabIndex = 0;
        if (document.activeElement !== hex) hex.value = toHex(v().hud.crosshair);
      },
    );
  })();

  // The HUD accent: the browser's full colour picker, a hex box and a reset. A dark pick is drawn lifted and one near a
  // team colour is warned about; neither is refused.
  const accentRow = (() => {
    const wrap = h("div", "val"),
      pick = h("input", "acc"),
      hex = h("input", "num hex"),
      back = h("button", "", "Reset"),
      warn = h("span", "info");
    pick.type = "color";
    pick.setAttribute("aria-label", "HUD accent colour");
    hex.maxLength = 7;
    const put = (c: [number, number, number]) => {
      if (toHex(c) !== toHex(v().hud.accent)) set({ hud: { accent: c } });
    };
    pick.oninput = () => {
      const c = parseHex(pick.value);
      if (c) put(c);
    };
    typed(
      hex,
      "HUD accent colour as hex",
      () => toHex(v().hud.accent),
      (text) => {
        const c = parseHex(text);
        if (c) put(c);
        else if (text.trim()) tell("A colour is six hex digits, as #dcab55.", true);
      },
    );
    back.onclick = () => put([...D.hud.accent]);
    wrap.append(pick, hex, back, warn);
    return row(
      "HUD accent colour",
      "The colour of the HUD's lines and glows, the gun in hand on the list and the map arrow. Team, health, armour and hurt colours keep their own.",
      wrap,
      () => {
        const a = v().hud.accent,
          shown = accentHex(a),
          clash = accentClash(a);
        if (document.activeElement !== hex) hex.value = toHex(a);
        if (document.activeElement !== pick) pick.value = toHex(a);
        warn.textContent = clash
          ? `Close to the ${clash} team's colour`
          : shown !== toHex(a)
            ? `Too dark to read: drawn as ${shown}`
            : "";
        warn.classList.toggle("warn", !!clash);
      },
    );
  })();

  // A tiered row's way back is the chosen preset's value; on Custom, the preset last chosen this visit, else Medium.
  let lastPreset: Exclude<Preset, "custom"> = "medium";
  const tierDef = (k: "renderScale" | "sharpen" | "bloom" | "motionBlur") => () => {
    const p = v().video.preset;
    if (p !== "custom") lastPreset = p;
    return PRESETS[lastPreset][k];
  };
  const TABS: Tab[] = [
    {
      name: "Graphics",
      rows: () => [
        "Display",
        setupRow,
        fullRow,
        onOff(
          "Play in full screen",
          "Entering a match goes full screen, and after leaving it a click or a key in play goes back. Off, the game stays in the window until Full screen is pressed.",
          () => v().video.fullScreen,
          (b) => set({ video: { fullScreen: b } }),
        ),
        choice(
          "Frame cap",
          "Draws at most this many frames a second. Screen draws one for every frame the screen shows. A cap saves power and heat; it never makes a frame faster.",
          FRAME_CAPS.map((n): [string, number] => [n ? `${n}` : "Screen", n]),
          () => v().video.frameCap,
          (n) => set({ video: { frameCap: n } }),
        ),
        onOff(
          "Show frame rate",
          "A frames-a-second counter in the top left corner. No measurable cost.",
          () => v().video.showFps,
          (b) => set({ video: { showFps: b } }),
        ),
        slider(
          "Brightness",
          "Darkens the whole picture, down to four fifths. It never goes brighter than the presets draw, so shade looks no lighter to you than to anyone else. No frame cost.",
          { min: EXPOSURE_RANGE[0], max: EXPOSURE_RANGE[1], step: 0.01 },
          () => v().video.exposure,
          (n) => set({ video: { exposure: n } }),
          () => D.video.exposure,
          pct,
          fromPct,
        ),
        slider(
          "Field of view",
          "How wide the view is, in degrees across a 4:3 screen (90 by default). Wider shows more at the sides and draws more of the world, which costs frame time in built-up places.",
          { min: FOV_RANGE[0], max: FOV_RANGE[1], step: 1 },
          () => v().video.fov,
          (n) => set({ video: { fov: n } }),
          () => D.video.fov,
        ),
        "Quality",
        choice<Preset | "auto">(
          "Quality preset",
          "Sets every row below at once. Changing one of them makes it Custom. Auto picks Low, Medium or High from a short check of this computer while the game loads, and checks again on the next load when chosen again or on another graphics card. How thick the grass fills in follows the preset the game was loaded with (how far it and every plant draws does not): a new preset changes it at the next load. Custom fills in like Medium.",
          [
            [() => (v().video.auto && v().video.autoCard !== null ? `Auto (${v().video.preset})` : "Auto"), "auto"],
            ["Low", "low"],
            ["Medium", "medium"],
            ["High", "high"],
            ["Ultra", "ultra"],
            ["Custom", "custom"],
          ],
          () => (v().video.auto ? "auto" : v().video.preset),
          (p) => {
            if (p === "auto") settings.chooseAuto();
            else if (p !== "custom") settings.applyPreset(p);
            syncAll();
          },
          (p) => p === "auto" || settings.tierUnsaved,
        ),
        slider(
          "Render scale",
          "The share of the screen's pixels drawn, then stretched to fit. Lower is faster and softer: at 70 the card draws about half the pixels of 100.",
          { min: RENDER_SCALE_RANGE[0], max: RENDER_SCALE_RANGE[1], step: 0.01 },
          () => v().video.renderScale,
          (n) => tier({ renderScale: n }),
          tierDef("renderScale"),
          pct,
          fromPct,
        ),
        choice<AAMode>(
          "Anti-aliasing",
          "Smooths stair-stepped edges. Temporal is the smoothest and dearest; Fast blurs a little and costs less; Off shimmers and costs nothing.",
          [
            ["Temporal", "traa"],
            ["Fast", "fxaa"],
            ["Off", "off"],
          ],
          () => v().video.aa,
          (aa) => tier({ aa }),
        ),
        slider(
          "Sharpen",
          "Crisps the picture after smoothing. Cheap: one pass over the screen; 0 turns the pass off.",
          { min: 0, max: 1, step: 0.01 },
          () => v().video.sharpen,
          (n) => tier({ sharpen: n }),
          tierDef("sharpen"),
          pct,
          fromPct,
        ),
        choice(
          "Shadows",
          "Shadow detail: the shadow map is 1024, 2048 or 4096 pixels across. Higher is sharper and costs more frame time. Shadows cannot be turned off: they are cover.",
          [
            ["Low", 1],
            ["Medium", 2],
            ["High", 3],
          ],
          () => v().video.shadowQuality,
          (q) => tier({ shadowQuality: q as 1 | 2 | 3 }),
        ),
        choice<VideoSettings["gi"]>(
          "Ambient light",
          "Shading darkens corners and creases; Bounce also lets light bounce off walls and is the dearest effect here. Off costs nothing.",
          [
            ["Off", "off"],
            ["Shading", "ao"],
            ["Bounce", "ssgi"],
          ],
          () => v().video.gi,
          (gi) => tier({ gi }),
        ),
        onOff(
          "Reflections",
          "Reflections of the scene in shiny surfaces, traced on the screen. A full-screen pass: one of the dearer effects.",
          () => v().video.ssr,
          (b) => tier({ ssr: b }),
        ),
        slider(
          "Glow",
          "How much bright light glows past its edges. Kept at 60 or more so glare is alike for everyone. One blur pass at any level.",
          { min: BLOOM_RANGE[0], max: BLOOM_RANGE[1], step: 0.01 },
          () => v().video.bloom,
          (n) => tier({ bloom: n }),
          tierDef("bloom"),
          pct,
          fromPct,
        ),
        slider(
          "Motion blur",
          "Blurs what moves fast across the view. 0 turns the pass off; above 0 it costs one full-screen pass.",
          { min: MOTION_BLUR_RANGE[0], max: MOTION_BLUR_RANGE[1], step: 0.01 },
          () => v().video.motionBlur,
          (n) => tier({ motionBlur: n }),
          tierDef("motionBlur"),
          pct,
          fromPct,
        ),
      ],
      reset: () => {
        const d = defaults().video;
        return {
          video: {
            preset: d.preset,
            ...PRESETS.medium,
            auto: d.auto,
            autoCard: d.autoCard,
            fov: d.fov,
            exposure: d.exposure,
            showFps: d.showFps,
            fullScreen: d.fullScreen,
            frameCap: d.frameCap,
            scopeBlur: d.scopeBlur,
          },
        };
      },
    },
    {
      name: "Sound",
      rows: () => [
        "Volume",
        slider(
          "Master volume",
          "Everything the game plays.",
          { min: 0, max: 1, step: 0.01 },
          () => v().audio.master,
          (n) => set({ audio: { master: n } }),
          () => D.audio.master,
          pct,
          fromPct,
        ),
        slider(
          "Effects volume",
          "Shots, steps, reloads, impacts and hits, under the master volume.",
          { min: 0, max: 1, step: 0.01 },
          () => v().audio.sfx,
          (n) => set({ audio: { sfx: n } }),
          () => D.audio.sfx,
          pct,
          fromPct,
        ),
        slider(
          "Interface volume",
          "Menus and a match's start and end, under the master volume.",
          { min: 0, max: 1, step: 0.01 },
          () => v().audio.interface,
          (n) => set({ audio: { interface: n } }),
          () => D.audio.interface,
          pct,
          fromPct,
        ),
        slider(
          "Ambience volume",
          "The sea, wind, birds and the distant sounds of a place, under the master volume; they dip under gunfire.",
          { min: 0, max: 1, step: 0.01 },
          () => v().audio.ambience,
          (n) => set({ audio: { ambience: n } }),
          () => D.audio.ambience,
          pct,
          fromPct,
        ),
        slider(
          "Music volume",
          "The menu music and the win and loss stingers, under the master volume; it dips under footsteps.",
          { min: 0, max: 1, step: 0.01 },
          () => v().audio.music,
          (n) => set({ audio: { music: n } }),
          () => D.audio.music,
          pct,
          fromPct,
        ),
        slider(
          "Hit sound volume",
          "The sounds that say your shot landed, on the head or for a kill, under the effects volume.",
          { min: 0, max: 1, step: 0.01 },
          () => v().audio.hitVolume,
          (n) => set({ audio: { hitVolume: n } }),
          () => D.audio.hitVolume,
          pct,
          fromPct,
        ),
        "Output",
        choice<Settings["audio"]["output"]>(
          "Output",
          "What you listen on. Headphones keep the full range from a step to a shot. Speakers squeeze it a little so steps carry over a room. Night squeezes it hard, so shots stand far less above steps, for playing quietly.",
          [
            ["Headphones", "headphones"],
            ["Speakers", "speakers"],
            ["Night", "night"],
          ],
          () => v().audio.output,
          (o) => set({ audio: { output: o } }),
        ),
        onOff(
          "Mute when hidden",
          "Silences the game while its tab or window is hidden, and brings the sound back when you return.",
          () => v().audio.muteOnBlur,
          (b) => set({ audio: { muteOnBlur: b } }),
        ),
        "Sounds",
        onOff(
          "Hit sounds",
          "The sounds that say your shot landed, on the head or for a kill. Off leaves the marker on the crosshair alone.",
          () => v().audio.hitSounds,
          (b) => set({ audio: { hitSounds: b } }),
        ),
        onOff(
          "Directional sound (HRTF)",
          "Places a sound in front, behind, above or below by the shape of the head. Off places it left or right only. Best with headphones; a small cost per sound.",
          () => v().audio.hrtf,
          (b) => set({ audio: { hrtf: b } }),
        ),
      ],
      reset: () => ({ audio: { ...defaults().audio } }),
    },
    {
      name: "Controls",
      rows: () => [
        "Mouse",
        slider(
          "General sensitivity",
          "How far the view turns for a move of the mouse from the hip, 1 to 100. At 50 a count turns it 0.126°, and the turn follows the figure: 100 turns twice as far.",
          SENSITIVITY,
          () => v().controls.hipLook,
          (n) => set({ controls: { hipLook: n } }),
          () => D.controls.hipLook,
        ),
        slider(
          "Aimed sensitivity",
          "How far the view turns for a move of the mouse while looking down open sights or a red dot, 1 to 100. A figure turns as far as the same figure from the hip.",
          SENSITIVITY,
          () => v().controls.aimLook,
          (n) => set({ controls: { aimLook: n } }),
          () => D.controls.aimLook,
        ),
        slider(
          "Vertical multiplier",
          "Up and down against across: below 1 the view climbs slower than it turns.",
          VERTICAL,
          () => v().controls.verticalSensitivity,
          (n) => set({ controls: { verticalSensitivity: n } }),
          () => D.controls.verticalSensitivity,
          two,
        ),
        onOff(
          "Invert mouse",
          "Mouse forward looks down, as in a plane.",
          () => v().controls.invertY,
          (b) => set({ controls: { invertY: b } }),
        ),
        "Hold or toggle",
        holdToggle(
          "Crouch",
          "Hold: crouched while the key is down. Toggle: a press crouches, the next stands.",
          () => v().controls.toggleCrouch,
          (b) => set({ controls: { toggleCrouch: b } }),
        ),
        holdToggle(
          "Sprint",
          "Hold: sprinting while the key is down. Toggle: a press starts it, the next stops it.",
          () => v().controls.toggleSprint,
          (b) => set({ controls: { toggleSprint: b } }),
        ),
        holdToggle(
          "Walk",
          "Hold: walking quietly while the key is down. Toggle: a press starts it, the next stops it.",
          () => v().controls.toggleWalk,
          (b) => set({ controls: { toggleWalk: b } }),
        ),
        holdToggle(
          "Aim",
          "Hold: down the sights while the button is down. Toggle: a press aims, the next lowers.",
          () => v().controls.toggleAds,
          (b) => set({ controls: { toggleAds: b } }),
        ),
        choice(
          "Default fire mode",
          "How a gun that can fire full auto starts when you pick it up or draw it at a spawn: full auto, or one round a press.",
          [
            ["Full auto", "auto" as const],
            ["Single shot", "single" as const],
          ],
          () => v().controls.fireMode,
          (m) => set({ controls: { fireMode: m } }),
        ),
        onOff(
          "Auto-reload",
          "On: the gun reloads when its magazine runs out with fire held, or when fire is pressed on an empty one. Off: an empty gun only clicks until the reload key is pressed.",
          () => v().controls.autoReload,
          (b) => set({ controls: { autoReload: b } }),
        ),
      ],
      reset: () => {
        const d = defaults().controls;
        return {
          controls: {
            hipLook: d.hipLook,
            aimLook: d.aimLook,
            verticalSensitivity: d.verticalSensitivity,
            invertY: d.invertY,
            toggleCrouch: d.toggleCrouch,
            toggleSprint: d.toggleSprint,
            toggleWalk: d.toggleWalk,
            toggleAds: d.toggleAds,
            autoReload: d.autoReload,
            fireMode: d.fireMode,
          },
        };
      },
    },
    {
      name: "Keys",
      rows: () =>
        KEY_GROUPS.flatMap((g) => [
          g.name,
          ...g.rows.map((r) => (typeof r === "string" ? bindRow(r, BIND_LABELS[r]) : fixedRow(r))),
        ]),
      reset: () => ({ controls: { binds: { ...DEFAULT_BINDS } } }),
    },
    {
      name: "Interface",
      rows: () => [
        "Crosshair",
        previewRow,
        crossRow,
        slider(
          "Crosshair opacity",
          "How solid the crosshair is, from faint to full.",
          { min: CROSSHAIR_ALPHA[0], max: CROSSHAIR_ALPHA[1], step: 0.01 },
          () => v().hud.crosshairAlpha,
          (n) => set({ hud: { crosshairAlpha: n } }),
          () => D.hud.crosshairAlpha,
          pct,
          fromPct,
        ),
        px("Crosshair length", "How long each of the four lines is.", "crosshairLength"),
        px("Crosshair gap", "The space between the centre and each line.", "crosshairGap"),
        px("Crosshair thickness", "How thick the lines and the centre dot are.", "crosshairThickness"),
        onOff(
          "Centre dot",
          "A dot at the very centre, as wide as the lines are thick (a pixel wider when that is even, so it sits in the middle).",
          () => v().hud.crosshairDot,
          (b) => set({ hud: { crosshairDot: b } }),
        ),
        onOff(
          "Crosshair outline",
          "A dark edge round the lines and dot, so they show on bright ground.",
          () => v().hud.crosshairOutline,
          (b) => set({ hud: { crosshairOutline: b } }),
        ),
        px("Outline thickness", "How wide the dark edge is, when on.", "crosshairOutlineWidth"),
        "Red dot",
        ...dotRows(),
        "HUD",
        accentRow,
        slider(
          "HUD scale",
          "The size of the map, compass, kill feed, health and gun blocks, each from its own corner. The crosshair keeps its size.",
          { min: HUD_SCALE_RANGE[0], max: HUD_SCALE_RANGE[1], step: 0.01 },
          () => v().hud.scale,
          (n) => set({ hud: { scale: n } }),
          () => D.hud.scale,
          pct,
          fromPct,
        ),
        slider(
          "Map size",
          "The size of the map in the top left, over the HUD scale.",
          { min: MAP_SCALE_RANGE[0], max: MAP_SCALE_RANGE[1], step: 0.01 },
          () => v().hud.mapScale,
          (n) => set({ hud: { mapScale: n } }),
          () => D.hud.mapScale,
          pct,
          fromPct,
        ),
        "Match",
        slider(
          "Kill feed lines",
          "Kills listed at the top right at most. 0 hides the feed.",
          { min: FEED_LINES_RANGE[0], max: FEED_LINES_RANGE[1], step: 1 },
          () => v().hud.feedLines,
          (n) => set({ hud: { feedLines: n } }),
          () => D.hud.feedLines,
        ),
        onOff(
          "Numbers of the connection",
          `Under the map: the region, its delay, and how long your last shot took to be answered. ${actionKey(v().controls.binds, "numbers")} shows and hides them in play.`,
          () => v().hud.netLine,
          (b) => set({ hud: { netLine: b } }),
        ),
        onOff(
          "Death cam",
          "After a death online, the last moments from the killer's eye. Off shows only who did it and the wait.",
          () => v().hud.deathCam,
          (b) => set({ hud: { deathCam: b } }),
        ),
        "Accessibility",
        onOff(
          "Sound captions",
          "Short captions under the crosshair for the sounds of others you hear: gunfire, footsteps and bullets striking near you, near or far, with an arrow to the way each came from. Your own sounds are not captioned.",
          () => v().hud.captions,
          (b) => set({ hud: { captions: b } }),
        ),
        choice<Palette>(
          "Colour-blind palette",
          "Changes the colours that tell the sides, a kill, armour and low health apart, for the kind of colour blindness named. Off keeps the game's own colours.",
          [
            ["Off", "off"],
            ["Protanopia", "protanopia"],
            ["Deuteranopia", "deuteranopia"],
            ["Tritanopia", "tritanopia"],
          ],
          () => v().hud.palette,
          (p) => set({ hud: { palette: p } }),
        ),
      ],
      reset: () => ({ hud: { ...defaults().hud } }),
    },
  ];

  let leaving = false,
    gone: "hit" | "silent" | undefined,
    credits = false,
    moving: RegionList | null = null;
  const stay = () => {
    moving?.stop();
    moving = null;
  };
  const movePanel = h("div", "panel pause");
  const closeRegions = () => {
    stay();
    draw();
    stops(el)[2]?.focus();
  };
  function openRegions() {
    const { arenas, at, me, move } = o.region!;
    const back = h("button", "", "Back"),
      go = h("button", "", ""),
      from = at();
    const list = (moving = regionList(arenas, {
      at: from,
      me: me(),
      join: move,
      changed: () => {
        const to = moving?.region();
        go.hidden = !to || to.name === from || !moving?.answers();
        if (to) go.textContent = `Play in ${titleOf(to)}`;
      },
    }));
    go.hidden = true;
    go.onclick = () => {
      const to = list.region();
      if (to && to.name !== from) move(to.name);
    };
    back.onclick = closeRegions;
    movePanel.replaceChildren(
      h("h2", "", "Region"),
      list.el,
      h("p", "", "In another region you join another match, and give up your place in this one."),
      go,
      back,
    );
    draw();
    back.focus();
  }
  let creditsMod: typeof import("./credits.ts") | null = null,
    creditsNote = "Loading the credits…";
  // The round trip to the match, kept current while the menu is up.
  const meta = h("p", "meta");
  const named = h("p", "meta");
  const paintMeta = () => {
    let s: ReturnType<NonNullable<typeof o.status>> = null;
    try {
      s = o.status?.() ?? null;
    } catch {
      /* no session to ask yet */
    }
    named.textContent = s?.name ? `You play as ${s.name}` : "";
    meta.textContent = s
      ? `Ping ${s.ping === null ? "–" : `${s.ping} ms`}${s.block ? ` · Your last shot is in block ${s.block.toLocaleString("en")}` : ""}`
      : "";
  };
  setInterval(() => {
    if (page === "pause" && !leaving && !credits && !moving) paintMeta();
  }, 500);
  // Drawing moves the tab bar into the new page, which drops the focus: it is put back on the tab.
  const tabButtons = TABS.map((t, i) => {
    const b = h("button", "", t.name);
    b.setAttribute("role", "tab");
    b.onclick = () => {
      tab = i;
      capturing = null;
      draw();
      b.focus();
    };
    return b;
  });
  nav.setAttribute("role", "tablist");
  nav.append(...tabButtons);
  const foot = h("footer");
  const draw = () => {
    if (page === "pause") {
      const panel = h("div", credits ? "panel pause cred" : "panel pause");
      if (gone) {
        panel.append(h("h2", "", "Leaving…"), h("p", "", gone === "hit" ? "You were hit just now, so your soldier has to stay a few seconds longer." : "The session hasn't answered yet. This can take a few seconds."));
        el.replaceChildren(panel);
        return;
      }
      if (credits) {
        const back = h("button", "", "Back");
        back.onclick = closeCredits;
        panel.append(h("h2", "", "Credits"), creditsMod ? creditsMod.creditsList(h) : h("p", "", creditsNote), back);
        el.replaceChildren(panel);
        back.focus();
        return;
      }
      if (leaving) {
        const stay = h("button", "", "Stay"),
          go = h("button", "danger", "Leave match");
        stay.onclick = () => {
          leaving = false;
          draw();
          stops(el)[2]?.focus();
        };
        go.onclick = () => o.leave?.();
        panel.append(
          h("h2", "", "Leave the match?"),
          h("p", "", "You go back to the start page and give up your place in this match. Esc stays."),
          stay,
          go,
        );
        el.replaceChildren(panel);
        return;
      }
      if (moving) {
        el.replaceChildren(movePanel);
        return;
      }
      const resume = h("button", "", "Resume"),
        open = h("button", "", "Settings");
      resume.onclick = () => {
        show(null);
        closeAsks();
      };
      open.onclick = () => show("settings");
      panel.append(h("h2", "", "Menu"), resume, open);
      if (o.region) {
        const { arenas, at } = o.region,
          here = arenas.find((a) => a.name === at());
        if (arenas.length > 1) {
          const other = h("button", "", `Region: ${here ? titleOf(here) : "…"}`);
          other.onclick = openRegions;
          panel.append(other);
        }
        panel.append(inviteButton(() => at() ?? arenas[0]?.name));
      }
      if (o.leave) {
        const leave = h("button", "", "Leave match");
        leave.onclick = () => {
          leaving = true;
          draw();
          stops(el)[0]?.focus();
        };
        panel.append(leave);
      }
      const open2 = h("button", "", "Credits");
      open2.onclick = openCredits;
      panel.append(open2);
      panel.append(h("p", "", "The match goes on while this is open. Esc resumes."), named, meta);
      el.replaceChildren(panel);
      paintMeta();
      return;
    }
    const panel = h("div", "panel page"),
      head = h("header"),
      top = h("div", "top"),
      reset = h("button", "", `Reset ${TABS[tab].name.toLowerCase()}`),
      done = h("button", "", "Done");
    top.append(h("h2", "", "Settings"), h("span", "keys", "Arrows move · Esc goes back"));
    tabButtons.forEach((b, i) => {
      b.classList.toggle("on", i === tab);
      b.setAttribute("aria-selected", String(i === tab));
      b.tabIndex = i === tab ? 0 : -1;
    });
    foot.replaceChildren();
    head.append(top, nav);
    reset.onclick = () => {
      capturing = null;
      set(TABS[tab].reset());
      fullKeys.binds(v().controls.binds);
      const w = unwheel();
      tell(`${TABS[tab].name} set back to the defaults.${w && ` ${w}`}`, !!w);
    };
    done.onclick = () => {
      show(null);
      closeAsks();
    };
    foot.append(helpBox, reset, done);
    const items = TABS[tab].rows();
    rows = items.filter((r): r is Row => typeof r !== "string");
    body.replaceChildren(...items.map((r) => (typeof r === "string" ? h("h3", "", r) : r.el)));
    body.scrollTop = 0;
    panel.append(head, body, foot);
    el.replaceChildren(panel);
    point(idle());
    // Every row's words laid unseen in one place, so the box is as tall as the longest and pointing at a row moves nothing.
    helpBox.replaceChildren(...[idle(), ...rows.map((r) => r.help)].map((t) => h("div", "room", t)), help);
    syncAll();
  };
  const openCredits = () => {
    credits = true;
    if (!creditsMod) {
      creditsNote = "Loading the credits…";
      // A failed load is said on the panel and reported as a page error.
      void import("./credits.ts").then(
        (m) => {
          creditsMod = m;
          if (page === "pause" && credits) draw();
        },
        (e: unknown) => {
          creditsNote = "The credits could not load. Reload the page to try again.";
          if (page === "pause" && credits) draw();
          reportError(e);
        },
      );
    }
    draw();
  };
  // With no game behind (the front door), Credits closes to the page under the menu.
  const closeCredits = () => {
    if (!o.canvas) {
      show(null);
      return;
    }
    credits = false;
    draw();
    stops(el)
      .find((b) => b.textContent === "Credits")
      ?.focus();
  };
  const show = (to: typeof page) => {
    const was = page;
    unpeek();
    page = to;
    capturing = null;
    leaving = false;
    credits = false;
    stay();
    el.style.display = to ? "flex" : "none";
    document.body.classList.toggle("hf-menu-up", !!to);
    el.classList.toggle("paged", to === "settings");
    if (to && !was) o.onOpen?.();
    // Focus starts on the menu's first button, on Settings when back from the page, and on the open tab in the page.
    if (to) {
      draw();
      if (to !== was)
        (to === "settings"
          ? tabButtons[tab]
          : el.querySelectorAll<HTMLElement>(".pause button")[was === "settings" ? 1 : 0]
        )?.focus();
    }
    // What of a save could not be read is said once, on the settings page.
    if (to === "settings" && settings.defaulted.length) {
      tell(defaultedSaid(settings.defaulted), true);
      settings.defaulted = [];
    }
    // A browser refuses the mouse for about a second after Escape gave it back: the next click on the game takes it then.
    else if (o.canvas) void lockPointer(o.canvas);
    else if (was) o.onClose?.();
  };
  // Before the game's own keys: a key being bound is the menu's alone.
  addEventListener(
    "keydown",
    (e) => {
      if (!capturing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) take(e.code);
    },
    true,
  );
  // The left button binds on the box and lets go anywhere else; any other button binds wherever it is pressed.
  addEventListener(
    "mousedown",
    (e) => {
      if (!capturing) return;
      if (e.button === 0 && (!(e.target instanceof Node) || !waitOn?.contains(e.target))) {
        capturing = null;
        tell("Not changed.");
        syncAll();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      navUp = navButton(e.button);
      take(`Mouse${e.button}`);
    },
    true,
  );
  // The browser goes back or forward as a side button is let go: not on the press that bound it.
  addEventListener(
    "mouseup",
    (e) => {
      if (navUp && navButton(e.button)) {
        e.preventDefault();
        navUp = false;
      }
    },
    true,
  );
  // A side button a bind holds goes neither back nor forward while the menu is up, here and on the front door.
  for (const t of ["mousedown", "mouseup"] as const)
    addEventListener(t, (e) => {
      if (page && navKept(e.button, v().controls.binds)) e.preventDefault();
    });
  // One bind a swipe: a sideways turn, a pinch and a swipe's tail bind nothing (wheelGesture, as play reads them).
  const gesture = wheelGesture();
  addEventListener(
    "wheel",
    (e) => {
      const step = gesture(e);
      if (!capturing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (step) take(wheelCode(e.deltaY));
    },
    { capture: true, passive: false },
  );
  el.addEventListener("contextmenu", (e) => e.preventDefault());
  // Arrows: left and right along the tab bar, a choice row and the footer (a slider or a text box keeps them); up and
  // down between rows. A press with the focus off the menu puts it back on it.
  const ARROWS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const seen = (e: HTMLElement) => e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden";
  const stops = (r: Element) =>
    [...r.querySelectorAll<HTMLElement>("button, input")].filter(
      (e) => !(e as HTMLButtonElement).disabled && !(e as HTMLInputElement).readOnly && seen(e),
    );
  const lines = () => [...body.querySelectorAll(".row")].filter((r) => stops(r).length > 0);
  // A row's main control, where the arrows land: the track, the chosen option, else its first control that can take focus.
  const main = (r: Element) =>
    r.querySelector<HTMLElement>("input[type=range]") ??
    r.querySelector<HTMLElement>(".seg button.on") ??
    r.querySelector<HTMLElement>('.seg button[tabindex="0"]') ??
    stops(r)[0];
  const enter = (r: Element | undefined) => {
    const e = r && main(r);
    e?.focus();
    e?.scrollIntoView({ block: "nearest" });
  };
  // A control hidden or taken away while it has the focus (a reset at the default) hands it to its row's main control.
  let lastRow: Element | null = null;
  body.addEventListener("focusin", (e) => {
    lastRow = (e.target as Element).closest(".row");
  });
  function keepFocus() {
    if (page !== "settings" || committing) return;
    const a = document.activeElement instanceof HTMLElement ? document.activeElement : null,
      inRows = !!a && body.contains(a);
    if (inRows ? seen(a!) : a && a !== document.body) return;
    const r = inRows ? a!.closest(".row") : lastRow;
    if (r && body.contains(r)) main(r)?.focus();
  }
  addEventListener("keydown", (e) => {
    if (page === "pause" && credits && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const list = el.querySelector(".credits"),
        by = { ArrowUp: -48, ArrowDown: 48, PageUp: -0.9, PageDown: 0.9 }[e.key];
      if (list && by !== undefined) {
        e.preventDefault();
        list.scrollBy({ top: Math.abs(by) < 1 ? by * list.clientHeight : by });
        return;
      }
      if (list && (e.key === "Home" || e.key === "End")) {
        e.preventDefault();
        list.scrollTo({ top: e.key === "Home" ? 0 : list.scrollHeight });
        return;
      }
    }
    const step = ARROWS[e.key];
    if (!page || capturing || !step || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = document.activeElement instanceof HTMLElement ? document.activeElement : null,
      [across, down] = step;
    if (!t || !el.contains(t)) {
      e.preventDefault();
      (page === "pause" ? stops(el)[0] : tabButtons[tab])?.focus();
      return;
    }
    if (page === "pause") {
      const bs = stops(el);
      if (down) {
        e.preventDefault();
        bs[(bs.indexOf(t) + down + bs.length) % bs.length]?.focus();
      }
      return;
    }
    if (nav.contains(t)) {
      e.preventDefault();
      if (across) {
        tab = (tab + across + TABS.length) % TABS.length;
        capturing = null;
        draw();
        tabButtons[tab].focus();
      } else if (down > 0) enter(lines()[0]);
      return;
    }
    const seg = t.closest(".seg");
    if (across) {
      const strip = seg ?? (foot.contains(t) ? foot : null);
      if (!strip || !(t instanceof HTMLButtonElement)) return;
      e.preventDefault();
      const bs = stops(strip),
        next = bs[bs.indexOf(t) + across];
      if (next) {
        if (seg) next.click();
        next.focus();
      }
      return;
    }
    e.preventDefault();
    // From the row of whatever has the focus, a read-only box a click focused too; rows with no control are passed over.
    const all = [...body.querySelectorAll(".row")];
    let to = (foot.contains(t) ? all.length : all.indexOf(t.closest(".row")!)) + down;
    while (to >= 0 && to < all.length && stops(all[to]).length === 0) to += down;
    if (to < 0) tabButtons[tab].focus();
    else if (to >= all.length) stops(foot)[0]?.focus();
    else enter(all[to]);
  });
  settings.subscribe(() => {
    if (page === "settings") syncAll();
  });
  return {
    el,
    /** Draws the game's crosshair as `look` has it, or the player's own again for null. */
    crossFrom(look: SightLook | null) {
      if (look !== watchedCross) {
        watchedCross = look;
        paintCross(settings.value);
      }
    },
    get open() {
      return page !== null;
    },
    get page() {
      return page;
    },
    /** The action waiting for a key, if any. */
    get waiting() {
      return capturing;
    },
    /** Whether full screen holds the browser's keys from the game now (keyboardLock.ts). */
    get keysHeld() {
      return fullKeys.held();
    },
    /** In a click or key press that enters play: full screen, with its key lock, while "Play in full screen" is on and
     *  null when not asked. */
    pushFull,
    show,
    /** Opens the menu at its Credits panel. */
    credits() {
      show("pause");
      openCredits();
    },
    /** Says that the player is on the way out, until the page goes, and what for: a hit, or an answer. */
    leaving(isHit: boolean) {
      const why = isHit ? "hit" : "silent";
      // Whoever was hit waits for that, also while an answer is late.
      if (gone === "hit" || gone === why) return;
      gone = why;
      show("pause");
    },
    /** Escape, or the mouse let go by the browser: opens the menu; on the settings page goes back; on the menu, resumes. */
    escape(fromKey: boolean) {
      if (gone) return;
      // The browser can let go of the mouse on the same Escape press its key arrives with: one press, one step.
      if (fromKey && performance.now() - unlockedAt < 300) return;
      if (!fromKey && !page) unlockedAt = performance.now();
      if (!page) show("pause");
      else if (fromKey && credits) closeCredits();
      else if (fromKey && moving) closeRegions();
      else if (fromKey && leaving) {
        leaving = false;
        draw();
        stops(el)[2]?.focus();
      } else if (fromKey) show(page === "settings" && o.canvas ? "pause" : null);
    },
  };
}
