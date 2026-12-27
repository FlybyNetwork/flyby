// The game's front door, its main menu: Play on a dark screen, then Settings. It is drawn before the game's code arrives;
// the game loads behind it, Play greyed under the loading bar until it is ready.
import { standIns } from "virtual:packs";
import photo from "../../../src/dock.webp";
import { ARENAS, choose, keep, titleOf, willed } from "../../../src/arenas.ts";
import type { SettingsStore } from "../core/settings.ts";
import { inviteButton, regionList, type RegionList } from "./regionList.ts";

const CSS = `
.hf-door{position:fixed;inset:0;z-index:50;display:flex;flex-direction:column;align-items:center;overflow:auto;padding:24px;background:linear-gradient(90deg,rgba(8,10,12,.94),rgba(8,10,12,.8) 38%,rgba(8,10,12,.12) 72%),#0b0d0f url(${photo}) center/cover;color-scheme:dark;font:600 13px/1 system-ui,-apple-system,'Segoe UI',sans-serif;color:#eef1f4}
.hf-door .hf-cols{box-sizing:border-box;padding:0 6vw;display:flex;flex-direction:column-reverse;align-items:flex-start;flex:none;gap:28px;width:100%;margin:auto}
.hf-door form{display:flex;flex-direction:column;flex:none;width:min(clamp(340px,26vw,480px),100%)}
.hf-door small{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#aab3bd}
.hf-door .hf-lead{margin:0 0 26px;font-size:15px;color:#d4dae0}
.hf-door h1{margin:10px 0 18px;font:800 clamp(40px,3.4vw,60px)/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:.16em;text-transform:uppercase}
.hf-door button{height:46px;margin-top:14px;background:#f4c95d;border:0;border-radius:3px;font:700 13px/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#14171b;cursor:pointer}
.hf-door button:hover{background:#f7d57e}
.hf-door button:focus-visible{outline:2px solid #eef1f4;outline-offset:2px}
.hf-door button:disabled{background:#3a3f45;color:#8a939d;cursor:default}
.hf-door button span{display:block;margin-top:5px;font:500 12px/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:0;text-transform:none;color:#d4dae0}
.hf-door button span:empty{display:none}
.hf-door .hf-where{display:flex;align-items:baseline;justify-content:space-between}
.hf-door .hf-where button{height:auto;margin:-8px;padding:8px;background:none;font:500 12px/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:0;text-transform:none;color:#d4dae0;text-decoration:underline;text-underline-offset:3px}
.hf-door .hf-where button:hover{background:none;color:#fff}
.hf-door .hf-load{margin-top:22px}
.hf-door .hf-load:empty{display:none}
.hf-door .hf-load .hf-bar{display:flex;flex-direction:column;gap:8px}
.hf-door .hf-load .hf-track{height:4px;background:#23282e;overflow:hidden}
.hf-door .hf-load .hf-fill{height:100%;background:#f4c95d;transform:scaleX(0);transform-origin:left;transition:transform .25s linear}
.hf-door .hf-load .hf-line,.hf-door .hf-load .hf-parts{font:500 12px/1.5 ui-monospace,Menlo,monospace;color:#aab3bd}
.hf-door .hf-load .hf-parts{color:#8a939d}
.hf-door .hf-load p{margin:0}
.hf-door .hf-load [role=alert]{color:#ff8a7a}
.hf-door .hf-failed{display:flex;flex-direction:column}
.hf-door p{margin:14px 0 0;font-weight:500;line-height:1.5;color:#aab3bd}
.hf-door .hf-voice{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.hf-door nav{display:flex;flex:none;gap:28px;margin-top:24px}
.hf-door nav a,.hf-door nav button{height:auto;margin:-14px -10px;padding:14px 10px;background:none;font:600 12px/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#8a939d;text-decoration:none}
.hf-door nav a:hover,.hf-door nav button:hover{background:none;color:#eef1f4}
.hf-door~.hf-set{z-index:60}
.hf-door .hf-warn{box-sizing:border-box;width:min(clamp(340px,26vw,480px),100%);padding:16px 18px 18px;background:rgba(244,201,93,.07);border:1px solid rgba(244,201,93,.35);border-left:3px solid #f4c95d;border-radius:3px}
.hf-door .hf-warn small{display:block;color:#f4c95d}
.hf-door .hf-warn b{display:block;margin-top:12px;font:700 14px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;color:#eef1f4}
.hf-door .hf-warn p{margin:4px 0 0;font-size:13px}
.hf-door .hf-warn button{height:34px;margin-top:16px;padding:0 16px;background:none;border:1px solid rgba(238,241,244,.3);font-size:12px;color:#eef1f4}
.hf-door .hf-warn button:hover{background:rgba(255,255,255,.08)}
.hf-door .hf-warn[hidden]{display:none}
/* the setup's warnings beside the matches, or under them in a narrow window */
@media (min-width:760px){.hf-door .hf-cols{flex-direction:row-reverse;justify-content:flex-end}.hf-door nav{align-self:flex-start;padding-left:6vw}}
@media (max-height:700px){.hf-door h1{margin:6px 0 20px}.hf-door form button{height:40px;margin-top:10px}.hf-door nav{margin-top:16px}}
`;

/** How long after an answer, and after none, the session is asked again. */
export const ASK_UP_MS = 15_000,
  ASK_DOWN_MS = 5000;
/** What the button says under its name while the session does not answer, and until the first answer; and what a screen reader is told once it answers again. */
export const NO_ANSWER = "The session isn't answering. Still checking.",
  ASKING = "Looking for the session…",
  ANSWERS = "The session is answering.";
/** The same of a region, where there are others. */
export const noAnswerFrom = (title: string) => `${title} isn't answering. Pick another region.`;

/** On a page built without the bought files. */
const STAND_INS =
  "The soldiers, their gun and how they move are bought files that this copy was built without. Plain shapes stand in for them.";

/** Whether a session answered: its status, not a static host's page or error for an unknown path. */
export async function offered(url: string, net = fetch): Promise<boolean> {
  const r = await net(url, { signal: AbortSignal.timeout(5000) });
  const body: unknown = r.ok ? await r.json() : null;
  return typeof body === "object" && body !== null && "closing" in body;
}
/** Whether the one session this page can play in says how it is doing. */
const answers = (net: typeof fetch) =>
  offered(`${import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787"}/status`, net).catch(() => false);

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...kids: (Node | string)[]
) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};

/** Whether there is nothing here to aim with: the door says so, and has no Play. */
export const isHandheld = () => !matchMedia("(any-pointer: fine)").matches;

/** Whether an address opens the front door: ?door anywhere, and any address but play's. */
export function doorAsked(search: string): boolean {
  const query = new URLSearchParams(search);
  return query.has("door") || !query.has("play");
}

const part = (k: string, v: string) =>
  v ? `${encodeURIComponent(k)}=${encodeURIComponent(v)}` : encodeURIComponent(k);
/** The address's parts to carry on: not a page, the server, or a name an old link may hold. */
const rest = (search: string) =>
  [...new URLSearchParams(search)]
    .filter(([k]) => !["play", "door", "online", "name", "credits", "idle"].includes(k))
    .map(([k, v]) => part(k, v));

/** Where Play goes: the server the door was opened with, with the rest of the address. */
export function playSearch(search: string): string {
  return `?${["play", part("online", new URLSearchParams(search).get("online") || "flyby"), ...rest(search)].join("&")}`;
}

/** What the door and the game say when the server freed the seat for no input from the player (CLOSE.IDLE). */
export const IDLE_REMOVED = "You were removed from the match for being idle";

/** Where leaving a match goes: the front door, with the rest of the address the game was opened at and a named server, so
 *  Play goes back to it; `why`: the door says the seat was freed for being idle. */
export function doorSearch(search: string, why?: "idle"): string {
  const server = new URLSearchParams(search).get("online");
  return `?${["door", ...(why === "idle" ? [why] : []), ...(server ? [part("online", server)] : []), ...rest(search)].join("&")}`;
}

/** Where the lobby's play is going: the door's address as the play page's (so play loads behind it), with `door` kept so a
 *  reload comes back to the door. */
export function lobbySearch(search: string): string {
  return `?${["door", "play", part("online", new URLSearchParams(search).get("online") || "flyby"), ...rest(search)].join("&")}`;
}

/** The door as drawn. While play loads behind it, `hold` greys the buttons, under the loading bar once given; `ready`
 *  lets them be pressed; a press then adds the match's address to the history, without a reload (Back reloads the door),
 *  and resolves `entered`; `fail` shows why loading stopped. `close` takes the door and its menu away. */
export interface Door {
  hold(bar?: HTMLElement): void;
  ready(): void;
  fail(why: string | HTMLElement): void;
  /** What is wrong with the player's setup, beside the matches or under them in a narrow window, until `dismissed` by its button. */
  warn(found: readonly { title: string; step: string }[], dismissed: () => void): void;
  close(): void;
  entered: Promise<string>;
}
/** The menu over the door (its settings page, or Credits), made on its first opening, on the page's one settings store. */
let doorSettings: {
  el: HTMLElement;
  show(to: "settings" | null): void;
  credits(): void;
  escape(fromKey: boolean): void;
  open: boolean;
} | null = null;
async function doorMenu(back: HTMLElement, store: Promise<SettingsStore>): Promise<NonNullable<typeof doorSettings>> {
  if (!doorSettings) {
    const [{ settingsMenu }, settings] = await Promise.all([import("./settingsMenu.ts"), store]);
    const menu = (doorSettings = settingsMenu(settings, { onClose: () => back.focus() }));
    document.body.append(menu.el);
    addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.repeat && menu.open) menu.escape(true);
    });
  }
  return doorSettings;
}

/** Draws the front door; `go` opens the game at a query string, `settings` the settings page, `credits` the Credits
 *  panel, opened at once for ?credits, the address older pages' Credits button opens. Both open on `kept`, the page's
 *  settings, which play uses too. */
export function frontDoor(
  kept: Promise<SettingsStore>,
  go: (search: string) => void = (search) => {
    location.search = search;
  },
  settings: (back: HTMLElement) => void = (back) => void doorMenu(back, kept).then((m) => m.show("settings")),
  credits: (back: HTMLElement) => void = (back) => void doorMenu(back, kept).then((m) => m.credits()),
  arenas = ARENAS,
): Door {
  document.head.append(el("style", {}, CSS));
  const query = new URLSearchParams(location.search);
  let held = false,
    left = false,
    enter = go,
    entered: (search: string) => void = () => {};
  // The browser's own fetch, taken before the game's, which asks again by itself for seconds after an error (core/download.ts).
  const net = fetch;
  const voice = el("p", { class: "hf-voice", role: "status" });
  const note = el("span"),
    play = el("button", { type: "submit" }, "Play", note);
  let up: boolean | null = null,
    told = true,
    asking = false,
    next: ReturnType<typeof setTimeout> | undefined;
  let regions: RegionList | undefined;
  const draw = () => {
    play.disabled = held || !up;
    const region = regions?.region(),
      none = region ? noAnswerFrom(titleOf(region)) : NO_ANSWER;
    note.replaceChildren(held || up ? "" : up === null ? ASKING : none);
    if (held || up === null || up === told) return;
    told = up;
    voice.replaceChildren(`Play: ${up ? ANSWERS : none}`);
  };
  const ask = async () => {
    clearTimeout(next);
    next = undefined;
    if (regions || asking || left || held || document.hidden) return;
    asking = true;
    up = await answers(net);
    asking = false;
    if (left) return;
    draw();
    next = setTimeout(ask, up ? ASK_UP_MS : ASK_DOWN_MS);
  };
  const handheld = isHandheld();
  // With one region there is nothing to choose.
  regions =
    arenas.length > 1 && !handheld
      ? regionList(arenas, {
          picked: choose,
          join: () => {
            if (!play.disabled) form.requestSubmit();
          },
          changed: () => {
            up = regions?.answers() ?? null;
            draw();
          },
        })
      : undefined;
  draw();
  void ask();
  // A hidden page, or one loading play, asks no more; shown again, or ready, it asks at once.
  document.addEventListener("visibilitychange", ask);
  const leave = () => {
    left = true;
    regions?.stop();
    document.removeEventListener("visibilitychange", ask);
  };
  const about = el("a", { href: "/about/" }, "How it works");
  const load = el("div", { class: "hf-load", "aria-live": "polite" });
  const warning = el("div", { class: "hf-warn", role: "status", hidden: "" });
  // The player's own keys, once their settings are read.
  const keysLine = el("p", {});
  void Promise.all([kept, import("./settingsMenu.ts")]).then(
    ([store, { actionKey }]) => {
      const k = (a: string) => actionKey(store.value.controls.binds, a),
        say = () => {
          keysLine.textContent = `${k("forward")} ${k("left")} ${k("back")} ${k("right")} to move, ${k("sprint")} to run, ${k("jump")} to jump, ${k("fire")} to fire, ${k("ads")} to aim, ${k("reload")} to reload, ${k("scoreboard")} for the scores.`;
        };
      say();
      store.subscribe(say);
    },
    () => keysLine.remove(),
  );
  const send = el("button", { type: "button" }, "Send the link to my computer");
  send.style.marginBottom = "26px";
  // Turned away, it does nothing.
  send.addEventListener("click", () => {
    navigator.share({ title: "Holdfast", url: location.origin }).catch(() => {});
  });
  const form = el(
    "form",
    {},
    el("small", {}, "Deathmatch at the docks"),
    el("h1", {}, "Holdfast"),
    ...(handheld
      ? [
          el(
            "p",
            { class: "hf-lead" },
            "This game needs a computer: you steer it with a mouse and a keyboard. Open it there, and play against seven others, people or computers.",
          ),
          ...("share" in navigator ? [send] : []),
        ]
      : []),
    el(
      "p",
      { class: "hf-lead" },
      "Every step and every shot is a call to a contract, in a session that settles on Stellar. First to 20 kills.",
    ),
    ...(query.has("idle") ? [el("p", { role: "status" }, `${IDLE_REMOVED}.`)] : []),
    ...(handheld
      ? []
      : [
          el(
            "div",
            { class: "hf-where" },
            el("small", {}, regions ? "Region" : ""),
            inviteButton(() => regions?.region()?.name ?? arenas[0]?.name),
          ),
          ...(regions ? [regions.el] : []),
          load,
          play,
        ]),
    ...(handheld
      ? []
      : [
          keysLine,
          el(
            "p",
            {},
            "Needs a mouse, a keyboard and a browser with WebGPU. No wallet: your browser makes a key of its own, which can only play.",
          ),
          ...(standIns ? [el("p", {}, STAND_INS)] : []),
        ]),
    voice,
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (held || handheld) return;
    leave();
    const region = regions?.region();
    if (region) keep(region.name, !willed(arenas));
    enter(playSearch(location.search));
  });
  const grey = (on: boolean) => {
    held = on;
    if (on) voice.replaceChildren();
    draw();
  };
  const open = el("button", { type: "button" }, "Settings");
  open.addEventListener("click", () => settings(open));
  const root = el(
    "div",
    { class: "hf-door" },
    el("div", { class: "hf-cols" }, warning, form),
    el("nav", {}, ...(handheld ? [] : [open]), about),
  );
  // The words lie over the bright sky on a narrow screen.
  if (handheld) root.style.boxShadow = "inset 0 0 0 100vmax rgb(8 10 12 / .5)";
  document.body.append(root);
  // The menu loop from the first gesture (no page may start sound before one), on the page's settings as they change.
  // A touch's press or Escape does not let sound start, so each later gesture resumes it.
  let sound: AudioContext | null = null,
    unmix: (() => void) | null = null;
  const music = () => {
    if (sound) {
      if (sound.state === "suspended") void sound.resume();
      return;
    }
    let c: AudioContext;
    // No audio on this machine: the door stays silent, and no later gesture asks again.
    try {
      c = sound = new AudioContext();
    } catch {
      deaf();
      return;
    }
    void Promise.all([import("../audio/music.ts"), kept]).then(([{ menuLoop }, saved]) => {
      if (sound === c) unmix = menuLoop(c, saved, document);
    });
  };
  const gestures = ["pointerdown", "pointerup", "keydown"];
  const deaf = () => {
    for (const t of gestures) document.body.removeEventListener(t, music);
  };
  for (const t of gestures) document.body.addEventListener(t, music);
  play.focus();
  if (query.has("credits")) credits(open);
  return {
    hold: (bar) => {
      load.replaceChildren(bar ?? el("p", {}, "Loading the game…"));
      grey(true);
      // A history entry of its own: Back from the match loads the door again.
      enter = (search) => {
        grey(true);
        history.pushState(history.state, "", search);
        addEventListener("popstate", () => location.reload(), { once: true });
        entered(search);
      };
    },
    ready: () => {
      grey(false);
      void ask();
    },
    fail: (why) => {
      grey(true);
      load.replaceChildren(typeof why === "string" ? el("p", { role: "alert" }, why) : why);
    },
    warn: (found, dismissed) => {
      const ok = el("button", { type: "button" }, "Got it");
      ok.addEventListener("click", () => {
        warning.hidden = true;
        warning.replaceChildren();
        dismissed();
        play.focus();
      });
      warning.replaceChildren(
        el("small", {}, "Your setup"),
        ...found.flatMap((w) => [el("b", {}, w.title), el("p", {}, w.step)]),
        ok,
      );
      warning.hidden = false;
    },
    close: () => {
      leave();
      root.remove();
      doorSettings?.el.remove();
      deaf();
      unmix?.();
      void sound?.close();
      sound = unmix = null;
    },
    entered: new Promise((done) => {
      entered = done;
    }),
  };
}
