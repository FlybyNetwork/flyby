// The dock and the sum for a shot, as the contract has them (contract/src/dock.rs and arena.rs).

export interface Point { x: number; y: number; z: number }
export interface Block { low: Point; high: Point }

export const EYE = 162;
const WHOLE = 1 << 20;

/** The dock's blocks that stop a shot, read from the contract's source so that no copy can drift from it. */
export function plan(source: string): Block[] {
  const list = (name: string) => source.match(new RegExp(`pub static ${name}[^=]*= \\[([\\s\\S]*?)\\n?\\];`))![1]!;
  const one = (name: string) => Number(source.match(new RegExp(`pub const ${name}: \\w+ = (-?\\d+);`))![1]);
  const [west, north, bodyOnly] = [one("WEST"), one("NORTH"), one("BODY_ONLY")];
  const levels = [...list("LEVELS").matchAll(/\((-?\d+), (-?\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  return [...list("BOXES").matchAll(/0x[0-9a-f]+/g)].flatMap(([hex]) => {
    const packed = BigInt(hex);
    const part = (from: number, bits: number) => Number((packed >> BigInt(from)) & ((1n << BigInt(bits)) - 1n));
    const level = part(52, 12);
    if (level >= bodyOnly) return [];
    const [x, y, [low, high]] = [west + part(0, 14), north + part(14, 14), levels[level]!];
    return [{ low: { x, y, z: low }, high: { x: x + part(28, 12), y: y + part(40, 12), z: high } }];
  });
}

/** How far along `ray` it enters the box, of 2^20, if it does before its end. */
export function enters(from: Point, ray: Point, low: Point, high: Point): number | undefined {
  let first = 0;
  let last = WHOLE;
  for (const axis of ["x", "y", "z"] as const) {
    if (ray[axis] === 0) {
      if (from[axis] <= low[axis] || from[axis] >= high[axis]) return;
      continue;
    }
    const along = (edge: number) => Math.trunc(((edge - from[axis]) * WHOLE) / ray[axis]);
    const a = along(low[axis]);
    const b = along(high[axis]);
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first >= last) return;
  }
  return first;
}

/** How far a shot gets before something solid, of 2^20. */
export const wall = (blocks: Block[], from: Point, ray: Point) =>
  blocks.reduce((end, b) => Math.min(end, enters(from, ray, b.low, b.high) ?? WHOLE), WHOLE);
