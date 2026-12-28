import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANSWERS,
  ASK_DOWN_MS,
  ASK_UP_MS,
  ASKING,
  doorAsked,
  doorSearch,
  frontDoor,
  IDLE_REMOVED,
  isHandheld,
  lobbySearch,
  NO_ANSWER,
  noAnswerFrom,
  playSearch,
} from "./frontDoor.ts";
import type { Arena, Look } from "../../../src/arenas.ts";
import { DEFAULT_BINDS, SettingsStore } from "../core/settings.ts";
import { playsFor } from "../../../../who.ts";
import { wonRound } from "../link/firstWin.ts";

// The settings page itself needs a real page: here it only notes the store it was opened on.
const menuStores = vi.hoisted(() => [] as unknown[]);
vi.mock("./settingsMenu.ts", () => ({
  actionKey: (binds: Record<string, string>, action: string) => binds[action],
  settingsMenu: (store: unknown) => {
    menuStores.push(store);
    return { el: { remove() {} }, show() {}, credits() {}, escape() {}, open: false };
  },
}));
const regions = vi.hoisted(() => ({
  tell: undefined as ((looks: Map<string, unknown>) => void) | undefined,
  stopped: 0,
}));
vi.mock("../../../src/regions.ts", () => ({
  watch: (_: unknown, told: (looks: Map<string, unknown>) => void) => {
    regions.tell = told;
    return () => regions.stopped++;
  },
}));
const shown = vi.hoisted(() => ({ watched: [] as (string | undefined)[], stopped: 0 }));
vi.mock("./arenaView.ts", () => ({
  arenaView: () => ({
    watch: (arena?: { name: string }) => shown.watched.push(arena?.name),
    stop: () => shown.stopped++,
  }),
}));
const key = vi.hoisted(() => ({ player: "guest" }));
vi.mock("../link/signIn.ts", () => ({ player: () => key.player }));
const best = vi.hoisted(() => ({ watched: [] as (string | undefined)[], stopped: 0 }));
vi.mock("./winners.ts", () => ({
  winnersOf: () => ({ watch: (arena?: { name: string }) => best.watched.push(arena?.name), stop: () => best.stopped++ }),
}));
vi.mock("./film.ts", () => ({ gameFilm: () => document.createElement("video") }));
const looped = vi.hoisted(() => ({ started: 0, stopped: 0 }));
vi.mock("../audio/music.ts", () => ({
  menuLoop: () => {
    looped.started++;
    return () => {
      looped.stopped++;
    };
  },
}));

const pointer = { fine: true };
beforeEach(() => {
  pointer.fine = true;
  vi.stubGlobal("matchMedia", () => ({ matches: pointer.fine }));
});
const doors: { close(): void }[] = [];
afterEach(() => {
  for (const door of doors.splice(0)) door.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Just enough of a page for the door to draw itself on: each element keeps its attributes, children and listeners. */
class Node_ {
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  kids: (Node_ | string)[] = [];
  on: Record<string, (e: unknown) => void> = {};
  disabled = false;
  gone = false;
  hidden = false;
  textContent = "";
  constructor(readonly tag: string) {}
  classList = { add() {}, toggle() {} };
  setAttribute(k: string, v: string) {
    if (k === "hidden") this.hidden = true;
    this.attrs[k] = v;
  }
  append(...k: (Node_ | string)[]) {
    this.kids.push(...k);
  }
  replaceChildren(...k: (Node_ | string)[]) {
    this.kids = k;
  }
  remove() {
    this.gone = true;
  }
  addEventListener(type: string, f: (e: unknown) => void) {
    this.on[type] = f;
  }
  removeEventListener(type: string, f: (e: unknown) => void) {
    if (this.on[type] === f) delete this.on[type];
  }
  focus() {}
  requestSubmit() {
    this.on.submit({ preventDefault() {} });
  }
  all(tag: string): Node_[] {
    return this.kids.flatMap((k) => (typeof k === "string" ? [] : [...(k.tag === tag ? [k] : []), ...k.all(tag)]));
  }
}
const status = { ok: true, json: async () => ({ closing: false }) },
  up = async (): Promise<unknown> => status;
const down = (): Promise<unknown> => Promise.reject(new TypeError("Failed to fetch"));
const settle = () => new Promise((done) => setTimeout(done, 0));
const noStore = new Promise<SettingsStore>(() => {});

/** The door drawn at `search`, its session answering as `answer`, on `kept` settings. */
function drawn(
  search: string,
  answer: (url: string, init?: RequestInit) => Promise<unknown> = down,
  kept = noStore,
  arenas: Arena[] = [],
  signing?: (button: unknown) => Promise<unknown>,
) {
  const body = new Node_("body"),
    asked: string[] = [],
    went: string[] = [],
    moved: string[] = [],
    heard: [string, () => void][] = [],
    opened: Node_[] = [],
    credited: Node_[] = [];
  const page = Object.assign(new Node_("document"), {
    createElement: (t: string) => new Node_(t),
    head: new Node_("head"),
    body,
    getElementById: () => null,
  });
  const at = {
    hostname: "localhost",
    search,
    reloads: 0,
    reload() {
      this.reloads++;
    },
  };
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", at);
  vi.stubGlobal("history", {
    state: null,
    pushState: (_s: unknown, _t: string, url: string) => {
      moved.push(url);
    },
    replaceState: (_s: unknown, _t: string, url: string) => {
      at.search = url;
    },
  });
  vi.stubGlobal("addEventListener", (type: string, f: () => void) => {
    heard.push([type, f]);
  });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push(url);
    return answer(url, init);
  });
  const door = frontDoor(
    kept,
    (s) => went.push(s),
    (back) => opened.push(back as unknown as Node_),
    (back) => credited.push(back as unknown as Node_),
    arenas,
    signing as Parameters<typeof frontDoor>[5],
  );
  doors.push(door);
  const form = body.all("form")[0],
    play = form.all("button").find((b) => b.attrs.type === "submit")!;
  const byClass = (name: string) =>
    body
      .all("div")
      .concat(body.all("p"))
      .find((n) => n.attrs.class === name)!;
  return {
    door,
    body,
    page,
    at,
    form,
    play,
    asked,
    went,
    moved,
    heard,
    opened,
    credited,
    load: byClass("hf-load"),
    voice: byClass("hf-voice"),
    warning: byClass("hf-warn"),
    nav: body.all("nav")[0],
    press: () => {
      form.on.submit({ preventDefault() {} });
      return went.pop()!;
    },
    says: (text: string) => form.all("p").some((p) => p.kids.join("") === text),
    /** Whether Play is greyed, and what it says under its name. */
    state: () => [play.disabled, (play.kids[1] as Node_).kids.join("")],
  };
}

describe("the regions", () => {
  const ARENAS = [
    { name: "eu", title: "Europe", gateway: "http://eu.example", site: "" },
    { name: "us", title: "US West", gateway: "http://us.example", site: "" },
  ];
  const look = (ms: number, ...people: string[]): Look => ({ ms, people, bots: 6, isShut: false });
  const storage = (kept: Record<string, string> = {}) => ({
    kept,
    getItem: (k: string) => kept[k] ?? null,
    setItem: (k: string, v: string) => void (kept[k] = v),
  });
  /** The door with a list; `tell` is the news of the regions, and `rows` what the list shows. */
  const listed = async (search = "?door", kept: Record<string, string> = {}) => {
    const local = storage(kept);
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", storage());
    regions.tell = undefined;
    const d = drawn(search, down, noStore, ARENAS);
    Object.assign(d.at, { href: `https://holdfast.example/${search}` });
    vi.stubGlobal("history", {
      state: null,
      replaceState: (_s: unknown, _t: string, to: URL) => Object.assign(d.at, { href: to.href, search: to.search }),
    });
    const all = () => d.form.all("label").map((l) => l.kids as (Node_ & { checked?: boolean; onclick(): void })[]);
    const line = d.form.all("button").find((b) => (b as unknown as { className?: string }).className === "hf-offer")!;
    await vi.waitFor(() => expect(regions.tell).toBeDefined());
    return {
      ...d,
      local,
      line: line as Node_ & { onclick(): void },
      tell: (looks: Record<string, Look | null>) => regions.tell!(new Map(Object.entries(looks))),
      rows: () =>
        all().map(([radio, ...says]) => [radio.checked ? "*" : "", ...says.map((s) => s.textContent)].join(" ")),
      radio: (n: number) => all()[n][0],
    };
  };

  it("are no list where there is only one", () => {
    const d = drawn("?door", up, noStore, ARENAS.slice(0, 1));
    expect(d.form.all("label")).toEqual([]);
  });
  it("show who plays there and how far they are, the nearest chosen beforehand", async () => {
    const d = await listed();
    d.tell({ eu: look(150, "a", "b", "c") });
    expect([d.rows(), d.state()]).toEqual([
      [" Europe 3 playing 150 ms", " US West Looking…"],
      [true, ASKING],
    ]);
    d.tell({ eu: look(150, "a", "b", "c"), us: look(40, "d") });
    expect([d.rows(), d.state()]).toEqual([
      [" Europe 3 playing 150 ms", "* US West 1 playing 40 ms"],
      [false, ""],
    ]);
    expect(shown.watched.at(-1), "the match with people in it is the one on the screen").toBe("us");
    // The nearest stays chosen as the measures move about.
    d.tell({ eu: look(30, "a"), us: look(40, "d") });
    expect(d.rows()[1]).toBe("* US West 1 playing 40 ms");
  });
  it("play in the one that the player picks, on later visits too", async () => {
    const d = await listed();
    d.tell({ eu: look(20), us: look(150) });
    d.radio(1).onclick();
    expect([d.rows()[1], d.at.search, d.local.kept]).toEqual([
      "* US West 6 bots 150 ms",
      "?door=&region=us",
      { "holdfast-region": "us" },
    ]);
    expect(d.press()).toContain("region=us");
    const later = await listed("?door", d.local.kept);
    later.tell({ eu: look(20), us: look(150) });
    expect(later.rows()[1]).toMatch(/^\*/);
  });
  it("play in the one an invitation names, and keep the player's own", async () => {
    const d = await listed("?region=eu", { "holdfast-region": "us" });
    d.tell({ eu: look(150), us: look(20) });
    expect([d.rows()[0], d.press().includes("region=eu"), d.local.kept]).toEqual([
      "* Europe 6 bots 150 ms",
      true,
      { "holdfast-region": "us" },
    ]);
  });
  it("say which does not answer, which cannot be picked", async () => {
    const d = await listed();
    d.tell({ eu: null, us: look(150) });
    expect([d.rows(), d.radio(0).disabled, d.radio(1).disabled]).toEqual([
      [" Europe Not answering", "* US West 6 bots 150 ms"],
      true,
      false,
    ]);
    // Nobody is moved from the one they picked.
    d.radio(1).onclick();
    d.tell({ eu: look(20), us: null });
    expect([d.rows()[1], d.state()]).toEqual(["* US West Not answering", [true, noAnswerFrom("US West")]]);
    d.tell({ eu: null, us: null });
    expect((await listed()).state()).toEqual([true, ASKING]);
  });
  it("offer the one with people to who is alone, and go there only when that is pressed", async () => {
    const d = await listed();
    d.tell({ eu: look(150, "a", "b", "c"), us: look(40) });
    expect([d.rows()[1], d.line.hidden, d.line.all("span")[0].textContent]).toEqual([
      "* US West 6 bots 40 ms",
      false,
      "3 people are playing in Europe.",
    ]);
    d.line.onclick();
    expect([d.rows()[0], d.line.hidden, d.at.search]).toEqual(["* Europe 3 playing 150 ms", true, "?door=&region=eu"]);
  });
  it("are read no more once the player goes in", async () => {
    const d = await listed(),
      before = regions.stopped;
    d.tell({ eu: look(20), us: look(150) });
    d.press();
    expect(regions.stopped).toBe(before + 1);
  });
});

describe("Play and its session", () => {
  const GATEWAY = "http://gateway.example";
  beforeEach(() => {
    vi.stubEnv("VITE_HOLDFAST_REGIONS", "");
    vi.stubEnv("VITE_GATEWAY", GATEWAY);
  });
  /** The door with the clock held, and `go` to move it on; `on.up` is whether the session answers. */
  const timed = async () => {
    vi.useFakeTimers();
    const on = { up: true },
      d = drawn("?door", () => (on.up ? up() : down()));
    const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    await go(0);
    return { ...d, on, go };
  };
  it("waits for the session to answer, saying so", async () => {
    const d = drawn("?door", up);
    expect(d.state()).toEqual([true, ASKING]);
    await settle();
    expect([d.asked, d.state()]).toEqual([[`${GATEWAY}/status`], [false, ""]]);
  });
  it("takes no answer, an error and a page that is no status for a session that is down, play loaded or not", async () => {
    const said =
      (body: unknown, ok = true) =>
      async () => ({ ok, json: async () => body });
    for (const answer of [
      down,
      said({ closing: false }, false),
      said(null),
      said({}),
      async () => ({
        ok: true,
        json: async () => {
          throw new SyntaxError("Unexpected token <");
        },
      }),
    ]) {
      const d = drawn("?door", answer);
      await settle();
      expect(d.state()).toEqual([true, NO_ANSWER]);
      d.door.hold();
      d.door.ready();
      expect(d.state()).toEqual([true, NO_ANSWER]);
    }
  });
  it("is greyed when the session stops and offered when it is back, a screen reader told once of each", async () => {
    const d = await timed(),
      told: string[] = [],
      set = d.voice.replaceChildren.bind(d.voice);
    d.voice.replaceChildren = (...k) => {
      told.push(k.join(""));
      set(...k);
    };
    await d.go(ASK_UP_MS);
    expect([d.asked.length, d.state(), d.voice.attrs.role, told]).toEqual([2, [false, ""], "status", []]);
    d.on.up = false;
    await d.go(ASK_UP_MS);
    await d.go(ASK_DOWN_MS * 2);
    expect([d.asked.length, d.state(), told]).toEqual([5, [true, NO_ANSWER], [`Play: ${NO_ANSWER}`]]);
    d.on.up = true;
    await d.go(ASK_DOWN_MS + ASK_UP_MS);
    expect([d.asked.length, d.state(), told.slice(1)]).toEqual([7, [false, ""], [`Play: ${ANSWERS}`]]);
  });
  it("takes a session that never replies for one that is down after 5 s, and goes on asking", async () => {
    vi.useFakeTimers();
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), ms);
      return c.signal;
    });
    try {
      let on = false;
      const d = drawn("?door", (_, init) =>
        on
          ? up()
          : new Promise((_done, no) => {
              init!.signal!.addEventListener("abort", () => no(init!.signal!.reason));
            }),
      );
      await vi.advanceTimersByTimeAsync(4999);
      expect(d.state()).toEqual([true, ASKING]);
      await vi.advanceTimersByTimeAsync(1);
      expect(d.state()).toEqual([true, NO_ANSWER]);
      on = true;
      await vi.advanceTimersByTimeAsync(ASK_DOWN_MS);
      expect(d.state()).toEqual([false, ""]);
    } finally {
      limit.mockRestore();
    }
  });
  it("asks past the game's own fetch, which would ask again for seconds before it told of an error", async () => {
    const d = drawn("?door", up);
    await settle();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    d.door.hold();
    d.door.ready();
    await settle();
    expect([d.asked.length, d.state()]).toEqual([2, [false, ""]]);
  });
  it("asks nothing while the tab is hidden, and at once, in one round, when it is shown again", async () => {
    const d = await timed(),
      seen = (on: boolean) => {
        d.page.hidden = !on;
        d.page.on.visibilitychange({});
      };
    seen(false);
    await d.go(ASK_UP_MS * 4);
    expect(d.asked.length).toBe(1);
    d.on.up = false;
    for (let n = 0; n < 3; n++) {
      seen(true);
      await d.go(0);
      seen(false);
    }
    seen(true);
    await d.go(0);
    expect([d.asked.length, d.state()]).toEqual([5, [true, NO_ANSWER]]);
    await d.go(ASK_DOWN_MS);
    expect(d.asked.length).toBe(6);
  });
  it("asks no more once the match is entered or the door is closed", async () => {
    for (const end of ["press", "close"] as const) {
      const d = await timed();
      if (end === "press") d.press();
      else d.door.close();
      d.page.on.visibilitychange?.({});
      await d.go(ASK_UP_MS * 3);
      expect(d.asked.length, end).toBe(1);
    }
  });
  it("says and asks nothing of the session while play loads or after it failed, and asks at once when it is ready", async () => {
    const d = await timed();
    d.on.up = false;
    await d.go(ASK_UP_MS);
    d.door.hold();
    await d.go(ASK_UP_MS * 2);
    expect([d.asked.length, d.state(), d.voice.kids.join("")]).toEqual([2, [true, ""], ""]);
    d.on.up = true;
    d.door.ready();
    await d.go(0);
    expect([d.asked.length, d.state()]).toEqual([3, [false, ""]]);
    d.door.fail("The game could not load.");
    await d.go(ASK_UP_MS * 4);
    expect([d.asked.length, d.state(), d.voice.kids.join("")]).toEqual([3, [true, ""], ""]);
  });
});

describe("play loading behind the door", () => {
  it("greys Play under the loading bar until it is ready, then goes in without a reload", async () => {
    const d = drawn("?door&play&online=flyby&preset=high", up),
      bar = new Node_("div");
    d.door.hold();
    expect((d.load.kids as Node_[]).map((k) => k.kids.join(""))).toEqual(["Loading the game…"]);
    d.door.hold(bar as unknown as HTMLElement);
    await settle();
    d.press();
    expect([d.load.kids, d.play.disabled, d.moved, d.went]).toEqual([[bar], true, [], []]);
    d.door.ready();
    expect(d.play.disabled).toBe(false);
    d.press();
    expect([d.moved, d.went, d.at.search], "the door's own entry is left as it was, for Back").toEqual([
      ["?play&online=flyby&preset=high"],
      [],
      "?door&play&online=flyby&preset=high",
    ]);
    await expect(d.door.entered).resolves.toBe("?play&online=flyby&preset=high");
    // Back from the match loads the door again; a second press goes nowhere.
    expect(d.heard.map(([type]) => type)).toEqual(["popstate"]);
    d.heard[0][1]();
    d.press();
    expect([d.at.reloads, d.play.disabled, d.moved.length]).toEqual([1, true, 1]);
  });
  it("shows why loading stopped in place of the bar, in words or as drawn for it, with Play left greyed", async () => {
    const d = drawn("?door", up),
      box = new Node_("div");
    d.door.hold(new Node_("div") as unknown as HTMLElement);
    await settle();
    d.door.fail("The game could not load.");
    const why = d.load.kids[0] as Node_;
    expect([d.load.kids.length, why.attrs.role, why.kids]).toEqual([1, "alert", ["The game could not load."]]);
    d.door.fail(box as unknown as HTMLElement);
    d.press();
    expect([d.load.kids, d.play.disabled, d.moved, d.went]).toEqual([[box], true, [], []]);
  });
  it("shows what is wrong with the setup, each with what to do, until its button dismisses it", () => {
    const d = drawn("?door");
    let dismissed = 0;
    expect([d.warning.attrs.hidden, d.warning.kids]).toEqual(["", []]);
    d.door.warn(
      [
        { title: "Chrome is drawing in software.", step: "Turn on acceleration." },
        { title: "Linux.", step: "Play on Windows." },
      ],
      () => dismissed++,
    );
    expect([d.warning.hidden, d.warning.kids.map((k) => (k as Node_).kids.join("")), dismissed]).toEqual([
      false,
      ["Your setup", "Chrome is drawing in software.", "Turn on acceleration.", "Linux.", "Play on Windows.", "Got it"],
      0,
    ]);
    d.warning.all("button")[0].on.click({});
    expect([d.warning.hidden, d.warning.kids, dismissed]).toEqual([true, [], 1]);
  });
});

describe("Settings and the rest of the door", () => {
  it("has Settings above and How it works below, each a way of its own that starts no match", () => {
    const d = drawn("?door"),
      [open] = d.nav.all("button");
    const about = d.body.all("footer")[0].all("a")[0];
    expect([open.kids.join(""), about.kids.join("")]).toEqual(["Settings", "How it works"]);
    expect([open.attrs.type, about.attrs.href]).toEqual(["button", "/about/"]);
    open.on.click({});
    expect([d.opened, d.went]).toEqual([[open], []]);
  });
  it("opens Settings on the page's one settings store, the one play uses", async () => {
    const d = drawn("?door"),
      store = new SettingsStore(null);
    frontDoor(Promise.resolve(store)).hold();
    d.body.all("nav")[1].all("button")[0].on.click({});
    await vi.waitFor(() => expect(menuStores).toEqual([store]));
  });
  it("opens Credits at once for ?credits only, and never carries it on", () => {
    for (const [search, want] of [
      ["?credits", 1],
      ["?door&credits", 1],
      ["?door", 0],
      ["", 0],
    ] as const)
      expect(drawn(search).credited.length, search).toBe(want);
    expect([doorAsked("?credits"), playSearch("?door&credits"), doorSearch("?play&online=x&credits")]).toEqual([
      true,
      "?play&online=flyby",
      "?door&online=x",
    ]);
  });
  it("names the player's own keys, and follows a change of them", async () => {
    const store = new SettingsStore(null),
      d = drawn("?door", down, Promise.resolve(store)),
      line = () =>
        d.body
          .all("li")
          .map((li) => (li.kids as (Node_ | string)[]).map((k) => (typeof k === "string" ? k : k.kids.join(""))).join(" "));
    await vi.waitFor(() => expect(line()).toEqual(expect.arrayContaining(["KeyW KeyA KeyS KeyD Move", "KeyR Reload"])));
    store.update({ controls: { binds: { ...DEFAULT_BINDS, reload: "KeyK" } } });
    expect(line()).toContain("KeyK Reload");
    // The sound beside them goes off, and comes back as loud as it was.
    store.update({ audio: { master: 0.4 } });
    const sound = d.nav.all("button")[1];
    const says = () => [sound.kids.join(""), store.value.audio.master];
    sound.on.click({});
    expect(says()).toEqual(["Sound off", 0]);
    sound.on.click({});
    expect(says()).toEqual(["Sound on", 0.4]);
  });
  it("tells a phone the game needs a computer, with a link to send there and no Play or Settings", () => {
    pointer.fine = false;
    const shared: unknown[] = [];
    vi.stubGlobal("navigator", {
      share: (what: unknown) => {
        shared.push(what);
        return Promise.reject(new Error("turned away"));
      },
    });
    const d = drawn("?door");
    expect(d.form.all("button").map((b) => b.kids.join(""))).toEqual(["Send the link to my computer"]);
    expect(d.nav.all("button").map((b) => b.kids.join(""))).not.toContain("Settings");
    expect(d.form.all("p").some((p) => p.kids.join("").startsWith("You need a mouse and a keyboard"))).toBe(true);
    d.form.all("button")[0].on.click({});
    d.press();
    expect([shared.length, d.went]).toEqual([1, []]);
  });
  it("takes a phone with a pen for a phone, and a tablet with a mouse for a computer", () => {
    const seen = ["Linux; Android 15; SM-S938B) Chrome/143.0.0.0 Mobile Safari/537.36", "Linux; Android 15; SM-X910) Chrome/143.0.0.0 Safari/537.36"].map(
      (userAgent) => {
        vi.stubGlobal("navigator", { userAgent });
        return isHandheld();
      },
    );
    expect(seen).toEqual([true, false]);
  });
  it("draws no label under 12 px", () => {
    const sizes = [
      ...readFileSync(new URL("./frontDoor.ts", import.meta.url), "utf8").matchAll(/font(?:-size)?:[^;}]*?(\d+)px/g),
    ].map(([, px]) => Number(px));
    expect(sizes.length).toBeGreaterThan(10);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(12);
  });
});

describe("who plays", () => {
  /** A sign-in that says who it is once told, as `who`. */
  const signIn = (who?: object) => {
    const told: ((who: object | undefined) => void)[] = [];
    return { who, asked: 0, told, onChange: (tell: (typeof told)[0]) => void told.push(tell), async need() { this.asked++; } };
  };
  const at = async (s: ReturnType<typeof signIn>, kept: Record<string, string> = {}) => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v) });
    const d = drawn("?door", up, noStore, [], async () => s);
    d.door.hold();
    d.door.ready();
    await vi.dynamicImportSettled();
    await settle();
    return { ...d, offer: d.form.all("p").find((p) => p.attrs.class === "hf-keep")! };
  };
  const isOffered = ({ offer }: { offer: Node_ }) => offer.kids.length > 0 && !offer.hidden;

  it("goes in at Play without an account", async () => {
    const s = signIn(),
      d = await at(s);
    expect(d.press()).toBe(undefined);
    expect([s.asked, d.moved, isOffered(d)]).toEqual([0, ["?play&online=flyby"], false]);
  });
  it("is offered an account once, after a first win", async () => {
    const kept = {};
    await at(signIn(), kept);
    wonRound("guest");
    const s = signIn(),
      d = await at(s, kept);
    expect(isOffered(d)).toBe(true);
    d.offer.all("button")[0].on.click({});
    expect(s.asked).toBe(1);
    s.told.forEach((tell) => tell({}));
    expect(isOffered(d)).toBe(false);
    wonRound("guest");
    expect(isOffered(await at(signIn(), kept))).toBe(false);
  });
  it("is offered none with an account, nor for what the account won, and still what they won before as a guest", async () => {
    const address = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
      kept: Record<string, string> = {};
    const play = (account?: string) => {
      if (account) kept["flyby-signed-in"] = JSON.stringify({ address: account, how: "wallet", id: "xbull" });
      else delete kept["flyby-signed-in"];
      playsFor(account);
    };
    await at(signIn({}), kept);
    play(address);
    wonRound("the account's");
    expect(isOffered(await at(signIn({}), kept))).toBe(false);
    play();
    expect(isOffered(await at(signIn(), kept))).toBe(false);
    wonRound("guest");
    play(address);
    wonRound("the account's");
    play();
    expect(isOffered(await at(signIn(), kept))).toBe(true);
  });
});

describe("the winners", () => {
  it("are read once the game has loaded, or cannot be, and until play begins", async () => {
    for (const how of ["ready", "fail"] as const) {
      Object.assign(best, { watched: [], stopped: 0 });
      const d = drawn("?door", up);
      d.door.hold();
      await settle();
      expect(best.watched).toEqual([]);
      d.door[how]("No WebGPU");
      await vi.waitFor(() => expect(best.watched).toEqual([""]));
      d.door.close();
      expect(best.stopped).toBe(1);
    }
  });
  it("are not asked for again by pressing Play", async () => {
    Object.assign(best, { watched: [], stopped: 0 });
    const d = drawn("?door", up);
    d.door.hold();
    d.door.ready();
    await vi.waitFor(() => expect(best.watched).toEqual([""]));
    d.press();
    await settle();
    expect([best.watched, best.stopped]).toEqual([[""], 1]);
  });
  it("are read at once on a phone, which loads no game", async () => {
    pointer.fine = false;
    best.watched = [];
    drawn("", up);
    await vi.waitFor(() => expect(best.watched).toEqual([""]));
  });
});

describe("the film of the game", () => {
  const films = async () => {
    drawn("", up);
    await settle();
    return (document.body as unknown as Node_).all("video").length;
  };
  it("is there on a phone, and not where the game itself can be played", async () => {
    expect(await films()).toBe(0);
    pointer.fine = false;
    expect(await films()).toBe(1);
  });
});

describe("the menu music", () => {
  const gestures = ["pointerdown", "pointerup", "keydown"];
  /** The page's sound, `state` as it is made; each one made is noted. */
  const sound = (state: string) => {
    const made: { state: string; resumed: number; closed: number }[] = [];
    vi.stubGlobal(
      "AudioContext",
      class {
        state = state;
        resumed = 0;
        closed = 0;
        constructor() {
          made.push(this);
        }
        resume() {
          this.resumed++;
          return Promise.resolve();
        }
        close() {
          this.closed++;
          return Promise.resolve();
        }
      },
    );
    looped.started = looped.stopped = 0;
    return made;
  };
  it("starts on a gesture, is resumed by each later one while the browser holds it back, and stops once when the door closes", async () => {
    const made = sound("suspended"),
      d = drawn("?door", down, Promise.resolve(new SettingsStore(null)));
    d.body.on.keydown({});
    d.body.on.pointerup({});
    expect(made).toMatchObject([{ resumed: 1 }]);
    made[0].state = "running";
    d.body.on.pointerdown({});
    await vi.waitFor(() => expect(looped.started).toBe(1));
    d.door.close();
    d.door.close();
    expect([made.length, made[0].resumed, made[0].closed, looped.stopped]).toEqual([1, 1, 1, 1]);
    expect([gestures.filter((t) => d.body.on[t]), d.body.all("div")[0].gone]).toEqual([[], true]);
  });
  it("starts no loop when the door closes while the music is still on its way", async () => {
    sound("running");
    const d = drawn("?door", down, Promise.resolve(new SettingsStore(null)));
    d.body.on.keydown({});
    d.door.close();
    await import("../audio/music.ts");
    await settle();
    expect(looped.started).toBe(0);
  });
  it("stays silent, with no error, where no sound can be made, and asks once", () => {
    let asked = 0;
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          asked++;
          throw new DOMException("no device", "NotSupportedError");
        }
      },
    );
    const d = drawn("?door");
    expect(() => d.body.on.keydown({})).not.toThrow();
    expect([asked, gestures.filter((t) => d.body.on[t])]).toEqual([1, []]);
  });
});

describe("the addresses", () => {
  it("open the door anywhere but at play's", () => {
    for (const s of ["", "?", "?fbclid=abc", "?preset=high", "?door", "?door&play"]) expect(doorAsked(s), s).toBe(true);
    for (const s of ["?play", "?play&online=flyby", "?play&online=flyby&preset=high"])
      expect(doorAsked(s), s).toBe(false);
  });
  it("of play carry the server and the rest of the door's, but no name an old link holds", () => {
    const online = "online=ws%3A%2F%2F127.0.0.1%3A8080%2Fws";
    expect(playSearch("")).toBe("?play&online=flyby");
    expect(playSearch("?door&name=Old&city&step=250")).toBe("?play&online=flyby&city&step=250");
    expect(playSearch(`?door&${online}&fps`)).toBe(`?play&${online}&fps`);
  });
  it("of play loading behind the door keep the door, the server and the rest", () => {
    expect(lobbySearch("")).toBe("?door&play&online=flyby");
    expect(lobbySearch("?door&online=x&preset=high")).toBe("?door&play&online=x&preset=high");
    for (const s of ["", "?preset=high", "?door&online=x"])
      expect([doorAsked(lobbySearch(s)), playSearch(lobbySearch(s))], s).toEqual([true, playSearch(s)]);
  });
  it("of the way back from a match keep the server and the rest, so Play returns there", () => {
    expect(doorSearch("?play&online=x&preset=high")).toBe("?door&online=x&preset=high");
    expect(playSearch(doorSearch("?play&online=x&preset=high"))).toBe("?play&online=x&preset=high");
  });
  it("of a player freed for being idle say so at the door, and Play leaves the word behind", () => {
    const back = doorSearch("?play&online=x", "idle");
    expect([back, playSearch(back), lobbySearch(back)]).toEqual([
      "?door&idle&online=x",
      "?play&online=x",
      "?door&play&online=x",
    ]);
    expect([drawn(back).says(`${IDLE_REMOVED}.`), drawn("?door&online=x").says(`${IDLE_REMOVED}.`)]).toEqual([
      true,
      false,
    ]);
  });
});
