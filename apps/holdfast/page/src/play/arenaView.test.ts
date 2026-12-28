import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arenaView } from "./arenaView.ts";
import { drawDock, framed, onFrame } from "./dockDrawing.ts";

// The dock itself takes a while, and this looks at what moves on it.
vi.mock("./dockDrawing.ts", async (real) => ({ ...(await real<typeof import("./dockDrawing.ts")>()), drawDock: vi.fn() }));

/** What the drawing draws with, and what it wrote. */
function pen() {
  const texts: string[] = [],
    seen = { cleared: 0, texts, dots: [] as number[][] };
  const g = new Proxy({} as Record<string, unknown>, {
    get: (own, what: string) =>
      own[what] ??
      ((...given: unknown[]) => {
        if (what === "clearRect") [seen.cleared, seen.texts] = [seen.cleared + 1, []];
        if (what === "fillText") seen.texts.push(String(given[0]));
        if (what === "arc" && given[2] === 2) seen.dots.push(given.slice(0, 2) as number[]);
      }),
  });
  return { g, seen };
}
interface Runner {
  seat: number;
  name: string;
  alive: boolean;
  left: number;
  hurt: number;
  kills: number;
  yaw: number;
  trail: { time: number; at: { x: number; y: number; z: number } }[];
}
/** Stands in for the session's match: this test says who is in it, and `ms` is its clock. */
const session = vi.hoisted(() => ({
  ms: 0,
  isRead: true,
  now: () => session.ms,
  fighters: new Map<number, Runner>(),
  round: { starts: 0, ends: 0 },
  here: () => [...session.fighters.values()],
  follow: () => () => {},
}));
vi.mock("../../../src/game.ts", async (real) => ({
  ...(await real<typeof import("../../../src/game.ts")>()),
  Match: class {
    constructor() {
      return session as object;
    }
  },
}));
vi.mock("@flyby/sdk", async (real) => ({ ...(await real<typeof import("@flyby/sdk")>()), openFlyby: async () => ({}) }));

class Part {
  style: Record<string, string> = {};
  children: Part[] = [];
  classList = { add() {}, toggle() {} };
  textContent = "";
  width = 0;
  height = 0;
  box = { width: 0, height: 0 };
  pen = pen();
  getContext = () => this.pen.g;
  setAttribute() {}
  append(...all: Part[]) {
    this.children.push(...all);
  }
  replaceChildren(...all: Part[]) {
    this.children = all;
  }
  getBoundingClientRect = () => this.box;
}

/** Two who stand `apart` centimetres from each other, one of them out in the third scene. */
const NAMES = ["2", "3"].map((last) => "1".repeat(31) + last);
const match = (apart: number[]) => ({
  on: "2026-12-27",
  names: NAMES,
  ends: 60_000,
  shots: [],
  scenes: apart.map((x, i) => ({ time: i * 200, kills: [1, 0], places: [[0, 0, 0, 0], x < 0 ? null : [x, 0, 0, 0]] })),
});

describe("the match on the start page", () => {
  let next: ((t: number) => void) | undefined, resized: () => void, calm: { matches: boolean }, now: number;
  const stage = () => Object.assign(new Part(), { box: { width: 500.4, height: 400 } });
  const opened = async (recorded: object, on = stage()) => {
    vi.stubGlobal("fetch", async () => ({ json: async () => ({ ...recorded, app: "1".repeat(32), bots: [] }) }));
    const list = new Part(),
      view = arenaView(on as unknown as HTMLElement, list as unknown as HTMLElement);
    await new Promise((done) => setTimeout(done, 0));
    return { view, on, list, drawn: on.children[1]!.pen.seen };
  };
  /** The next picture, so much later. */
  const picture = (ms = 16) => next?.((now += ms));

  beforeEach(() => {
    now = 1000;
    calm = { matches: false };
    vi.stubGlobal("document", { createElement: () => new Part() });
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal("matchMedia", () => calm);
    vi.stubGlobal("requestAnimationFrame", (f: typeof next) => ((next = f), 1));
    vi.stubGlobal("cancelAnimationFrame", () => (next = undefined));
    vi.stubGlobal("ResizeObserver", class {
      constructor(f: () => void) {
        resized = f;
      }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is never wider than its stage, at any width of the window and on any screen", async () => {
    const { on } = await opened(match([5000, 5000]));
    for (const scale of [1, 1.25, 1.5, 2]) {
      vi.stubGlobal("devicePixelRatio", scale);
      for (let w = 761; w <= 1100; w++) {
        on.box = { width: w - Math.max(24, 0.044 * w) - 372, height: 500.5 };
        resized();
        picture();
        for (const canvas of on.children) {
          expect(Number.parseFloat(canvas.style.width)).toBeLessThanOrEqual(on.box.width);
          expect(Number.parseFloat(canvas.style.height)).toBeLessThanOrEqual(on.box.height);
          expect(canvas.width / scale).toBeGreaterThan(on.box.width - 1);
        }
      }
    }
  });

  it("is drawn with every picture, and for whoever wants less motion once a second", async () => {
    const { drawn, view, on } = await opened(match(Array.from({ length: 40 }, (_, i) => 3000 + i * 100)));
    for (let i = 0; i < 60; i++) picture();
    expect(drawn.cleared).toBe(60);
    calm.matches = true;
    for (let i = 0; i < 200; i++) picture();
    expect(drawn.cleared).toBe(63);
    // A new size clears it: the same moment is drawn again, also with nothing due.
    const at = drawn.dots.at(-1)!,
      before = drawn.cleared;
    for (let i = 0; i < 5; i++) {
      on.box = { width: 500.4, height: 401 + (i % 2) };
      resized();
      picture();
    }
    expect(drawn.cleared).toBe(before + 5);
    expect(Math.abs(drawn.dots.at(-1)![0]! - at[0]!)).toBeLessThan(0.01);
    view.stop();
    expect(next).toBeUndefined();
  });

  it("keeps the number of somebody beside a better one hidden until they are well apart, but not after they were out", async () => {
    const frame = framed(500.4, 400), pixels = (x: number) => onFrame(frame, [x / 100, 0, 0])[0] - onFrame(frame, [0, 0, 0])[0];
    // Too far apart to be hidden, and not far enough to be shown again.
    const apart = Math.round((100 * 16) / pixels(100));
    expect(apart).toBeGreaterThan(0);
    const { drawn } = await opened(match([10, 10, apart, apart, -1, apart, apart, apart]));
    const at = (ms: number) => {
      while (now < 1000 + ms) picture();
      return drawn.texts;
    };
    expect(at(150)).toEqual(["1"]);
    expect(at(500)).toEqual(["1"]);
    expect(at(900)).toEqual(["1"]);
    expect(at(1300)).toEqual(["1", "2"]);
  });

  /** The page with a match of two on, of whom the first one sprints. `until` goes on to so many seconds from its start, with a
   * look every so many milliseconds; `news` is how much too early or late the session's clock is at a time. */
  const live = async (news: (t: number) => number = () => 0) => {
    let look = () => {};
    vi.stubGlobal("setInterval", (f: () => void) => ((look = f), 1));
    vi.stubGlobal("clearInterval", () => {});
    const start = now;
    session.ms = now;
    session.round = { starts: 0, ends: now + 15_000 };
    session.fighters = new Map(
      NAMES.map((name, seat) => [seat, { seat, name, alive: true, left: 100, hurt: 0, kills: 1 - seat, yaw: 0, trail: [{ time: 0, at: { x: 0, y: 0, z: 0 } }] }]),
    );
    const page = await opened(match([5000, 5000]));
    page.view.watch({ name: "eu", site: "", gateway: "" });
    await new Promise((done) => setTimeout(done, 0));
    const [title, clock] = page.list.children[0]!.children as [Part, Part];
    let looked = now;
    const until = (seconds: number, every = 200, isSeen = true) => {
      while (now < start + seconds * 1000) {
        now += 16;
        session.ms = now + news(now);
        const trail = session.fighters.get(0)?.trail;
        trail?.push({ time: now, at: { x: ((now - start) / 1000) * 580, y: 0, z: 0 } });
        if (trail && trail.length > 60) trail.shift();
        if (now - looked >= every) {
          looked = now;
          look();
        }
        if (isSeen) next?.(now);
      }
    };
    const rows = () => page.list.children[1]!.children.map((row) => Number(row.children[2]!.textContent));
    /** How far the first one goes with each picture. */
    const steps = () => page.drawn.dots.slice(1).map(([x], i) => x! - page.drawn.dots[i]![0]!);
    return { ...page, start, title, clock, until, rows, steps };
  };

  it("shows a live match ten seconds late, with the names, the kills and the clock of that moment", async () => {
    const { view, start, title, clock, until, rows } = await live();
    until(9);
    expect(title.textContent).toMatch(/^Recorded/);
    until(11);
    expect([title.textContent, clock.textContent, rows()]).toEqual(["Live, 10 s behind", "0:14", [1, 0]]);
    // The second one gets ahead, the round is over, and they go: none of it before it is shown.
    until(13);
    session.fighters.get(1)!.kills = 2;
    until(15);
    session.round = { starts: start + 23_000, ends: start + 203_000 };
    until(16);
    for (const f of session.fighters.values()) f.kills = 0;
    until(18);
    session.fighters.delete(1);
    until(22.5);
    expect(rows()).toEqual([1, 0]);
    until(24.5);
    expect([clock.textContent, rows()]).toEqual(["0:01", [2, 1]]);
    until(25.5);
    expect(clock.textContent).toBe("3:08");
    until(27.5);
    expect(rows()).toEqual([0, 0]);
    until(29);
    expect(rows()).toEqual([0]);
    // Nobody is there: the recording again.
    session.fighters.clear();
    until(40);
    expect(title.textContent).toMatch(/^Recorded/);
    view.stop();
  });

  it("runs evenly through news that comes early and late, and after a time in a tab that nobody saw", async () => {
    const { title, until, steps, drawn } = await live((t) => [0, 9, -6, 4][Math.floor(t / 48) % 4]!);
    session.fighters.delete(1);
    const even = () => {
      const all = steps(),
        mean = all.reduce((sum, one) => sum + one, 0) / all.length;
      expect(Math.min(...all) / mean).toBeGreaterThan(0.9);
      expect(Math.max(...all) / mean).toBeLessThan(1.1);
    };
    until(12);
    drawn.dots.length = 0;
    until(18);
    even();
    // Its timers go once a second there.
    until(40, 1000, false);
    until(40.5);
    drawn.dots.length = 0;
    until(49);
    even();
    // And once a minute: the recording is there until there is enough to show again.
    until(170, 60_000, false);
    until(171);
    expect(title.textContent).toMatch(/^Recorded/);
    until(182);
    expect(title.textContent).toBe("Live, 10 s behind");
  });

  it("is drawn anew for another screen, and not twice as it opens", async () => {
    vi.mocked(drawDock).mockClear();
    const { on } = await opened(match([5000, 5000]));
    resized();
    picture();
    expect(drawDock).toHaveBeenCalledTimes(1);
    vi.stubGlobal("devicePixelRatio", 2);
    picture();
    expect([on.children[1]!.width, on.children[1]!.style.width]).toEqual([1000, "500px"]);
    expect(drawDock).toHaveBeenCalledTimes(2);
  });
});
