import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The contract that the game's own page was packed for. */
const MADE_FOR = fileURLToPath(new URL("../game/contract.sha256", import.meta.url));
const CODE = new URL("../../../contracts/engine/holdfast.rv32a", import.meta.url);

type Report = (event: Record<string, unknown>) => void;

/** Whether the game's own page and its computer players, if any are here, were packed for this contract. */
export function isPacked(madeFor = MADE_FOR, game = fileURLToPath(new URL("../game", import.meta.url))) {
  if (!existsSync(game)) return true;
  return existsSync(madeFor) && readFileSync(madeFor, "utf8").trim() === createHash("sha256").update(readFileSync(CODE)).digest("hex");
}

/** An arena of another contract would refuse all that the page and the computer players do, and it holds nobody's
 * money, so a new one takes its place. The old one's keys stay beside it. */
export async function openArena<T>(room: string, start: (report: Report) => Promise<T>, log: Report, packed = isPacked()): Promise<T> {
  if (!packed) log({ kind: "old page", note: "The page in apps/holdfast/game was not packed for this contract. An arena that is open stays as it is, and in a new one nobody could move. Pack the page again" });
  let old: string | undefined;
  const game = await start((event) => {
    // `start.ts` leaves the page as it is if it reads of an old contract.
    if (event.kind !== "old contract" || !event.refuses || !packed) return log(event);
    old = String(event.app);
    throw new Error("It is not opened any more");
  }).catch((e) => {
    if (!old) throw e;
  });
  if (!old) return game as T;
  // Each has an address of its own, so no kept file is written over.
  const kept = `${room}.${old}`;
  renameSync(room, kept);
  log({ kind: "new arena", note: "The contracts have changed, so a new arena opens, with no winners yet", kept });
  return start(log);
}
