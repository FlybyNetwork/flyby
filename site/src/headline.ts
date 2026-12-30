/** How a part of Flyby is. `undefined` is not known yet, and `null` never will be or is closed on purpose, which is no fault.
 * `moving` is an app that still names another session, as each does for a while during an update. */
export type Good = boolean | null | undefined | "moving";

/** The status page's title. */
export function headline(parts: { name: string; good: Good }[]) {
  const named = (which: Good) => parts.filter(({ good }) => good === which).map(({ name }) => name);
  const down = named(false), moving = named("moving");
  if (down.length === 1) return `${down[0]} has a problem`;
  if (down.length) return `${down.slice(0, down.length > 3 ? 2 : -1).join(", ")} and ${down.length > 3 ? `${down.length - 2} others` : down.at(-1)} have a problem`;
  if (named(undefined).length) return "Checking";
  if (moving.length) return `${moving.length === 1 ? `${moving[0]} is` : `${moving.length} apps are`} being moved to the new session`;
  return "Everything answers";
}
