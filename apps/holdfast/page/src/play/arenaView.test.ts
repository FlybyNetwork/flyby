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
  names: NAMES,
  ends: 60_000,
  shots: [],
  scenes: apart.map((x, i) => ({ time: i * 200, kills: [1, 0], places: [[0, 0, 0, 0], x < 0 ? null : [x, 0, 0, 0]] })),
});

describe("the match on the start page", () => {
  let next: ((t: number) => void) | undefined, resized: () => void, seen: (isIn: boolean) => void, calm: { matches: boolean }, now: number;
  const stage = () => Object.assign(new Part(), { box: { width: 500.4, height: 400 } });
  const opened = async (recorded: object, on = stage()) => {
    vi.stubGlobal("fetch", async () => ({ json: async () => recorded }));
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
    vi.stubGlobal("IntersectionObserver", class {
      constructor(f: (all: { isIntersecting: boolean }[]) => void) {
        seen = (isIntersecting) => f([{ isIntersecting }]);
      }
      observe() {
        seen(true);
      }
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

  it("plays over and over, and nobody is seen as it starts anew", async () => {
    const { on, list, drawn } = await opened(match([0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100])),
      [head, rows] = list.children as [Part, Part],
      canvas = on.children[1]!;
    expect(head.children[0]!.textContent).toBe("A recorded match");
    // It is 2.2 seconds long.
    const all = Array.from({ length: 300 }, () => {
      picture();
      expect([rows.style.opacity, head.children[1]!.style.opacity]).toEqual([canvas.style.opacity, canvas.style.opacity]);
      return { x: drawn.dots.at(-1)![0]!, seen: Number(canvas.style.opacity) };
    });
    const hops = all.slice(1).flatMap(({ x, seen }, i) => (x < all[i]!.x ? [Math.max(seen, all[i]!.seen)] : []));
    expect(hops.length).toBe(2);
    expect(Math.max(...hops)).toBeLessThan(0.05);
    expect(Math.max(...all.map(({ seen }) => seen))).toBe(1);
    all.slice(1).forEach(({ seen }, i) => expect(Math.abs(seen - all[i]!.seen)).toBeLessThan(0.05));
  });

  it("is not drawn while it is scrolled away", async () => {
    const { drawn } = await opened(match([0, 100, 200]));
    picture();
    seen(false);
    for (let i = 0; i < 5; i++) picture();
    expect([drawn.cleared, next]).toEqual([1, undefined]);
    seen(true);
    picture();
    expect(drawn.cleared).toBe(2);
  });

  it("shows no list if the recording does not come", async () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new Error()));
    const list = new Part();
    arenaView(stage() as unknown as HTMLElement, list as unknown as HTMLElement);
    await new Promise((done) => setTimeout(done, 0));
    picture();
    expect(list.children).toEqual([]);
  });

  it("is drawn anew for another screen, and not twice as it opens", async () => {
    vi.mocked(drawDock).mockClear();
    const { on } = await opened(match([5000, 5000]));
    resized();
    picture();
    expect(drawDock).toHaveBeenCalledTimes(1);
    vi.stubGlobal("devicePixelRatio", 3);
    picture();
    expect([on.children[1]!.width, on.children[1]!.style.width]).toEqual([1000, "500px"]);
    expect(drawDock).toHaveBeenCalledTimes(2);
  });
});
