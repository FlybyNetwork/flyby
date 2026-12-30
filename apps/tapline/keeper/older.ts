// Finds markets that only an older version can end. `start.ts` asks before anything is installed, so this needs nothing but Node.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What to do about a session's markets from before 30 December 2026, or undefined if it has none. Their contract logs its events and gives
 * its settings in a form that this version can't read, so it could neither settle the bets there nor show a player's money. `port` names the session. */
export function olderMarket(dir: string, port: string) {
  if (!existsSync(dir)) return;
  const files = readdirSync(dir).filter((name) => /^(market|keeper)-/.test(name) && name.endsWith(`-${port}.json`)).map((name) => join(dir, name));
  const old = files.filter((file) => {
    const { app, mostLost } = saved(file);
    // `mostLost` is written down as a market is made, since the contract has a limit for each column.
    return !!app && mostLost === undefined;
  });
  if (!old.length) return;
  return `This session has a Tapline market from before 30 December 2026 (${old.join(", ")}). Only the version that made it can settle the bets that are open there, so this one changed nothing. Go back to that version and end the session with it, as in https://flyby.network/docs/operator/#close. Then update and open a new one.`;
}

function saved(file: string): { app?: string; mostLost?: number } {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // The keeper says so itself. The error could have a piece of a key in it.
    return {};
  }
}
