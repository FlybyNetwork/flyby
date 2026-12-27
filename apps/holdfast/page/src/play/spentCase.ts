// Spent cases: a rifle's, with rim, groove, tapered body, shoulder and neck, drawn at each gun's size, and a pistol's,
// straight. Both open at the mouth and dark inside. And where each gun throws its own from.
import { Float32BufferAttribute, LatheGeometry, Vector2, Vector3, type Object3D } from "three/webgpu";

/** Where a gun's case leaves it and which way, in the world, the way its barrel points, how far the gun is drawn shrunk
 *  toward the eye (1 in the world), and its row. */
export interface CasePort {
  at: Vector3;
  dir: Vector3;
  barrel: Vector3;
  scale: number;
  row: CaseRow;
}

/** A gun's port on the model others see, mm from its bare muzzle in the gun's own frame, and the way its case leaves (right,
 *  up, forward). */
interface CaseRow {
  back: number;
  up: number;
  right: number;
  out: readonly [number, number, number];
  /** The rifle case's length and width, mm; none: the pistol case, at its own size. */
  size?: readonly [number, number];
  /** How far back a fitted suppressor seats the model's `muzzle` node, mm. */
  seat?: number;
  /** How far the port opens ahead of the first-person view's own mark, as a share of the way from the mark to the muzzle. */
  ahead?: number;
}
export const CASES: Readonly<Record<string, CaseRow>> = {
  g17: { back: 121, up: 5, right: 12, out: [0.57, 0.82, 0], ahead: 26 / 154.7 },
  vesper: { back: 245, up: 1, right: 14, out: [0.98, 0.17, 0] },
  warden: { back: 442, up: 4, right: 11, out: [0.98, 0.17, 0], size: [47.2, 9.5], seat: 46.3 },
  pathfinder: { back: 670, up: 11, right: 9, out: [0.98, 0.17, 0], size: [74.5, 15.4], seat: 74.6 },
};
const missing = new Set<string>();
/** A gun's row. None is a page error, told once a gun: the join compares versions, not guns, so a server can hand out one
 *  this page has no row for, and its shots still play, with no case. */
function caseOf(id: string): CaseRow | null {
  const row = CASES[id];
  if (row) return row;
  if (!missing.has(id)) {
    missing.add(id);
    queueMicrotask(() => {
      throw new Error(`no case row for ${id}`);
    });
  }
  return null;
}

const seen: CasePort = { at: new Vector3(), dir: new Vector3(), barrel: new Vector3(), scale: 1, row: CASES.g17 };
/** Where a case leaves gun `id` seen from outside, by its model's `muzzle` node (x right, y up, -z forward). Rewritten by the next call. */
export function casePort(id: string, muzzle: Object3D): CasePort | null {
  const row = caseOf(id);
  if (!row) return null;
  const { back, up, right, out, seat = 0 } = row;
  let seated = 0;
  for (let i = 0; i < muzzle.children.length; i++) {
    const o = muzzle.children[i];
    if (o.name === "fit:suppressor" && o.visible) seated = seat;
  }
  muzzle.updateWorldMatrix(true, false);
  seen.at.set(right / 1000, up / 1000, (back - seated) / 1000).applyMatrix4(muzzle.matrixWorld);
  seen.dir.set(out[0], out[1], -out[2]).transformDirection(muzzle.matrixWorld);
  seen.barrel.set(0, 0, -1).transformDirection(muzzle.matrixWorld);
  seen.row = row;
  return seen;
}

/** Gun `id`'s port in the first-person view: `mark`, its own, moved to where the opening is seen. `muzzle` as the view gives
 *  it; `scale`, engine depthScale of the view. */
export function viewPort(
  id: string,
  mark: { at: Vector3; dir: Vector3 } | null | undefined,
  muzzle: Vector3,
  scale: number,
): CasePort | null {
  const row = mark ? caseOf(id) : null;
  if (!mark || !row) return null;
  const { at, dir } = mark;
  at.lerp(muzzle, row.ahead ?? 0);
  // The mark stands off the barrel's line only the way the case leaves.
  return { at, dir, barrel: muzzle.clone().sub(at).projectOnPlane(dir).normalize(), scale, row };
}

// Each outline from the middle of the base, out and up to the mouth and down inside, in mm: radius, height, how much of the
// brass's colour shows. A point given twice is a hard edge.
type Outline = readonly (readonly [number, number, number])[];
const RIFLE: Outline = [
  [0, -14, 0.75],
  [4.5, -14, 0.9],
  [4.5, -14, 1],
  [4.9, -13.6, 1],
  [4.9, -12.8, 1],
  [4.9, -12.8, 0.7],
  [4.1, -12.5, 0.45],
  [4.1, -11.8, 0.45],
  [4.9, -11.2, 0.8],
  [4.9, -11.2, 1],
  [4.7, 4, 1],
  [4.6, 4.7, 1],
  [3.5, 7.6, 0.9],
  [3.3, 8.3, 0.85],
  [3.3, 14, 0.8],
  [3.3, 14, 1],
  [2.9, 14, 1],
  [2.9, 14, 0.25],
  [2.9, 9, 0.03],
  [0, 6, 0.02],
];
const PISTOL: Outline = [
  [0, -9.6, 0.75],
  [4.6, -9.6, 0.9],
  [4.6, -9.6, 1],
  [4.98, -9.3, 1],
  [4.98, -8.3, 1],
  [4.98, -8.3, 0.7],
  [4.4, -8.1, 0.45],
  [4.4, -7.2, 0.45],
  [4.95, -6.5, 0.8],
  [4.95, -6.5, 1],
  [4.83, 9.55, 1],
  [4.5, 9.55, 1],
  [4.5, 9.55, 0.25],
  [4.5, 3, 0.03],
  [0, -4, 0.02],
];
const ROUND = 16;
/** The rifle outline's own length and width, mm: what a gun's size is scaled from. */
export const CASE_LONG = 28,
  CASE_WIDE = 9.8;

/** A case along its own y axis, m, its middle at the origin, its mouth up, shaded by vertex colour. */
export function spentCase(kind: "rifle" | "pistol"): LatheGeometry {
  const outline = kind === "rifle" ? RIFLE : PISTOL;
  const g = new LatheGeometry(
    outline.map(([r, y]) => new Vector2(r / 1000, y / 1000)),
    ROUND,
  );
  g.setAttribute(
    "color",
    new Float32BufferAttribute(
      Array.from({ length: ROUND + 1 }, () => outline.flatMap(([, , c]) => [c, c, c])).flat(),
      3,
    ),
  );
  g.computeBoundingBox();
  return g;
}
