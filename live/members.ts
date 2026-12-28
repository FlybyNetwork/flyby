// Which members of a session's council run on this machine.

/** The most that run here. Each has a slot of its own, with its port, its folder and its address. */
export const SLOTS = [0, 1, 2, 3, 4];

/** A member is known by its address: its place in the list changes when the operator drops one before it.
 * `running` are the slots of those that a session has here. `members` starts with them, up to as many as were `asked` for. */
export function membersHere(kept: { url: string }[], asked: number | undefined, addressesOf: (slot: number) => string[]) {
  // As the gateway reads them, since operators write them by hand too.
  const saved = kept.map(({ url }) => ({ url: url.replace(/\/*$/, "/") }));
  const slotOf = ({ url }: { url: string }) => SLOTS.find((slot) => addressesOf(slot).includes(url));
  const elsewhere = saved.filter((member) => slotOf(member) === undefined);
  const running = saved.flatMap((member) => slotOf(member) ?? []);
  const members = asked === undefined ? running : [...running, ...SLOTS.filter((slot) => !running.includes(slot))].slice(0, asked);
  /** Where the gateway finds each, as the session has it. */
  const urls = members.map((slot) => saved.find((member) => slotOf(member) === slot)?.url ?? addressesOf(slot)[0]!);
  /** Those whose address here was another one before, if their folder is here. */
  const moved = SLOTS.filter((slot) => !running.includes(slot) && elsewhere.some(({ url }) => url.endsWith(`/council/${slot + 1}/`)));
  return { elsewhere, members, moved, urls };
}
