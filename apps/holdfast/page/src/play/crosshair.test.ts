import { describe, expect, it } from "vitest";
import { CROSSHAIR_PX, defaults, type HudSettings } from "../core/settings.ts";
import { crossCss, crossRects } from "./crosshair.ts";

const hud = (h: Partial<HudSettings> = {}): HudSettings => ({ ...defaults().hud, ...h });

describe("the crosshair as drawn", () => {
  it("at the defaults is four 7 by 2 px green lines, a 1 px dark edge, no dot", () => {
    expect(crossRects(hud())).toEqual([
      [-11, -1, 7, 2],
      [5, -1, 7, 2],
      [-1, -11, 2, 7],
      [-1, 5, 2, 7],
      [0, 0, 0, 0],
    ]);
    const css = crossCss("#hf-lines", hud());
    for (const [i, [l, t, w, h]] of [
      [-11, -1, 7, 2],
      [5, -1, 7, 2],
      [-1, -11, 2, 7],
      [-1, 5, 2, 7],
    ].entries()) {
      expect(css).toContain(
        `#hf-lines i:nth-child(${i + 1}){position:absolute;display:block;left:${l}px;top:${t}px;width:${w}px;height:${h}px;box-shadow:0 0 0 1px rgba(0,0,0,.55)}`,
      );
    }
    expect(css).toContain("#hf-lines{isolation:isolate}");
    expect(css).toContain("#hf-lines i{background:rgb(61,255,122)}");
    expect(css).not.toContain("::before");
    // A dot, a closed gap or a wide edge sinks the outlines under every part's colour.
    for (const p of [
      { crosshairDot: true },
      { crosshairGap: 0 },
      { crosshairOutlineWidth: 3, crosshairThickness: 1, crosshairGap: 2 },
    ])
      expect(crossCss("#x", hud(p))).toContain(
        '#x i::before{content:"";position:absolute;inset:0;z-index:-1;box-shadow:',
      );
    expect(css).toMatch(/#hf-lines i:nth-child\(5\)\{position:absolute;display:none;/);
  });

  it("reads the length, gap, thickness, dot, outline and colour from the settings; the opacity fades the whole crosshair at once", () => {
    const h = hud({
      crosshairLength: 10,
      crosshairGap: 2,
      crosshairThickness: 3,
      crosshairDot: true,
      crosshairOutlineWidth: 2,
      crosshair: [255, 230, 60],
      crosshairAlpha: 0.5,
    });
    expect(crossRects(h)).toEqual([
      [-12, -1, 10, 3],
      [3, -1, 10, 3],
      [-1, -12, 3, 10],
      [-1, 3, 3, 10],
      [-1, -1, 3, 3],
    ]);
    const css = crossCss(".x", h);
    expect(css).toContain(".x i:nth-child(5){position:absolute;display:block;left:-1px;top:-1px;width:3px;height:3px}");
    expect(css).toContain(".x{isolation:isolate;filter:opacity(0.5)}");
    expect(css).toContain(".x i{background:rgb(255,230,60)}");
    expect(css).toContain(
      '.x i::before{content:"";position:absolute;inset:0;z-index:-1;box-shadow:0 0 0 2px rgba(0,0,0,.55)}',
    );
    expect(crossCss(".x", { ...h, crosshairOutline: false })).not.toContain("0 0 0 2px");
    expect(crossCss(".x", { ...h, crosshairOutline: false })).toContain("box-shadow:none");
  });

  it("with the centre dot on, leaves the same space between the dot and each of the four lines, at every thickness and gap", () => {
    const [tLo, tHi] = CROSSHAIR_PX.crosshairThickness,
      [gLo, gHi] = CROSSHAIR_PX.crosshairGap;
    for (let t = tLo; t <= tHi; t++)
      for (let gap = gLo; gap <= gHi; gap++) {
        const [left, right, up, down, [dl, dt, dw, dh]] = crossRects(
          hud({ crosshairDot: true, crosshairThickness: t, crosshairGap: gap }),
        );
        const space = [dl - (left[0] + left[2]), right[0] - (dl + dw), dt - (up[1] + up[3]), down[1] - (dt + dh)];
        expect([t, gap, ...space.map((n) => n + 0)]).toEqual([t, gap, ...space.map(() => space[0] + 0)]);
        expect([t, gap, dw >= t]).toEqual([t, gap, true]);
      }
  });

  it("at a gap of 0 is a solid plus: every pixel along both lines through the centre is drawn, the centre too", () => {
    const [lo, hi] = CROSSHAIR_PX.crosshairThickness;
    for (let t = lo; t <= hi; t++)
      for (let len = 1; len <= CROSSHAIR_PX.crosshairLength[1]; len++) {
        const rects = crossRects(hud({ crosshairGap: 0, crosshairThickness: t, crosshairLength: len }));
        const drawn = (x: number, y: number) =>
          rects.some(([l, tp, w, hh]) => x >= l && x < l + w && y >= tp && y < tp + hh);
        for (let n = -len; n <= len; n++) expect([t, len, n, drawn(n, 0) && drawn(0, n)]).toEqual([t, len, n, true]);
      }
  });
});
