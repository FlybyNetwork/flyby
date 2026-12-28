import { accentHex } from "../core/accent.ts";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WEAPONS } from "../sim/weapons.ts";
import { NO_WEAPON } from "../net/protocol.ts";
import { TICK } from "../sim/numbers.ts";
import { FightView, type FeedLine } from "../net/fight.ts";
import type { MatchEvent, NetClient } from "../net/client.ts";
import type { Score } from "../net/protocol.ts";
import { LOW_HEALTH } from "./statusHud.ts";
import { FEED_FITS, mapPin } from "./visorMath.ts";

import { DOCK_AT, LAYOUT, QUAY_X } from "../sim/dock.ts";

// A packed picture's object URL stands for its own path here: the packs load only in a browser (src/core/packs.ts).
vi.mock("../core/packs.ts", () => ({ packedPicture: (id: string) => id }));

// A release's armoury: the pistol alone has a picture, so a gun without one is seen as the release shows it.

// The few DOM calls the HUD makes, as plain state that counts every write. Markup is read only for its data-r names.
let writes = 0,
  rects = 0;
// A picture's decode: settled at once unless a test holds it (`decodes` set to a pending promise's maker).
let decodes = (): Promise<void> => Promise.resolve();
class El {
  className = "";
  id = "";
  src = "";
  alt = "";
  offsetWidth = 0;
  naturalWidth = 80;
  naturalHeight = 20;
  animations = 0;
  attrs: Record<string, string> = {};
  children: El[] = [];
  dataset: Record<string, string> = {};
  private text = "";
  readonly classes = new Set<string>();
  readonly classList = {
    toggle: (c: string, on = !this.classes.has(c)) => {
      if (on !== this.classes.has(c)) writes++;
      if (on) this.classes.add(c);
      else this.classes.delete(c);
      return on;
    },
    contains: (c: string) => this.classes.has(c),
  };
  readonly style: Record<string, string> & { setProperty(k: string, v: string): void } = new Proxy(
    {
      setProperty(this: Record<string, string>, k: string, v: string) {
        this[k] = v;
      },
    } as never,
    {
      set: (o: Record<string, string>, k: string, v: string) => {
        o[k] = v;
        writes++;
        return true;
      },
    },
  ) as never;
  readonly listeners: Record<string, ((e: { target: El }) => void)[]> = {};
  constructor(readonly tag = "div") {}
  get tagName() {
    return this.tag.toUpperCase();
  }
  addEventListener(type: string, f: (e: { target: El }) => void) {
    (this.listeners[type] ??= []).push(f);
  }
  get textContent() {
    return this.text;
  }
  set textContent(t: string) {
    this.text = t;
    writes++;
  }
  set innerHTML(h: string) {
    writes++;
    this.children = [...h.matchAll(/data-r="([^"]+)"/g)].map(([, r]) => Object.assign(new El(), { dataset: { r } }));
    if (/^<div class="z">/.test(h)) this.children.unshift(new El());
  }
  get firstChild() {
    return this.children[0];
  }
  parent: El | null = null;
  append(...e: El[]) {
    this.children.push(...e);
    for (const c of e) c.parent = this;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  prepend(...e: El[]) {
    this.children.unshift(...e);
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
    writes++;
  }
  animate() {
    this.animations++;
  }
  decode() {
    return decodes();
  }
  getBoundingClientRect() {
    rects++;
    return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  }
  getClientRects() {
    return [];
  }
  querySelectorAll(): El[] {
    return this.children.flatMap((c) => [...(c.dataset.r ? [c] : []), ...c.querySelectorAll()]);
  }
}

const body = new El(),
  html = new El();
let hud: typeof import("./visorHud.ts") extends { visorHud: () => infer H } ? H : never;
const ref = (r: string) => body.querySelectorAll().find((e) => e.dataset.r === r)!;
const stage = (id: string) => body.children.flatMap((c) => c.children).find((e) => e.id === id)!;
const life = {
  up: true,
  next: "",
  name: "G17",
  mag: 17,
  ammo: 17,
  spare: 51,
  reloading: 0,
  health: 100,
  armor: 0,
  carrier: 1,
  held: 0,
  carried: 1,
  gun: "g17",
};
const show = (o: Partial<typeof life>) => {
  Object.assign(hud.view, o);
  hud.draw();
};

beforeAll(async () => {
  Object.assign(globalThis, {
    innerWidth: 1920,
    innerHeight: 1080,
    document: {
      createElement: (t: string) => new El(t),
      head: new El(),
      body,
      documentElement: html,
      createRange: () => range,
    },
    getComputedStyle: (e: FeedRow | FeedName) => ({ fontSize: `${e instanceof FeedRow ? 15 : e.row.font()}px` }),
    fetch: () => new Promise(() => {}),
    // Every picture reads as drawn only in its middle: x 20 to 60, y 5 to 15.
    OffscreenCanvas: class {
      constructor(
        readonly w: number,
        readonly h: number,
      ) {}
      getContext() {
        const { w, h } = this;
        return {
          drawImage() {},
          getImageData: () => {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let y = 5; y < 15; y++) for (let x = 20; x < 60; x++) data[4 * (y * w + x) + 3] = 255;
            return { data };
          },
        };
      }
    },
  });
  hud = (await import("./visorHud.ts")).visorHud();
});

const warden = WEAPONS.findIndex((w) => w.id === "warden");
describe("the visor HUD", () => {
  it("shows the net line only while it has text", () => {
    Object.assign(hud.view, { net: "38 ms · 0% lost" });
    hud.draw();
    expect([ref("net").style.display, ref("net").textContent]).toEqual(["", "38 ms · 0% lost"]);
    Object.assign(hud.view, { net: "" });
    hud.draw();
    expect(ref("net").style.display).toBe("none");
  });

  it("flashes the health block on a drop in health or armour, never on a rise or a life's first frame", () => {
    const flash = ref("flash");
    show({ ...life, armor: 50 });
    expect(flash.animations).toBe(0);
    show({ health: 80 });
    expect(flash.animations).toBe(1);
    show({ health: 95 });
    expect(flash.animations).toBe(1);
    show({ armor: 20 });
    expect(flash.animations).toBe(2);
    show({ up: false });
    show({ ...life, health: 100 });
    expect(flash.animations).toBe(2);
  });
  it("leaves the health number and bar empty while a watched player's is not told, with no flash or low mark", () => {
    const flash = ref("flash");
    show({ up: false });
    show({ ...life, health: 80 });
    const was = flash.animations;
    show({ health: NaN });
    expect([ref("hp").textContent, ref("fill").style.transform, stage("hf-v-hp").classes.has("low")]).toEqual([
      "",
      "scaleX(0)",
      false,
    ]);
    show({ health: 60 });
    expect([ref("hp").textContent, flash.animations]).toEqual(["60", was]);
    show({ ...life });
  });

  it("flashes on armour falling alone: never on a rise or a change of vest", () => {
    const flash = ref("flash");
    show({ up: false });
    show({ ...life, armor: 0, carrier: 3 });
    const was = flash.animations;
    show({ armor: 20 });
    expect(flash.animations, "armour put on").toBe(was);
    show({ carrier: 5 });
    show({ carrier: 1 });
    expect(flash.animations, "a change of vest").toBe(was);
    show({ armor: 12 });
    expect(flash.animations, "armour falling").toBe(was + 1);
  });

  it("turns the bar red at low health and back above it", () => {
    show({ ...life, health: LOW_HEALTH });
    expect(stage("hf-v-hp").classes.has("low")).toBe(true);
    show({ health: LOW_HEALTH + 1 });
    expect(stage("hf-v-hp").classes.has("low")).toBe(false);
  });

  it("shows the fire mode in the ammo block: Auto, Single", () => {
    show({ ...life });
    Object.assign(hud.view, { mode: "auto" });
    hud.draw();
    expect(ref("mode").textContent).toBe("Auto");
    Object.assign(hud.view, { mode: "single" });
    hud.draw();
    expect(ref("mode").textContent).toBe("Single");
  });
  it("names the last magazine, and marks low, empty and dry", () => {
    show({ ...life, ammo: 12, spare: 0 });
    expect(ref("tag").textContent).toBe("Last magazine");
    expect(ref("spare").classes.has("dry")).toBe(true);
    expect(ref("mag").classes.has("red")).toBe(false);
    show({ ammo: 3 });
    expect(ref("tag").textContent).toBe("Low ammo");
    expect(ref("mag").classes.has("red")).toBe(true);
    show({ ammo: 0, spare: 30 });
    expect([ref("tag").textContent, ref("mag").classes.has("red"), ref("spare").classes.has("dry")]).toEqual([
      "Reload",
      true,
      false,
    ]);
    show({ ammo: 17 });
    expect(ref("tag").style.display).toBe("none");
  });

  it("hides the health and gun blocks while down", () => {
    show({ ...life, up: false });
    expect([stage("hf-v-hp").style.display, stage("hf-v-gun").style.display]).toEqual(["none", "none"]);
    show({ up: true });
    expect(stage("hf-v-hp").style.display).toBe("");
  });

  it("takes the picked accent", () => {
    const root = body.children.find((e) => e.id === "hf-ammo")!;
    show({ ...life, accent: [40, 170, 230] } as never);
    expect(root.style["--acc"]).toBe(accentHex([40, 170, 230]));
  });

  it("in the killer's view: their gun and stance, and no health, rounds count, armour strip or low-health edge; nothing rewritten while it holds", async () => {
    const { killerStatus } = await import("./visorHud.ts");
    const crit = () => body.children.flatMap((c) => c.children).find((e) => e.className === "crit")!;
    show({ ...life, armor: 80 });
    killerStatus(hud.view, "Ann", { stance: "crouch", reload: -1 }, WEAPONS[warden], 2);
    hud.draw();
    expect(ref("count").style.visibility, "rounds the wire does not carry: no count, not a dash").toBe("hidden");
    expect(ref("hp").textContent, "their health is not told").toBe("");
    expect(ref("arm").style.visibility).toBe("hidden");
    expect(crit().style.display ?? "none", "the edge says the player is hurt").not.toBe("block");
    writes = 0;
    hud.draw();
    expect(writes, "the unknown counts are not written again each frame").toBe(0);
    // The Kill's magazine count: shown, its spare rounds not.
    killerStatus(hud.view, "Ann", { stance: "crouch", reload: -1 }, WEAPONS[warden], 2, 9);
    hud.draw();
    expect([ref("count").style.visibility, ref("mag").textContent, ref("spare").style.display]).toEqual([
      "",
      "9",
      "none",
    ]);
    // No gun in the killer's hand: none named, not the player's own.
    killerStatus(hud.view, "Ann", { stance: "stand", reload: -1 }, null, 0, 9);
    expect([hud.view.name, hud.view.gun]).toEqual(["", ""]);
    hud.draw();
    expect(ref("count").style.visibility).toBe("hidden");
    Object.assign(hud.view, { ...life, whose: "" });
    hud.draw();
    expect([ref("mag").textContent, ref("arm").style.visibility, ref("spare").style.display]).toEqual(["17", "", ""]);
  });

  it("writes nothing on a frame where nothing changed", () => {
    show({ ...life, health: 64, ammo: 9, spare: 0 });
    writes = 0;
    hud.draw();
    expect(writes).toBe(0);
  });

  it("scales every block but the hurt arcs about its corner", () => {
    const zoom = (id: string) => Number(stage(id).children[0].style.zoom);
    show({ ...life, hudScale: 1.5 } as never);
    const full = Math.min(1920 / 1672, 1080 / 941),
      s = full * 0.8;
    for (const id of ["hf-v-map", "hf-v-top", "hf-v-feed", "hf-v-hp", "hf-v-gun"])
      expect(zoom(id), id).toBeCloseTo(s * 1.5, 4);
    expect(zoom("hf-v-mid")).toBeCloseTo(full, 4);
    expect(stage("hf-v-hp").style.transform).toBe(`translate(0.00px,${(1080 - 941 * s * 1.5).toFixed(2)}px)`);
    show({ hudScale: 1 } as never);
    expect(zoom("hf-v-gun")).toBeCloseTo(s, 4);
  });

  it("draws each kill feed gun as its picture, with no canvas over it for the fight screen to put on device pixels", () => {
    const css = (document.head as unknown as El).children.map((c) => c.textContent).join("");
    expect([css.includes(".pic>canvas"), css.includes(".pic.snap"), "snapFeed" in hud]).toEqual([false, false, false]);
  });

  it("hides the kill feed's lines past every count a window can list", () => {
    const css = (document.head as unknown as El).children.map((c) => c.textContent).join("");
    // One's own kill and death have the own-line red at the edge, over a darker fill; no name is set in italic.
    expect(css).toContain(
      `.hf-v .feed>div.killer,.hf-v .feed>div.victim{background:rgb(8 9 10 / .85);box-shadow:inset -2px 0 0 var(--cb-ownLine,`,
    );
    expect(css.includes("italic")).toBe(false);
    for (let n = FEED_FITS[0]; n <= FEED_FITS[1]; n++)
      expect(css, `${n} lines`).toContain(`.hf-v .feed[data-n="${n}"]>div:nth-last-child(n+${n + 1} of :not(.out))`);
  });

  it("draws a kill feed line: the killer, the gun's picture, a head shot's mark, the victim", () => {
    const name = (text: string) => ({ text, made: false });
    const line = (o: Partial<FeedLine>): FeedLine => ({
      n: 1,
      killer: name("Bot Juniper"),
      victim: name("Bot Ember"),
      weapon: warden,
      head: false,
      mine: null,
      at: 0,
      tick: 0,
      ...o,
    });
    const parts = (e: HTMLElement) =>
      (e as unknown as El).children.map(
        (c) =>
          `${c.tag}${c.className ? `.${c.className}` : ""}:${c.className === "pic" ? `img ${c.children[0].src}` : c.textContent}`,
      );
    expect(parts(hud.feedLine(line({ head: true, mine: "victim" })))).toEqual([
      "bdi:Bot Juniper",
      "span.pic:img /hud/feed/warden.png",
      "i.hs:",
      "bdi.you v:Bot Ember",
    ]);
    // Only the local player is marked, in the accent; a made name says so.
    expect(parts(hud.feedLine(line({ mine: "killer", victim: { text: "player 4", made: true } })))).toEqual([
      "bdi.you:Bot Juniper",
      "span.pic:img /hud/feed/warden.png",
      "bdi.made v:player 4",
    ]);
    expect(
      (["killer", "victim", null] as const).map((mine) => (hud.feedLine(line({ mine })) as unknown as El).className),
    ).toEqual(["killer", "victim", ""]);
    // A short name keeps its width when a long line is cut: only names past 8 letters give way.
    const long = line({ killer: name("Bo"), victim: name("Wilhelmina_Grove") });
    expect(
      (hud.feedLine(long) as unknown as El).children
        .filter((c) => c.tag === "bdi")
        .map((c) => (c as unknown as { style: Record<string, string> }).style.flexShrink ?? ""),
    ).toEqual(["0", ""]);
    // The gun is sized by its drawn part once its picture is read: an 80 by 20 picture drawn in its middle 40 by 10.
    // The HUD reads the feed picture of the gun as it starts, so even the first line with one is put up at its full width.
    const pic = (hud.feedLine(line({})) as unknown as El).children.find((c) => c.className === "pic")!;
    expect([
      pic.style.width,
      pic.children[0].style.width,
      pic.children[0].style.left,
      pic.children[0].style.top,
    ]).toEqual(["68.00px", "136.00px", "-34.00px", "-8.50px"]);
  });

  it("draws the feed of kills heard between two players of one name by seat: each line its own, only the local one marked as theirs", () => {
    const at = (seat: number, name: string): Score => ({
      who: seat + 10,
      seat,
      name,
      kills: 0,
      deaths: 0,
      assists: 0,
      team: null,
      number: null,
      bot: false,
      ping: null,
      finish: null,
      inPlay: false,
    });
    const kill = (killer: Score, victim: Score, tick: number) =>
      ({
        kind: "kill",
        killer: killer.seat!,
        victim: victim.seat!,
        weapon: warden,
        head: false,
        tick,
        by: killer,
        of: victim,
      }) as unknown as MatchEvent;
    const me = at(3, "Kit"),
      other = at(4, "Kit"),
      bo = at(0, "Bo");
    const f = new FightView(),
      client = (evs: MatchEvent[]) =>
        ({
          matchEvents: evs,
          seat: 3,
          matchState: null,
          tick: 0,
          serverTick: 0,
          scoreboard: { at: () => null },
        }) as unknown as Pick<NetClient, "matchEvents" | "seat" | "matchState" | "tick" | "serverTick" | "scoreboard">;
    f.read(client([kill(me, bo, 1), kill(bo, other, 2), kill(other, me, 3)]), 1000);
    const drawn = f.feed
      .map((l) => hud.feedLine(l) as unknown as El)
      .map((d) => [
        d.className,
        ...d.children.map(
          (c) =>
            `${c.tag}${c.className ? `.${c.className}` : ""}:${c.className === "pic" ? c.children[0].src : c.textContent}`,
        ),
      ]);
    expect(drawn).toEqual([
      ["killer", "bdi.you:Kit", "span.pic:/hud/feed/warden.png", "bdi.v:Bo"],
      ["", "bdi:Bo", "span.pic:/hud/feed/warden.png", "bdi.v:Kit"],
      ["victim", "bdi:Kit", "span.pic:/hud/feed/warden.png", "bdi.you v:Kit"],
    ]);
    expect([f.killer, f.killerName]).toEqual([4, "Kit"]);
  });

  it("keeps every text in the map's block 12 px or more on screen when the map is smaller than the HUD", () => {
    show({ ...life, hudScale: 1.25, mapScale: 0.7 } as never);
    const map = stage("hf-v-map"),
      z = Number(map.children[0].style.zoom),
      k = Number(html.style["--hf-s"]);
    expect(z, "the map is smaller than the HUD").toBeLessThan(k);
    // Each text's floor is calc(12px / var(--hf-s)), read from the nearest stage that sets it, then zoomed by the map's.
    expect((12 / Number(map.style["--hf-s"] ?? k)) * z).toBeGreaterThanOrEqual(12 - 1e-3);
    show({ hudScale: 1, mapScale: 1 } as never);
  });
});

// The map's squares and their transform, with a tiles.json that loads: every square of the island listed.
describe("the HUD map's squares", () => {
  const TILES = {
    x0: -944,
    z0: -1026,
    m: 128,
    k: 5,
    pad: 1,
    ext: "webp",
    tiles: Array.from({ length: 256 }, (_, n) => [n % 16, (n / 16) | 0, 640]),
  };
  let map: typeof hud, plan: El;
  const shown = () => plan.children.filter((e) => e.style.visibility !== "hidden");
  const keys = () =>
    shown()
      .map((e) => e.src.match(/map\/(\d+-\d+)\./)![1])
      .sort();
  const settled = () => new Promise((r) => setTimeout(r, 0));
  const around = (i: number, j: number) =>
    [-1, 0, 1].flatMap((dj) => [-1, 0, 1].map((di) => `${i + di}-${j + dj}`)).sort();
  const at = (x: number, z: number, bearing = 0, mapScale = 1) => {
    Object.assign(map.view, { ...life, x, z, bearing, mapScale });
    map.draw();
  };
  beforeAll(async () => {
    Object.assign(globalThis, { fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(TILES) }) });
    map = (await import("./visorHud.ts")).visorHud();
    await new Promise((r) => setTimeout(r, 0));
    plan = body
      .querySelectorAll()
      .filter((e) => e.dataset.r === "plan")
      .at(-1)!;
  });

  it("holds the nine squares about the player, across a square's edge, back, and after a jump far off, and no others", async () => {
    // x = 592 is the edge between squares 11 and 12; z = 140 is in row 9.
    for (const [x, z, i, j] of [
      [590, 140, 11, 9],
      [594, 140, 12, 9],
      [590, 140, 11, 9],
      [-500, -600, 3, 3],
    ]) {
      at(x, z);
      await settled();
      expect(keys(), `${x}, ${z}`).toEqual(around(i, j));
    }
    expect(plan.children).toHaveLength(9);
  });

  // A respawn or the death camera's jump to a far killer: the old squares stay until the new have decoded, and the
  // picture follows the player at once.
  it("keeps the old squares on a jump until the new ones have decoded, and moves the picture at once", async () => {
    at(590, 140);
    await settled();
    const before = plan.style.transform;
    let done = () => {};
    decodes = () =>
      new Promise<void>((r) => {
        const prev = done;
        done = () => {
          prev();
          r();
        };
      });
    at(-500, -600);
    expect(keys(), "the old shown while the new decode").toEqual(around(11, 9));
    expect(plan.children.filter((e) => e.style.visibility === "hidden")).toHaveLength(9);
    expect(plan.style.transform, "the picture follows the player").not.toBe(before);
    decodes = () => Promise.resolve();
    done();
    await settled();
    map.draw();
    expect(keys()).toEqual(around(3, 3));
    expect(plan.children).toHaveLength(9);
  });

  it("follows a player into a square whose picture was refused, and asks for it again at the next square entered", async () => {
    at(590, 140);
    await settled();
    const real = decodes,
      col = (...is: number[]) => is.flatMap((i) => [8, 9, 10].map((j) => `${i}-${j}`)).sort();
    const told: unknown[] = [],
      heard = (e: unknown) => {
        told.push(e);
      };
    process.on("unhandledRejection", heard);
    decodes = () => Promise.reject(new Error("refused"));
    at(594, 140);
    await settled();
    expect(keys(), "the refused column absent, the old one gone").toEqual(col(11, 12));
    const before = plan.style.transform;
    at(730, 140, 90);
    await settled();
    expect(plan.style.transform, "the picture moves and turns in the refused square").not.toBe(before);
    expect(keys()).toEqual(col(12));
    expect(plan.children, "nothing left loading").toHaveLength(3);
    decodes = real;
    at(594, 140);
    await settled();
    process.off("unhandledRejection", heard);
    expect(told).toHaveLength(1);
    expect(keys(), "asked for again").toEqual(around(12, 9));
  });

  // Last in order of making: a second HUD whose list leaves out column 12, row 8 and everything past the grid's edge.
  it("asks for no square the list does not hold: a gap in it, or past the island's edge", async () => {
    const some = { ...TILES, tiles: TILES.tiles.filter(([i, j]) => i !== 12 && j !== 8) };
    Object.assign(globalThis, { fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(some) }) });
    const edge = (await import("./visorHud.ts")).visorHud();
    await settled();
    const mine = body
      .querySelectorAll()
      .filter((e) => e.dataset.r === "plan")
      .at(-1)!;
    const asked = () => mine.children.map((e) => e.src.match(/map\/(.+)\.webp/)![1]).sort();
    const go = async (x: number, z: number) => {
      Object.assign(edge.view, { ...life, x, z, bearing: 0, mapScale: 1 });
      edge.draw();
      await settled();
    };
    await go(590, 140);
    expect(asked()).toEqual(["10-10", "10-9", "11-10", "11-9"]);
    await go(-940, -1020);
    expect(asked(), "the corner square and its neighbours on the island").toEqual(["0-0", "0-1", "1-0", "1-1"]);
    await go(-1200, -1300);
    expect(asked(), "out at sea past the grid").toEqual([]);
  });

  describe("that fail to load", () => {
    const errors: string[] = [],
      heard = (e: unknown) => {
        errors.push((e as Error).message);
      };
    let mine: El,
      own: typeof hud,
      asks = 0;
    const flush = async () => {
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    };
    const wait = async (ms: number) => {
      for (let t = 0; t < ms; t += 100) {
        await vi.advanceTimersByTimeAsync(100);
        own.draw();
        await flush();
      }
    };
    const here = () =>
      mine.children
        .filter((e) => e.style.visibility !== "hidden")
        .map((e) => e.dataset.square)
        .sort();
    const go = async (x: number, z: number) => {
      Object.assign(own.view, { ...life, x, z, bearing: 0, mapScale: 1 });
      own.draw();
      await flush();
    };
    /** Every decode answered by `ok`, told how many were asked before it. */
    const answer = (ok: (n: number) => boolean) => {
      asks = 0;
      decodes = () => (ok(asks++) ? Promise.resolve() : Promise.reject(new Error("refused")));
    };
    beforeEach(async () => {
      errors.length = 0;
      process.on("unhandledRejection", heard);
      vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
      Object.assign(globalThis, { fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(TILES) }) });
      own = (await import("./visorHud.ts")).visorHud();
      await flush();
      mine = body
        .querySelectorAll()
        .filter((e) => e.dataset.r === "plan")
        .at(-1)!;
    });
    afterEach(() => {
      decodes = () => Promise.resolve();
      vi.useRealTimers();
      process.off("unhandledRejection", heard);
    });

    it("are asked for again together a second later and drawn, the player standing still, as one page error naming a square", async () => {
      answer((n) => n >= 9 + 4);
      await go(590, 140);
      expect([asks, here().length, errors.length]).toEqual([9, 0, 1]);
      expect(errors[0]).toMatch(/^Map square \d+-\d+ did not load: /);
      await wait(900);
      expect(asks, "not before the gap").toBe(9);
      await wait(400);
      expect([asks, here().length], "one retry for the nine, four of them refused again").toEqual([18, 5]);
      await wait(1300);
      expect([asks, here()], "only the four missing asked for").toEqual([22, around(11, 9)]);
      await wait(10_000);
      expect([asks, errors.length]).toEqual([22, 1]);
    });

    it("are asked for slowly past the quick retries, the player standing still, until drawn; the outage told once", async () => {
      answer(() => false);
      await go(590, 140);
      await wait(60_000);
      expect([asks, errors.length]).toEqual([9 * 9, 1]);
      await go(-500, -600);
      expect([asks, errors.length], "the squares entered next are the same outage").toEqual([9 * 10, 1]);
      answer(() => true);
      await wait(16_000);
      expect([asks, here(), errors.length]).toEqual([9, around(3, 3), 1]);
      answer((n) => n >= 9);
      await go(590, 140);
      await wait(1300);
      expect([asks, here(), errors.length], "a later failure is a new outage: asked again at once, and told").toEqual([
        18,
        around(11, 9),
        2,
      ]);
    });

    it("come back too when the list of squares was down past the quick retries", async () => {
      let up = false;
      Object.assign(globalThis, {
        fetch: () => Promise.resolve({ ok: up, status: up ? 200 : 503, json: () => Promise.resolve(TILES) }),
      });
      own = (await import("./visorHud.ts")).visorHud();
      mine = body
        .querySelectorAll()
        .filter((e) => e.dataset.r === "plan")
        .at(-1)!;
      answer(() => true);
      await go(590, 140);
      await wait(30_000);
      expect([here(), errors.length]).toEqual([[], 1]);
      up = true;
      await wait(16_000);
      expect([here(), errors.length]).toEqual([around(11, 9), 1]);
    });

    it("start a fresh run of retries once every wanted square is shown, not before", async () => {
      answer((n) => n >= 9);
      await go(590, 140);
      await wait(1300);
      expect(here()).toEqual(around(11, 9));
      answer((n) => n >= 9 * 5);
      await go(-500, -600);
      await wait(10_000);
      expect([asks, here(), errors.length], "five retries again, and its own page error").toEqual([
        9 * 6,
        around(3, 3),
        2,
      ]);
      // One square of the nine never lands: its run goes on, however many beside it do.
      const bad = "11-9";
      asks = 0;
      const real = El.prototype.decode;
      El.prototype.decode = function (this: El) {
        asks++;
        return this.dataset.square === bad ? Promise.reject(new Error("refused")) : Promise.resolve();
      };
      await go(590, 140);
      await wait(60_000);
      El.prototype.decode = real;
      expect([asks, here(), errors.length]).toEqual([9 + 8, around(11, 9).filter((k) => k !== bad), 3]);
    });

    it("leave the page errors to the retries: the HUD root throws none for a square", async () => {
      await go(590, 140);
      const root = body.children.filter((e) => e.listeners.error)[0];
      expect(() => root.listeners.error.forEach((f) => f({ target: mine.children[0] }))).not.toThrow();
    });
  });

  // A world point under the picture's transform, through the square that holds it, lands where mapPin puts a pin for it.
  it("draws a world point where a pin for it goes: a container's corner and the quay's edge, at two headings and two Map sizes", () => {
    const box = LAYOUT.find(([kind, x, z]) => kind === "container40" && x === 12 && z === 0)!;
    const points = [
      [DOCK_AT[0] + box[1] + 12.19 / 2, DOCK_AT[1] + box[2] + 2.438 / 2],
      [DOCK_AT[0] + QUAY_X, DOCK_AT[1] + 7],
    ];
    const { x0, z0, m, k, pad } = TILES;
    for (const mapScale of [1, 1.3])
      for (const bearing of [0, 237.5]) {
        at(600, 150, bearing, mapScale);
        const [a, c, e, f, g, h] = plan.style.transform
          .match(/matrix\(([^)]*)\)/)![1]
          .split(",")
          .map(Number);
        for (const [wx, wz] of points) {
          const i = Math.floor((wx - x0) / m),
            j = Math.floor((wz - z0) / m),
            img = plan.children.find((q) => q.src.endsWith(`/${i}-${j}.webp`))!;
          // The point's place in its square's file, as a share of the file, mapped back into the plan by the img's box.
          const u = (wx - x0 - i * m + pad) / (m + 2 * pad),
            v = (wz - z0 - j * m + pad) / (m + 2 * pad);
          const px =
            parseFloat(img.style.cssText.match(/left:([-\d.]+)px/)![1]) +
            u * parseFloat(img.style.cssText.match(/width:([-\d.]+)px/)![1]);
          const py =
            parseFloat(img.style.cssText.match(/top:([-\d.]+)px/)![1]) +
            v * parseFloat(img.style.cssText.match(/height:([-\d.]+)px/)![1]);
          const pin = mapPin(wx, wz, 600, 150, bearing, -1e6);
          expect(a * px + e * py + g, `${wx},${wz} at ${bearing} deg, map ${mapScale}`).toBeCloseTo(pin.x, 1);
          expect(c * px + f * py + h, `${wx},${wz} at ${bearing} deg, map ${mapScale}`).toBeCloseTo(pin.y, 1);
          expect(k).toBe(5);
        }
      }
  });
});

// A kill feed line as the browser lays it out: each name its width measured at 15 px in the feed's font, drawn at
// max(11 px, --fit × 15 px), and all shrunk in proportion to their widths past the room for them (CSS flex-shrink), each
// held to its own max-width. clientWidth and scrollWidth are whole pixels, as a browser gives them.
class FeedRow {
  readonly vars = new Map<string, string>();
  readonly classes = new Set<string>();
  names: FeedName[];
  readonly style = {
    setProperty: (k: string, v: string) => {
      this.vars.set(k, v);
    },
    removeProperty: (k: string) => {
      this.vars.delete(k);
    },
  };
  readonly classList = {
    add: (c: string) => {
      this.classes.add(c);
    },
    remove: (c: string) => {
      this.classes.delete(c);
    },
  };
  constructor(
    readonly room: number,
    widths: number[],
    public shown = true,
  ) {
    this.names = widths.map((w) => new FeedName(this, w));
  }
  getClientRects() {
    return this.shown ? [{}] : [];
  }
  getBoundingClientRect() {
    return { height: 33 };
  }
  readonly offsetHeight = 33;
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return this.names;
  }
  font() {
    return Math.max(11, Number(this.vars.get("--fit") ?? 1) * 15);
  }
  boxes() {
    const basis = this.names.map((n) => Math.min(n.text(), n.style.maxWidth ? parseFloat(n.style.maxWidth) : Infinity)),
      sum = basis.reduce((a, b) => a + b, 0);
    return sum <= this.room ? basis : basis.map((b) => (b * this.room) / sum);
  }
}
class FeedName {
  readonly style = { maxWidth: "" };
  constructor(
    readonly row: FeedRow,
    readonly w: number,
  ) {}
  text() {
    return (this.w * this.row.font()) / 15;
  }
  box() {
    return this.row.boxes()[this.row.names.indexOf(this)];
  }
  getBoundingClientRect() {
    return { width: this.box() };
  }
  get clientWidth() {
    return Math.round(this.box());
  }
  get scrollWidth() {
    return Math.round(Math.max(this.text(), this.box()));
  }
}
const range = {
  at: null as FeedName | null,
  selectNodeContents(e: FeedName) {
    this.at = e;
  },
  getBoundingClientRect() {
    return { width: range.at!.text() };
  },
};

describe("a kill feed line's fit", () => {
  const fit = (r: FeedRow) => {
    hud.fitFeed(r as unknown as HTMLElement);
    return r;
  };
  const cut = (r: FeedRow) => r.names.map((n) => n.text() > n.box() + 1e-9);
  it("shrinks a long line's names until each is whole, to the fraction of a pixel", () => {
    // cS80QJnNJBb1P8 + U6JNmpCBcJX, a 115 px gun, ftMAtsexBOFIBN3, in a 490 px line: 335.625 px for names of 337.64.
    const r = fit(new FeedRow(335.625, [117.90625, 101.484375, 118.25]));
    expect(Number(r.vars.get("--fit"))).toBeLessThan(1);
    expect(r.font()).toBeGreaterThan(11);
    expect(cut(r)).toEqual([false, false, false]);
    expect(r.classes.has("cut")).toBe(false);
  });
  it("past the 11 px floor keeps the line's own size and cuts the longest name first, the shorter whole", () => {
    const r = fit(new FeedRow(200, [210.734375, 40, 60]));
    expect([r.font(), r.classes.has("cut"), ...cut(r)]).toEqual([15, true, true, false, false]);
    expect(r.names[0].box()).toBeCloseTo(100, 1);
    // Three long names: the shortest kept whole while the others keep three letters' room (45 px), they share the rest.
    const all = fit(new FeedRow(200, [117.90625, 101.484375, 118.25]));
    expect([all.font(), ...all.names.map((n) => Math.round(n.box()))]).toEqual([15, 49, 101, 49]);
    // In less room than that they share it alike.
    const tight = fit(new FeedRow(150, [117.90625, 101.484375, 118.25]));
    expect(tight.names.map((n) => Math.round(n.box()))).toEqual([50, 50, 50]);
    // Of two long names alike, the one kept whole stays whole: the cap is for the names past it in width order.
    const twin = fit(new FeedRow(200, [80, 80, 120]));
    expect([twin.font(), ...twin.names.map((n) => Math.round(n.box()))]).toEqual([15, 80, 60, 60]);
    // A short name is never under the cap, however wide its letters.
    const wide = new FeedRow(200, [118, 70, 118]);
    Object.assign(wide.names[1]!.style, { flexShrink: "0" });
    fit(wide);
    expect([wide.names[1]!.style.maxWidth, ...wide.names.map((n) => Math.round(n.box()))]).toEqual(["", 65, 70, 65]);
  });
  it("draws a name past its cap whole at full size when the line has room, its partners unshrunk", () => {
    // WWWWWWWWWWWWWWWW is 210.73 px at 15 px, past 14em (210 px), beside Bo and Ivy.
    const r = fit(new FeedRow(300, [210.734375, 17.5, 19.5]));
    expect([r.vars.has("--fit"), r.classes.has("cut"), ...cut(r)]).toEqual([false, false, false, false, false]);
  });
  it("leaves a line not drawn as it was, and fits it again once drawn in less room", () => {
    const r = new FeedRow(335.625, [117.90625, 101.484375, 118.25], false);
    r.vars.set("--fit", "0.9");
    fit(r);
    expect(r.vars.get("--fit")).toBe("0.9");
    r.shown = true;
    Object.assign(r, { room: 300 });
    fit(r);
    expect([Number(r.vars.get("--fit")) < 0.9, ...cut(r)]).toEqual([true, false, false, false]);
  });
});
