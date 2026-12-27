import { describe, expect, it } from "vitest";
import {
  groupFetched,
  groupOf,
  loadHidden,
  loadOpen,
  loadPhase,
  loadReport,
  loadVisibility,
  visitKind,
  type Fetched,
  type Span,
} from "./loadTimes.ts";

const O = "https://example.test";
const file = (path: string, wire: number, body: number, from = 0, to = 100): Fetched => ({
  name: O + path,
  startTime: from,
  responseEnd: to,
  transferSize: wire,
  encodedBodySize: body,
  decodedBodySize: body,
});

describe("groupOf", () => {
  it("names what each file is for", () => {
    expect(groupOf("/packs/body-7f850b80af7355e1.hfp")).toBe("packs");
    expect(groupOf("/assets/holdfast_sim-1a2b3c4d.wasm")).toBe("rules");
    expect(groupOf("/world/play.bin")).toBe("world");
    expect(groupOf("/terrain/sun.bin")).toBe("world");
    expect(groupOf("/textures/holes.webp")).toBe("textures");
    expect(groupOf("/audio/guns/g17/shot-1.ogg")).toBe("sounds");
    expect(groupOf("/models/g17.glb")).toBe("models");
    expect(groupOf("/assets/index-abcd1234.js")).toBe("code");
    expect(groupOf("/credits.json")).toBe("other");
  });
});

describe("groupFetched and visitKind", () => {
  const first = [
    file("/packs/body.hfp", 21e6, 21e6, 50, 3000),
    file("/packs/arms.hfp", 5e6, 5e6, 40, 900),
    file("/world/play.bin", 2e6, 6e6, 10, 400),
    file("https://other.test/x.js", 9e6, 9e6),
  ];
  it("adds each group's files, bytes and span, this origin only, largest on the wire first", () => {
    const g = groupFetched(first, O);
    expect(g.map((x) => x.group)).toEqual(["packs", "world"]);
    expect(g[0]).toEqual({ group: "packs", files: 2, wire: 26e6, body: 26e6, from: 40, to: 3000 });
  });
  it("tells a first visit from a repeat by the share fetched over the network", () => {
    expect(visitKind(groupFetched(first, O))).toBe("first");
    expect(visitKind(groupFetched([file("/packs/body.hfp", 300, 21e6), file("/world/play.bin", 0, 6e6)], O))).toBe(
      "repeat",
    );
    expect(visitKind([])).toBe("repeat");
  });
});

describe("loadReport", () => {
  const phases: Span[] = [
    { name: "page", from: 0, to: 800 },
    { name: "graphics", from: 800, to: 1150 },
  ];
  it("reports phases, files and the pieces beside them, each line short", () => {
    const beside: Span[] = [
      { name: "body download", from: 60, to: 3000 },
      { name: "body inflate", from: 3000, to: 3200 },
      { name: "rules fetch and compile", from: 900, to: 1000 },
    ];
    const r = loadReport([file("/packs/body.hfp", 21e6, 21e6, 60, 3000)], O, "played", {
      phases,
      beside,
      hidden: [],
      hiddenFrom: NaN,
    });
    expect(r.visit).toBe("first");
    expect(r.totalMs).toBe(1150);
    expect(r.lines).toEqual([
      "load first visit: 1.1 s to play, 21.0 MB over the wire; tab shown throughout",
      "load phases, ms: page 800, graphics 350",
      "load files packs: 1, 21.0 MB over the wire, 21.0 MB unpacked, 60 to 3000 ms",
      "load body: 60 to 3200 ms; download 2940, inflate 200",
      "load rules: 900 to 1000 ms; fetch and compile 100",
    ]);
    for (const line of r.lines) expect(line.length).toBeLessThan(300);
  });

  it("says how long the tab was hidden within the load, one still hidden counted to its end, and how the load ended", () => {
    const hidden: Span[] = [{ name: "hidden", from: 100, to: 300 }];
    const r = loadReport([], O, "failed", { phases, beside: [], hidden, hiddenFrom: 1000 });
    expect(r.hiddenMs).toBe(350);
    expect(r.end).toBe("failed");
    expect(r.lines[0]).toBe("load repeat visit: 1.1 s then failed, 0.0 MB over the wire; tab hidden 0.3 s of it");
    expect(loadReport([], O, "failed", { phases, beside: [], hidden: [], hiddenFrom: NaN }).lines[0]).toMatch(
      /shown throughout/,
    );
  });
});

describe("loadHidden", () => {
  it("keeps each hidden stretch, and one still open at the report", () => {
    loadPhase("page", 0);
    loadHidden(true, 100);
    loadHidden(true, 150);
    loadHidden(false, 400);
    loadHidden(true, 900);
    expect(loadOpen()).toBe(true);
    loadPhase("", 1000);
    expect(loadOpen()).toBe(false);
    expect(loadReport([], O).hiddenMs).toBe(400);
  });
});

describe("loadVisibility", () => {
  it("counts the tab hidden from the page's start by the browser's record, in place of what was heard", () => {
    loadPhase("page", 0);
    loadHidden(true, 600);
    // Hidden from the start, shown at 700 (before boot heard anything), hidden again at 900 until the end at 1000.
    loadVisibility([
      { name: "visible", startTime: 700 },
      { name: "hidden", startTime: 0 },
      { name: "hidden", startTime: 900 },
    ]);
    loadPhase("", 1000);
    expect(loadReport([], O).hiddenMs).toBe(800);
    loadPhase("page", 0);
    loadVisibility([{ name: "visible", startTime: 0 }]);
    loadPhase("", 1000);
    expect(loadReport([], O).hiddenMs).toBe(0);
  });
});
