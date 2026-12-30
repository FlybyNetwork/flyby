/** How a part of Flyby is. `undefined` is not known yet, and `null` never will be or isn't open, which is no fault.
 * An app is `behind` while it names another session, and `stopped` while it takes nothing new. What is `unread` can't be checked. */
export type Good = boolean | null | undefined | "behind" | "stopped" | "unread";

/** The status page's title. */
export function headline(parts: { name: string; good: Good }[]) {
  const named = (which: Good) => parts.filter(({ good }) => good === which).map(({ name }) => name);
  const [down, behind, stopped, unread] = [named(false), named("behind"), named("stopped"), named("unread")];
  if (down.length === 1) return `${down[0]} has a problem`;
  if (down.length) return `${down.slice(0, down.length > 3 ? 2 : -1).join(", ")} and ${down.length > 3 ? `${down.length - 2} others` : down.at(-1)} have a problem`;
  if (behind.length) return behind.length === 1 ? `${behind[0]} isn't on this session yet` : `${behind.length} apps aren't on this session yet`;
  if (named(undefined).length) return "Checking";
  if (unread.length) return `${unread.join(" and ")} can't be checked right now`;
  if (stopped.length) return stopped.length === 1 ? `${stopped[0]} takes nothing new right now` : `${stopped.length} apps take nothing new right now`;
  return "Everything answers";
}
