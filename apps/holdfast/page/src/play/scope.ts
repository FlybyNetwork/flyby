/** Where the foot of a tag over a head goes: `gap` over `plain`, the head's top on the screen. */
export function tagOver(plain: { x: number; y: number }, gap: number): { x: number; y: number } {
  return { x: plain.x, y: plain.y - gap };
}
