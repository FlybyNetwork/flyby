// The game's front door, its main menu: Play on a dark screen, then Settings. It is drawn before the game's code arrives;
// the game loads behind it, Play greyed under the loading bar until it is ready.
import { standIns } from "virtual:packs";
import { type Arena, ARENAS, choose, keep, titleOf, willed } from "../../../src/arenas.ts";
import type { SignIn } from "../../../../signin.ts";
import type { SettingsStore } from "../core/settings.ts";
import type { ArenaView } from "./arenaView.ts";
import { inviteButton, regionList, type RegionList } from "./regionList.ts";
import type { Winners } from "./winners.ts";

const CSS = `
.hf-door{position:fixed;inset:0;z-index:50;display:grid;grid-template:56px 1fr auto / minmax(0,1fr);overflow:auto;background:var(--ground);color:var(--ink);font:400 14px/1.45 var(--sans)}
.hf-door *{box-sizing:border-box}
.hf-door header,.hf-door footer{position:relative;z-index:2;display:flex;align-items:center;gap:4px 8px;padding:0 24px}
.hf-door header{border-bottom:1px solid var(--line)}
.hf-door footer{flex-wrap:wrap;gap:4px 20px;padding-block:8px;border-top:1px solid var(--line);background:var(--ground);color:var(--soft);font-size:13px}
.hf-door header>b{margin-right:auto;font-size:15px;font-weight:600;letter-spacing:-.01em}
.hf-door :is(nav,footer) :is(a,button),.hf-door .hf-where button{display:inline-flex;align-items:center;min-height:36px;margin:0;padding:0 10px;border:0;border-radius:3px;background:none;color:var(--soft);font:400 14px/1 var(--sans);text-decoration:none;cursor:pointer}
.hf-door :is(nav,footer) :is(a,button):hover,.hf-door .hf-where button:hover{color:var(--ink)}
.hf-door footer a{margin-left:-10px;font-size:13px;line-height:inherit}
.hf-door :is(a,button):focus-visible{outline:2px solid var(--live);outline-offset:2px}
.hf-door nav{display:flex}
.hf-door [data-sign]{margin-left:8px}
.hf-door .hf-sign:not([data-sign]){visibility:hidden;width:132px;height:36px}
.hf-door .hf-cols{position:relative;display:flex;align-items:center;padding:20px 24px 20px clamp(24px,4.4vw,96px)}
.hf-door form{position:relative;z-index:1;display:flex;flex-direction:column;flex:none;width:372px;max-width:100%}
.hf-door h1{margin:0;font:500 44px/1.05 var(--sans);letter-spacing:-.04em;text-wrap:balance}
.hf-door .hf-lead{margin:12px 0 0;font-size:16px;color:var(--text)}
.hf-door p{margin:12px 0 0;color:var(--soft)}
.hf-door .hf-why{color:var(--live)}
.hf-door .hf-where{display:flex;align-items:center;justify-content:space-between;min-height:36px;margin-top:24px;color:var(--soft)}
.hf-door .hf-where button{margin-right:-10px}
.hf-door .hf-big{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;width:100%;min-height:56px;margin-top:20px;padding:0 16px;border:1px solid var(--ink);border-radius:3px;background:var(--ink);color:var(--ground);font:600 17px/1.2 var(--sans);cursor:pointer}
.hf-door .hf-big:hover{background:#dfe1e4;border-color:#dfe1e4}
.hf-door .hf-big:disabled{background:var(--panel);border-color:var(--edge);color:var(--text);cursor:default}
.hf-door .hf-big span{margin-top:3px;font:400 13px/1.3 var(--sans);color:var(--soft)}
.hf-door .hf-big span:empty{display:none}
.hf-door .hf-load{min-height:40px;margin-top:12px}
.hf-door .hf-load .hf-track{height:2px;background:var(--line);overflow:hidden}
.hf-door .hf-load .hf-fill{height:100%;background:var(--ink);transform:scaleX(0);transform-origin:left;transition:transform .25s linear}
.hf-door .hf-load .hf-line{margin-top:8px;font:400 13px/1.45 var(--mono);color:var(--soft)}
.hf-door .hf-load .hf-parts{display:none}
.hf-door .hf-load p{margin:0}
.hf-door .hf-load [role=alert]{color:var(--loss)}
.hf-door .hf-failed{display:flex;flex-direction:column;align-items:flex-start;gap:12px}
.hf-door .hf-voice{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.hf-door .hf-stage{position:absolute;inset:28px 0 0 calc(clamp(24px,4.4vw,96px) + 372px);opacity:0;transition:opacity .5s}
.hf-door .hf-stage.on{opacity:1}
.hf-door .hf-stage canvas{position:absolute;inset:0;width:100%;height:100%}
.hf-door .hf-side{position:absolute;top:20px;right:24px;width:248px}
.hf-door .hf-winners:not(:empty){margin:12px -8px 0;padding:8px;background:rgb(8 9 10/.84)}
.hf-door .hf-side p{display:flex;justify-content:space-between;margin:0 0 8px;font-size:13px;color:var(--soft)}
.hf-door .hf-list.on p span::before{content:"";display:inline-block;width:7px;height:7px;margin-right:8px;background:var(--live)}
.hf-door .hf-side b{font:400 13px/1.45 var(--mono);color:var(--text)}
.hf-door .hf-side ol{margin:0;padding:0;list-style:none}
.hf-door .hf-side li{display:flex;align-items:center;gap:10px;height:25px;border-top:1px solid var(--line);font-size:13px;color:var(--text)}
.hf-door .hf-side li span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hf-door .hf-side li i{width:9px;font:400 12px/1 var(--mono);color:var(--soft)}
.hf-door .hf-winners small{display:block;margin-top:8px;font-size:12px;line-height:1.4;color:var(--soft)}
.hf-door :is(.hf-winners a,.hf-keep button){min-height:24px;padding:0;border:0;background:none;color:var(--ink);font:inherit;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.hf-door .hf-list li.best :is(span,b){color:var(--live)}
.hf-door .hf-keys{display:flex;flex-wrap:wrap;gap:6px 18px;margin:0 0 0 auto;padding:0;list-style:none}
.hf-door .hf-keys li{display:flex;align-items:center;gap:7px}
.hf-door kbd{display:inline-grid;place-items:center;min-width:22px;height:22px;padding:0 6px;border:1px solid var(--edge);border-radius:3px;color:var(--text);font:400 12px/1 var(--mono)}
.hf-door kbd+kbd{margin-left:-4px}
.hf-door~.hf-set{z-index:60}
.hf-door .hf-warn{position:absolute;z-index:3;right:24px;bottom:20px;width:min(380px,calc(100% - 48px));padding:16px 18px;background:var(--panel);border:1px solid var(--edge);border-left:2px solid var(--live);border-radius:3px}
.hf-door .hf-warn small{font-size:13px;color:var(--live)}
.hf-door .hf-warn b{display:block;margin-top:8px;font-weight:500}
.hf-door .hf-warn p{margin:4px 0 0;color:var(--text)}
.hf-door .hf-warn button{min-height:36px;margin-top:14px;padding:0 14px;border:1px solid var(--edge);border-radius:3px;background:none;color:var(--ink);font:500 14px/1 var(--sans);cursor:pointer}
.hf-door .hf-warn button:hover{border-color:var(--soft)}
.hf-door .hf-warn[hidden]{display:none}
@media (max-height:760px){.hf-door h1{font-size:36px}.hf-door .hf-lead{margin-top:8px}.hf-door .hf-where{margin-top:14px}}
@media (max-height:800px){.hf-door .hf-list li:nth-child(n+5){display:none}}
@media (min-width:1101px){.hf-door .hf-stage{right:200px}}
@media (max-width:1100px){.hf-door .hf-list{display:none}}
/* what a phone gets, and a small window */
@media (max-width:760px),(pointer:coarse),(orientation:landscape) and (max-height:560px){
.hf-door{grid-template-rows:56px auto auto}
.hf-door header,.hf-door footer{padding-inline:16px}
.hf-door .hf-cols{display:grid;grid-template-columns:minmax(0,1fr);gap:24px;min-height:auto;padding:0 16px 24px}
.hf-door .hf-stage{position:relative;inset:auto;height:min(62vw,46vh);margin-inline:-8px}
.hf-door .hf-list li:nth-child(n){display:flex}
.hf-door .hf-side li{height:32px}
.hf-door .hf-list{display:block}
.hf-door .hf-side{position:static;order:2;width:auto}
.hf-door form{order:1;width:auto}
.hf-door h1{font-size:30px}
.hf-door .hf-warn{position:static;width:auto}
.hf-door :is(nav,footer) :is(a,button),.hf-door .hf-where button,.hf-door [data-sign][data-sign][data-sign][data-sign]{min-height:44px}
.hf-door nav button{padding:0 7px;white-space:nowrap}
}
@media (max-width:384px){.hf-door header{column-gap:4px}.hf-door nav button{padding:0 4px}.hf-door [data-sign]{margin-left:0}}
@media (orientation:landscape) and (max-height:560px){
.hf-door .hf-cols{grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);grid-template-rows:auto 1fr;align-items:start;gap:0 24px;padding-top:12px}
.hf-door .hf-stage{height:calc(100dvh - 80px);grid-row:1/3}
.hf-door .hf-side{margin-top:20px}
.hf-door h1{font-size:clamp(24px,3.6vw,30px)}
.hf-door .hf-where{margin-top:4px}
.hf-door .hf-big{min-height:48px;margin-top:12px}
}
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
  "This copy was built without the soldiers, their gun and their moves, as those are bought files. You see plain shapes in their place.";

/** Whether a session answered: its status, not a static host's page or error for an unknown path. */
export async function offered(url: string, net = fetch): Promise<boolean> {
  const r = await net(url, { signal: AbortSignal.timeout(5000) });
  const body: unknown = r.ok ? await r.json() : null;
  return typeof body === "object" && body !== null && "closing" in body;
}
/** Whether the one session this page can play in says how it is doing. */
const answers = (net: typeof fetch) =>
  offered(`${import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787"}/status`, net).catch(() => false);

const FIRST_VOLUME = 0.8;
/** The keys worth knowing before the first match, by their actions. */
const KEYS: [string[], string][] = [
  [["forward", "left", "back", "right"], "Move"],
  [["sprint"], "Run"],
  [["jump"], "Jump"],
  [["fire"], "Fire"],
  [["ads"], "Aim"],
  [["reload"], "Reload"],
  [["scoreboard"], "Scores"],
];

/** So that they fit in a line. */
const SHORT: Record<string, string> = { "Left Shift": "Shift", "Left mouse": "Click", "Right mouse": "Right click" };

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

/** Whether there is nothing here to play with: the door says so, and has no Play. A phone with a pen calls that a fine pointer. */
export const isHandheld = () =>
  !matchMedia("(any-pointer: fine)").matches || /iPhone|Android.+Mobile/.test(navigator.userAgent);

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
  /** Where the sign-in stands. */
  account: HTMLElement;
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

/** The game's name, which the build makes a button for the list of all apps. */
export const gameName = () => (document.getElementById("name") as HTMLTemplateElement | null)?.content.cloneNode(true) ?? "Holdfast";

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
  signing?: (button: HTMLElement) => Promise<SignIn>,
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
    play = el("button", { type: "submit", class: "hf-big" }, "Play", note);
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
    show();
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
  const stage = el("div", { class: "hf-stage" }),
    list = el("div", { class: "hf-list" }),
    best = el("div", { class: "hf-winners" });
  let view: ArenaView | undefined,
    winners: Winners | undefined;
  // One region is watched by nobody else.
  const one: Arena | undefined =
    arenas.length > 1 ? undefined : (arenas[0] ?? { name: "", site: "", gateway: import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787" });
  const show = () => {
    if (left) return;
    view?.watch(regions ? (regions.people() ? regions.region() : undefined) : one);
    winners?.watch(regions ? regions.region() : one);
  };
  let isTold = false;
  /** Not before the game has loaded, whose download it would slow down. */
  const tellWinners = () => {
    if (isTold) return;
    isTold = true;
    void import("./winners.ts").then(
      ({ winnersOf }) => {
        if (left) return;
        winners = winnersOf(best);
        show();
      },
      (e: unknown) => console.warn(e),
    );
  };
  void import("./arenaView.ts").then(
    ({ arenaView }) => {
      if (left) return;
      view = arenaView(stage, list);
      show();
    },
    (e: unknown) => console.warn(e),
  );
  // With one region there is nothing to choose.
  regions =
    arenas.length > 1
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
    view?.stop();
    winners?.stop();
    regions?.stop();
    document.removeEventListener("visibilitychange", ask);
  };
  const about = el("a", { href: "/about/" }, "How it works");
  const offer = el("p", { class: "hf-keep", hidden: "" });
  const load = el("div", { class: "hf-load", "aria-live": "polite" });
  const warning = el("div", { class: "hf-warn", role: "status", hidden: "" });
  // The player's own keys, once their settings are read.
  const keys = el("ul", { class: "hf-keys", "aria-label": "Keys" });
  const sound = el("button", { type: "button" });
  void Promise.all([kept, import("./settingsMenu.ts")]).then(
    ([store, { actionKey }]) => {
      const k = (a: string) => actionKey(store.value.controls.binds, a),
        say = () => {
          keys.replaceChildren(
            ...KEYS.map(([actions, does]) => el("li", {}, ...actions.map((a) => el("kbd", {}, SHORT[k(a)] ?? k(a))), does)),
          );
          sound.replaceChildren(store.value.audio.master ? "Sound on" : "Sound off");
        };
      let loud = store.value.audio.master || FIRST_VOLUME;
      sound.addEventListener("click", () => {
        const { master } = store.value.audio;
        if (master) loud = master;
        store.update({ audio: { master: master ? 0 : loud } });
      });
      say();
      store.subscribe(say);
    },
    () => keys.remove(),
  );
  const canShare = "share" in navigator;
  const send = el("button", { type: "button", class: "hf-big" }, canShare ? "Send the link to my computer" : "Copy the link for my computer");
  send.addEventListener("click", () => {
    const url = location.origin;
    // Turned away, it does nothing.
    if (canShare) return void navigator.share({ title: "Holdfast", url }).catch(() => {});
    navigator.clipboard?.writeText(url).then(
      () => send.replaceChildren("Link copied"),
      () => prompt("Copy this link:", url),
    );
  });
  const form = el(
    "form",
    {},
    el("h1", {}, "A shooter in your browser"),
    el("p", { class: "hf-lead" }, "Eight players, first to 20 kills. Every step and every shot is a call to a contract, and the winners are kept on Stellar."),
    offer,
    ...(query.has("idle") ? [el("p", { class: "hf-why", role: "status" }, `${IDLE_REMOVED}.`)] : []),
    ...(handheld ? [el("p", {}, "You need a mouse and a keyboard to play. Open it on a computer."), send] : []),
    ...(regions || !handheld
      ? [
          el(
            "div",
            { class: "hf-where" },
            el("span", {}, regions ? (handheld ? "Playing now" : "Region") : ""),
            ...(handheld ? [] : [inviteButton(() => regions?.region()?.name ?? arenas[0]?.name)]),
          ),
        ]
      : []),
    ...(regions ? [regions.el] : []),
    ...(handheld ? [] : [play, load, ...(standIns ? [el("p", {}, STAND_INS)] : [])]),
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
  const account = el("button", { type: "button", class: "hf-sign" });
  signing?.(account).then(
    async (signIn) => {
      const [{ player }, { offersToKeep }] = await Promise.all([import("../link/signIn.ts"), import("../link/firstWin.ts")]);
      if (signIn.who || !offersToKeep(player())) return;
      const sign = el("button", { type: "button" }, "Sign up");
      sign.addEventListener("click", () => {
        signIn.need().catch((e: unknown) => console.info(e));
      });
      signIn.onChange((who) => {
        if (who) offer.hidden = true;
      });
      offer.append("You won a round. ", sign, " to keep it. An account that has played here before keeps its own wins, and this one stays in this browser.");
      offer.hidden = false;
    },
    (e: unknown) => console.warn("Nobody can sign in:", e),
  );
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
    el("header", {}, el("b", {}, gameName()), el("nav", {}, ...(handheld ? [sound] : [open, sound])), account),
    el("main", { class: "hf-cols" }, stage, el("div", { class: "hf-side" }, list, best), form, warning),
    el(
      "footer",
      {},
      about,
      // The foot that every app shares, which the build puts into the page.
      (document.getElementById("foot") as HTMLTemplateElement | null)?.content.cloneNode(true) ?? "",
      ...(handheld ? [] : [el("span", {}, "Needs a browser with WebGPU"), keys]),
    ),
  );
  document.body.append(root);
  draw();
  // The menu loop from the first gesture (no page may start sound before one), on the page's settings as they change.
  // A touch's press or Escape does not let sound start, so each later gesture resumes it.
  let audio: AudioContext | null = null,
    unmix: (() => void) | null = null;
  const music = () => {
    if (audio) {
      if (audio.state === "suspended") void audio.resume();
      return;
    }
    let c: AudioContext;
    // No audio on this machine: the door stays silent, and no later gesture asks again.
    try {
      c = audio = new AudioContext();
    } catch {
      deaf();
      return;
    }
    void Promise.all([import("../audio/music.ts"), kept]).then(([{ menuLoop }, saved]) => {
      if (audio === c) unmix = menuLoop(c, saved, document);
    });
  };
  const gestures = ["pointerdown", "pointerup", "keydown"];
  const deaf = () => {
    for (const t of gestures) document.body.removeEventListener(t, music);
  };
  for (const t of gestures) document.body.addEventListener(t, music);
  play.focus();
  if (handheld) tellWinners();
  if (query.has("credits")) credits(open);
  return {
    account,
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
      load.replaceChildren();
      grey(false);
      void ask();
      tellWinners();
    },
    fail: (why) => {
      grey(true);
      tellWinners();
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
      document.getElementById("apps-list")?.hidePopover?.();
      root.remove();
      doorSettings?.el.remove();
      deaf();
      unmix?.();
      void audio?.close();
      audio = unmix = null;
    },
    entered: new Promise((done) => {
      entered = done;
    }),
  };
}
