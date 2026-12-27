import { sourceText } from "../sourceText.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXPECT, LoadProgress, partsText, progressBar, progressText } from "./loadProgress.ts";

const PHASES = [
  { name: "graphics", ms: 1000 },
  { name: "town", ms: 1000 },
  { name: "soldier and guns", ms: 1000 },
  { name: "shaders", ms: 1000 },
];
const make = (bytes = 10e6) => new LoadProgress(PHASES, "soldier and guns", bytes);

describe("LoadProgress", () => {
  it("counts time left from the phases still to come and the one under way", () => {
    const p = make(0);
    p.phase("graphics", 0);
    expect(p.left(0)).toBe(4000);
    expect(p.left(500)).toBe(3500);
    // A phase past its expected time still has a tenth of it left, not none.
    expect(p.left(5000)).toBe(3100);
    p.phase("shaders", 5000);
    expect(p.left(5200)).toBe(800);
  });

  it("takes a counted phase's time left from its rate so far", () => {
    const p = make(0);
    p.phase("shaders", 0);
    p.phase("shaders", 400, 0.5);
    expect(p.left(400)).toBe(400);
  });

  it("waits on the packs before the phase that needs them, at the rate they arrive", () => {
    const p = make(0);
    p.phase("graphics", 0);
    p.bytes(0, 10e6, NaN, 0);
    p.bytes(1e6, 10e6, 0, 1000);
    p.phase("town", 1000);
    // 9 MB more at 1 MB a second: longer than the 1000 ms of town before the soldier, so the download sets the wait.
    expect(p.left(1000)).toBe(9000 + 2000);
    p.bytes(10e6, 10e6, 0, 1000);
    expect(p.left(1000)).toBe(1000 + 2000);
  });

  it("guesses the packs' size and rate before any arrive, and forgets them once the soldier is in", () => {
    const p = make(8e6);
    p.phase("graphics", 0);
    expect(p.left(0)).toBe(2000 + 2000);
    p.phase("shaders", 100);
    expect(p.left(100)).toBe(1000);
  });

  it("never goes back, stays under 100% until finished, and ignores a phase already passed", () => {
    const p = make(0);
    p.phase("town", 0);
    const a = p.view(900).fraction;
    // The packs turn out slow: time left grows, the share holds.
    p.bytes(1e3, 100e6, 900, 900);
    const b = p.view(1000).fraction;
    expect(b).toBeGreaterThanOrEqual(a);
    p.phase("graphics", 1100);
    expect(p.left(1100)).toBeGreaterThan(2000);
    p.bytes(100e6, 100e6, 900, 1100);
    p.phase("shaders", 1200);
    expect(p.view(1e6).fraction).toBe(0.99);
    p.finish();
    expect(p.view(1e6)).toEqual({ fraction: 1, left: 0 });
    expect(p.left(1e6)).toBe(0);
  });

  it("rises steadily through phases that run to time", () => {
    let last = 0;
    const q = make(0);
    for (let t = 0; t <= 3900; t += 100) {
      q.phase(PHASES[Math.floor(t / 1000)].name, Math.floor(t / 1000) * 1000);
      const f = q.view(t).fraction;
      expect(f).toBeGreaterThanOrEqual(last);
      expect(Math.abs(f - t / 4000)).toBeLessThan(0.05);
      last = f;
    }
  });
  it("lets the time left shown rise only a little at a time, and always as the share implies", () => {
    const p = make(0);
    p.phase("graphics", 0);
    let was = p.view(1000);
    // The packs turn out to be 1 GB at 1 MB a second: the estimate jumps by minutes.
    p.bytes(1e6, 1e9, 0, 1000);
    for (let t = 1250; t <= 6000; t += 250) {
      p.bytes(t * 1000, 1e9, 0, t);
      const v = p.view(t);
      expect(v.left).toBeLessThanOrEqual(was.left + 0.2 * 250 + 1e-6);
      expect(v.fraction).toBeGreaterThanOrEqual(was.fraction);
      expect(v.left).toBeCloseTo((t * (1 - v.fraction)) / v.fraction, 6);
      was = v;
    }
  });
});

describe("LoadProgress, held and passed", () => {
  it("takes no account of a phase already passed", () => {
    const p = make(0);
    p.phase("shaders", 0);
    p.phase("graphics", 100);
    expect(p.left(100)).toBe(900);
  });

  it("keeps the time left still too while no pack bytes come", () => {
    const p = make();
    p.phase("graphics", 0);
    p.bytes(0, 10e6, NaN, 0);
    p.bytes(1e6, 10e6, 0, 1000);
    for (let t = 1000; t <= 4000; t += 250) p.view(t);
    const { left } = p.view(4250);
    for (let t = 4500; t <= 20000; t += 250) expect(p.view(t).left).toBe(left);
  });
  it("does not jump the time left up when the bytes come again", () => {
    const p = make();
    p.phase("graphics", 0);
    p.bytes(0, 10e6, NaN, 0);
    p.bytes(1e6, 10e6, 0, 1000);
    let was = NaN;
    for (let t = 1000; t <= 20000; t += 250) was = p.view(t).left;
    p.bytes(1.1e6, 10e6, 0, 20100);
    expect(p.view(20250).left).toBeLessThanOrEqual(was + 0.2 * 250 + 1e-6);
  });
  it("says a download has stalled and will be asked for again while bytes are still to come, and not before any is known of", () => {
    const p = new LoadProgress([{ name: "a", ms: 1000 }], "a", 40e6);
    expect(p.downloading).toBe(false);
    p.bytes(5e6, 30e6, 0, 0);
    expect([p.downloading, progressText(0.66, 0, 12_300, p.downloading)]).toEqual([
      true,
      "66% · download stalled for 12 s, will try again",
    ]);
    p.bytes(30e6, 30e6, 0, 10);
    expect([p.downloading, progressText(0.66, 0, 12_300, p.downloading)]).toEqual([
      false,
      "66% · nothing new for 12 s: a long step, or a stalled connection",
    ]);
  });
  it("does not count the time stalled as time spent when the bytes come again", () => {
    const p = make(40e6);
    p.phase("graphics", 0);
    p.bytes(0, 40e6, NaN, 0);
    let was = 0;
    for (let t = 250; t <= 8000; t += 250) {
      p.bytes(t * 2000, 40e6, 0, t);
      was = p.view(t).fraction;
      if (t === 2000) p.phase("soldier and guns", t);
    }
    for (let t = 8250; t <= 600_000; t += 250) was = p.view(t).fraction;
    for (let t = 600_250; t <= 602_000; t += 250) {
      p.bytes(16e6 + (t - 600_000) * 2000, 40e6, 0, t);
      const { fraction } = p.view(t);
      expect(fraction - was, `${t}`).toBeLessThan(0.05);
      was = fraction;
    }
    expect(was).toBeLessThan(0.6);
  });
  it("says how long nothing has come while nothing does, and not of a page held up past the bytes it had yet to hear", () => {
    const p = make();
    p.phase("graphics", 0);
    p.bytes(0, 10e6, NaN, 0);
    p.bytes(1e6, 10e6, 0, 1000);
    const line = (t: number) => {
      const v = p.view(t);
      return progressText(v.fraction, v.left, v.quiet);
    };
    expect(line(1250)).toMatch(/^\d+% · about \d+ s left$/);
    expect(line(9000)).not.toContain("nothing new");
    p.bytes(2e6, 10e6, 0, 9001);
    for (let t = 9250; t <= 12_250; t += 250) expect(line(t)).not.toContain("nothing new");
    for (let t = 12_500; t <= 20_000; t += 250)
      expect(line(t)).toMatch(
        new RegExp(
          `^\\d+% · nothing new for ${Math.floor((t - 9001) / 1000)} s: a long step, or a stalled connection$`,
        ),
      );
    p.bytes(3e6, 10e6, 0, 20_100);
    expect(line(20_250)).toMatch(/^\d+% · about \d+ s left$/);
    for (let t = 20_500; t <= 30_000; t += 250) p.view(t);
    p.finish();
    expect(line(30_250)).toBe("100%");
  });
  it("tells a wait on any file: the pack index, another file with the packs all in, and one after the packs' phase", () => {
    const waits: [string, (p: LoadProgress) => void][] = [
      ["the index never answers", (p) => p.phase("graphics", 0)],
      [
        "the packs are in, the town hangs",
        (p) => {
          p.bytes(10e6, 10e6, 0, 0);
          p.phase("town", 0);
        },
      ],
      [
        "a file after the packs hangs",
        (p) => {
          p.bytes(10e6, 10e6, 0, 0);
          p.phase("shaders", 0);
        },
      ],
    ];
    for (const [name, begin] of waits) {
      const p = make();
      begin(p);
      for (let t = 0; t <= 3000; t += 250) expect(p.view(t).quiet, name).toBeUndefined();
      const { fraction, left } = p.view(3250);
      for (let t = 3500; t <= 120_000; t += 250) expect(p.view(t), name).toEqual({ fraction, left, quiet: t });
    }
  });
  it("takes a step under way as news: a new phase, more of a counted one, or the packs' size", () => {
    const p = make();
    p.phase("graphics", 0);
    const quiet = (from: number, to: number) => {
      let q: number | undefined;
      for (let t = from; t <= to; t += 250) q = p.view(t).quiet;
      return q;
    };
    expect(quiet(0, 4000)).toBe(4000);
    p.bytes(0, 12e6, NaN, 4100);
    expect(quiet(4250, 7000)).toBeUndefined();
    p.phase("town", 7000, 0.2);
    expect(quiet(7250, 9750)).toBeUndefined();
    p.phase("town", 9900, 0.4);
    expect(quiet(10_000, 12_750)).toBeUndefined();
    // The same count said again is no news.
    p.phase("town", 12_800, 0.4);
    expect(quiet(13_000, 14_000)).toBe(4100);
  });
  it("holds the share still while no pack bytes have come for 3 s, and climbs again when they do", () => {
    const feed = (p: LoadProgress) => {
      p.phase("graphics", 0);
      p.bytes(0, 10e6, NaN, 0);
      p.bytes(1e6, 10e6, 0, 1000);
    };
    const p = make(),
      q = make();
    feed(p);
    feed(q);
    for (let t = 1000; t <= 3750; t += 250) {
      p.view(t);
      q.view(t);
    }
    const was = p.view(4000).fraction,
      still = p.view(4250).fraction;
    expect(still).toBeGreaterThan(was - 1e-12);
    for (let t = 4500; t <= 8000; t += 250) expect(p.view(t).fraction).toBe(still);
    // The same load with its bytes still coming keeps climbing.
    q.view(4000);
    q.bytes(2e6, 10e6, 0, 4100);
    for (let t = 4250; t <= 8000; t += 250) q.view(t);
    expect(q.view(8000).fraction).toBeGreaterThan(still);
    p.bytes(2e6, 10e6, 0, 8100);
    expect(p.view(8250).fraction).toBeGreaterThan(still);
  });
});

describe("the lobby's bar", () => {
  it("after a long lobby, times the packs still to come from the new bar's start, not the page's first byte", () => {
    // 40 MB came in the first 4 s; the door waited a minute; the bar after it starts at 64 s with 10 MB more to fetch.
    const p = new LoadProgress([{ name: "soldier and guns", ms: 0 }], "soldier and guns", 0, 64_000);
    p.phase("soldier and guns", 64_000);
    p.bytes(40e6, 50e6, 0, 64_000);
    p.bytes(45e6, 50e6, 0, 65_000);
    // 5 MB in its first second: 5 MB left is about 1 s, not the 13 s that 45 MB over 65 s would say.
    expect(p.left(65_000)).toBeCloseTo(1000, -1);
  });
  const lobby = () =>
    new LoadProgress(
      [
        { name: "land", ms: 1000 },
        { name: "ready", ms: 0 },
      ],
      "ready",
      40e6,
      0,
    );
  it("follows the packs' bytes as they arrive, and is never full before they are all in", () => {
    const p = lobby();
    p.phase("land", 0);
    p.bytes(10e6, 40e6, 0, 1000);
    p.phase("ready", 1000);
    // 10 MB in 1 s: 30 MB left is 3 s more, so a quarter done.
    expect(p.view(1000).fraction).toBeCloseTo(0.25, 2);
    p.bytes(30e6, 40e6, 0, 2000);
    const later = p.view(2000);
    expect(later.fraction).toBeGreaterThan(0.6);
    expect(later.fraction).toBeLessThan(0.99);
    p.bytes(40e6, 40e6, 0, 2400);
    expect(p.view(2400).fraction).toBe(0.99);
    p.finish();
    expect(p.view(2500)).toEqual({ fraction: 1, left: 0 });
  });
  it("names each part by the bytes that came, the packs against their size", () => {
    const g = (group: string, body: number) => ({ group, files: 1, wire: body, body, from: 0, to: 1 });
    expect(
      partsText([g("code", 2.3e6), g("textures", 7.6e6), g("packs", 26.5e6), g("rules", 0)], {
        got: 12.4e6,
        total: 26.6e6,
      }),
    ).toBe("soldier and guns 12.4 MB of 26.6 MB · textures 7.6 MB · code 2.3 MB");
    expect(partsText([], { got: 26.6e6, total: 26.6e6 })).toBe("soldier and guns 26.6 MB");
    expect(partsText([g("code", 0.5e6), g("other", 49e3), g("rules", 900)], { got: 0, total: 0 })).toBe("code 0.5 MB");
  });
});

describe("the bar on the page", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const bar = () => {
    vi.useFakeTimers();
    const doc = {
      hidden: false,
      createElement: () => ({
        style: {},
        textContent: "",
        kids: [] as unknown[],
        append(...k: unknown[]) {
          this.kids.push(...k);
        },
      }),
    };
    vi.stubGlobal("document", doc);
    let t = 0;
    const p = new LoadProgress(
      [
        { name: "land", ms: 1000 },
        { name: "ready", ms: 0 },
      ],
      "ready",
      40e6,
      0,
    );
    p.phase("land", 0);
    p.bytes(0, 30e6, NaN, 0);
    const b = progressBar(
        p,
        () => t,
        () => "soldier and guns 1.0 MB",
      ),
      [, line, parts] = (b.el as unknown as { kids: { textContent: string }[] }).kids;
    return {
      doc,
      p,
      b,
      line,
      parts,
      run: (ms: number) => {
        for (const end = t + ms; t < end;) {
          t += 250;
          vi.advanceTimersByTime(250);
        }
      },
      skip: (ms: number) => {
        t += ms;
        vi.advanceTimersByTime(250);
      },
    };
  };
  it("says nothing of a stall while bytes it does not count arrive", () => {
    const { p, line, run } = bar();
    for (let t = 2000; t <= 12_000; t += 2000) {
      run(2000);
      p.news(t);
      expect(line.textContent).not.toMatch(/nothing new|stalled/);
    }
    run(4000);
    expect(line.textContent).toContain("download stalled");
    expect(sourceText(new URL("../game.ts", import.meta.url))).toContain(
      "onArrival(() => progress.news(performance.now()));",
    );
  });
  it("says nothing of a stall for a hidden tab, nor as it is seen again", () => {
    const { doc, line, run, skip } = bar();
    run(1000);
    doc.hidden = true;
    for (let i = 0; i < 5; i++) {
      skip(60_000);
      expect(line.textContent).not.toMatch(/nothing new|stalled/);
    }
    skip(50_000);
    doc.hidden = false;
    run(2500);
    expect(line.textContent).not.toMatch(/nothing new|stalled/);
    run(3000);
    expect(line.textContent).toContain("download stalled");
  });
  it("lists the downloads until the load is done", () => {
    const { p, b, parts } = bar();
    expect(parts.textContent).toBe("soldier and guns 1.0 MB");
    p.finish();
    b.stop();
    expect(parts.textContent).toBe("");
  });
});

describe("the load as game.ts runs it", () => {
  const main = sourceText(new URL("../game.ts", import.meta.url));
  const play = sourceText(new URL("../play/playMode.ts", import.meta.url));

  it("expects each stage game.ts and playMode show, in the order they show them", () => {
    const shown = [...main.matchAll(/\bshown\("([^"]+)"\)/g)].map((m) => m[1]);
    const said = [...play.matchAll(/say\?\.\(["`]([^"`$]+?)(?: \$\{\w+\} of \$\{\w+\})?["`]\)/g)].map((m) => m[1]);
    expect(said).toEqual(["sounds"]);
    // What is built behind the door is told by the gate play waits at before it joins, which stands ahead of play in the file.
    const gate = ["shaders", "graphics check"];
    expect(main.indexOf('shown("shaders")')).toBeGreaterThan(main.indexOf("const prepare = async"));
    expect([...shown.filter((n) => !gate.includes(n) && n !== "match"), ...said, ...gate, "match"]).toEqual(
      EXPECT.map((p) => p.name),
    );
    expect([...shown, ...said].sort()).toEqual(EXPECT.map((p) => p.name).sort());
  });

  it("says on any page that play was built, in figures nothing can change", () => {
    expect(main).toContain("__holdfastPlayed = Object.freeze({ load, boot: ");
  });
  it("opens the load before the first graphics check, and starts the packs beside it, where the browser has WebGPU at all", () => {
    expect(main.indexOf('loadPhase("page", 0)')).toBeGreaterThan(0);
    expect(main.indexOf('loadPhase("page", 0)')).toBeLessThan(main.indexOf("await startGpu()"));
    expect(main).toContain("if (navigator.gpu) void packsReady()");
    expect(main.indexOf("void packsReady()")).toBeLessThan(main.indexOf("await startGpu()"));
    expect(main.match(/void packsReady\(\)/g)).toHaveLength(1);
    expect(main.indexOf("await packsReady()")).toBeGreaterThan(main.indexOf("void packsReady()"));
  });

  it("draws on the device made on the checked card, so a WebGPU failure keeps its reason, and reads its loss before the door says ready", () => {
    const made = main.indexOf("await startGpu()"),
      create = main.indexOf("await Engine.create(");
    expect(made).toBeGreaterThan(0);
    expect(create).toBeGreaterThan(made);
    expect(main.slice(create, main.indexOf(";", create))).toMatch(/started\.device\)$/);
    const lost = main.indexOf("started.lost()");
    expect(lost).toBeGreaterThan(create);
    expect(main.indexOf("door.ready()")).toBeGreaterThan(lost);
  });

  it("makes the land while the surfaces bake, and waits for them before the first material that wears one", () => {
    const [begun, land, waited, worn] = [
      "const baking = Promise.all(",
      "createHills(scene,",
      "await baking;",
      "surfaceMaterial(baked.",
    ].map((x) => main.indexOf(x));
    expect(begun).toBeGreaterThan(0);
    expect([land, waited, worn]).toEqual([land, waited, worn].sort((a, b) => a - b));
    expect(land).toBeGreaterThan(begun);
    expect(main.match(/await baking/g)).toHaveLength(1);
  });

  it("fetches what the match reads beside the world setup, once the packs are in", () => {
    const early = main.indexOf("packsReady().then(fetchMatchEarly");
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(main.indexOf('await shown("surfaces")'));
  });
});

describe("progressText", () => {
  it("gives whole percent and rounded time left", () => {
    expect(progressText(0.425, 6200)).toBe("42% · about 7 s left");
    expect(progressText(0.9, 800)).toBe("90% · a moment left");
    expect(progressText(0.1, 125_000)).toBe("10% · about 2 min left");
    expect(progressText(1, 0)).toBe("100%");
  });
});
