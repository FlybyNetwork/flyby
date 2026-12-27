// What players are called.
const FIRST = [
  "Lucky",
  "Dusty",
  "Tin",
  "Salty",
  "Loud",
  "Quiet",
  "Iron",
  "Rusty",
  "Grim",
  "Stray",
  "Cold",
  "Swift",
  "Crooked",
  "Brass",
  "Jolly",
  "Sleepy",
];
const LAST = [
  "Gull",
  "Crane",
  "Heron",
  "Anchor",
  "Bosun",
  "Rigger",
  "Diver",
  "Pilot",
  "Docker",
  "Sailor",
  "Tern",
  "Cannon",
  "Pike",
  "Raven",
  "Ringer",
  "Otter",
];
/** The computer players' addresses. */
export const machines = new Set<string>();
/** From the address alone, so everybody reads the same name and it never changes. */
export const called = (name: string) => {
  let h = 7;
  for (const c of name) h = (Math.imul(h, 31) + c.charCodeAt(0)) | 0;
  return `${FIRST[h & 15]} ${LAST[(h >>> 4) & 15]}${machines.has(name) ? " (bot)" : ""}`;
};
