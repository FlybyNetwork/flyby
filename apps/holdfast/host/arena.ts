import { renameSync } from "node:fs";

type Report = (event: Record<string, unknown>) => void;

/** An arena of another contract would refuse all that the page and the computer players do, and it holds nobody's
 * money, so a new one takes its place. The old one's keys stay beside it. */
export async function openArena<T>(room: string, start: (report: Report) => Promise<T>, log: Report): Promise<T> {
  let old: string | undefined;
  const game = await start((event) => {
    // `start.ts` leaves the page as it is if it reads of an old contract.
    if (event.kind !== "old contract") return log(event);
    old = String(event.app);
    throw new Error("It is not opened any more");
  }).catch((e) => {
    if (!old) throw e;
  });
  if (!old) return game as T;
  // Each has an address of its own, so no kept file is written over.
  const kept = `${room}.${old}`;
  renameSync(room, kept);
  log({ kind: "new arena", note: "This arena is from another version, so a new one opens, with no winners yet", kept });
  return start(log);
}
