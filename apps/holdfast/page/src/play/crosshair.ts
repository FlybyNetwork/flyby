import type { HudSettings } from "../core/settings.ts";

/** Children a crosshair box holds: the four arms, then the centre dot. */
export const CROSS_PARTS = 5;

/** The crosshair's parts as [left, top, width, height] px about the screen's centre: left, right, upper and lower arm,
 *  then the centre square (the dot; also drawn at gap 0, so the plus is solid). */
export function crossRects(h: HudSettings): [number, number, number, number][] {
  const len = h.crosshairLength,
    gap = h.crosshairGap,
    t = h.crosshairThickness,
    o = -Math.floor(t / 2);
  // The right and lower arms start a pixel further out than the left and upper end (the default look drawn so), so the
  // space between them is an odd count of pixels: the dot is too, a pixel wider than an even thickness, to sit centred.
  const s = t | 1,
    d = 0 - (s >> 1);
  return [
    [-gap - len, o, len, t],
    [gap + 1, o, len, t],
    [o, -gap - len, t, len],
    [o, gap + 1, t, len],
    h.crosshairDot ? [d, d, s, s] : gap === 0 ? [o, o, t, t] : [0, 0, 0, 0],
  ];
}

/** CSS drawing the crosshair into the box `sel`, a zero-sized box at the centre holding CROSS_PARTS `<i>`s. */
export function crossCss(sel: string, h: HudSettings): string {
  const edge = h.crosshairOutline ? `0 0 0 ${h.crosshairOutlineWidth}px rgba(0,0,0,.55)` : "none";
  const rects = crossRects(h);
  // No outline reaches another part when the centre is empty and the edge is narrower than the corner between arms:
  // then each part draws its outline under its own colour, exactly the lines drawn before the options.
  const apart =
    !rects[4][2] &&
    (!h.crosshairOutline || h.crosshairOutlineWidth < h.crosshairGap + 1 - Math.floor(h.crosshairThickness / 2));
  // Otherwise each outline is its part's ::before, sunk under every part's colour, so no edge covers a part near it.
  // The box is its own layer, so that stacking stays inside it and the HUD after it draws over it; the opacity fades
  // the layer as one, so parts that overlap never draw darker.
  return [
    `${sel}{isolation:isolate${h.crosshairAlpha < 1 ? `;filter:opacity(${h.crosshairAlpha})` : ""}}`,
    ...rects.map(
      ([l, t, w, hh], i) =>
        `${sel} i:nth-child(${i + 1}){position:absolute;display:${w ? "block" : "none"};left:${l}px;top:${t}px;width:${w}px;height:${hh}px${apart ? `;box-shadow:${edge}` : ""}}`,
    ),
    `${sel} i{background:rgb(${h.crosshair.join(",")})}`,
    ...(apart ? [] : [`${sel} i::before{content:"";position:absolute;inset:0;z-index:-1;box-shadow:${edge}}`]),
  ].join("\n");
}
