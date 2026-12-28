type Flat = { x: number; y: number };
/** The middle and radius of the widest closed empty circle among a rear sight's corners seen down the bore. */
export function ringCentre(
  rear: readonly Flat[],
  { min, max }: { min: Flat; max: Flat },
): [x: number, y: number, r: number] {
  let cx = (min.x + max.x) / 2,
    cy = (min.y + max.y) / 2,
    r = 0;
  const near = new Array<number>(8);
  for (let step = 0.002, span = (max.y - min.y) / 2; step > 1e-6; span = step * 2, step /= 4) {
    const [x0, y0] = [cx, cy];
    const sorted = rear.map((p) => ({ p, from: Math.hypot(p.x - x0, p.y - y0) })).sort((a, b) => a.from - b.from);
    for (let x = x0 - Math.min(span, 0.002); x <= x0 + Math.min(span, 0.002); x += step / 4)
      for (let y = y0 - span; y <= y0 + span; y += step) {
        near.fill(Infinity);
        let m = Infinity;
        const off = Math.hypot(x - x0, y - y0) + 1e-9;
        for (const { p, from } of sorted) {
          if (from - off > 1.5 * m) break;
          const d = Math.hypot(p.x - x, p.y - y),
            k = Math.floor((Math.atan2(p.y - y, p.x - x) / Math.PI + 1) * 4) & 7;
          if (d < near[k]) near[k] = d;
          if (d < m) m = d;
          if (m <= r) break;
        }
        if (m > r && Math.max(...near) < 1.5 * m) [cx, cy, r] = [x, y, m];
      }
  }
  return [cx, cy, r];
}
