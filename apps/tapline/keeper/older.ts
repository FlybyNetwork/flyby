// Finds markets that only another version can end. `start.ts` asks before anything is installed, so this needs nothing but Node.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The form in which the market's contract logs its events and gives its settings, by number. The keeper notes it in the file of each market
 * that it makes. A test says when it has to go up. */
export const LAYOUT = 1;

/** What to do about a session's markets of another layout, or undefined if it has none. Earlier versions noted no number. This version
 * could neither settle the bets there nor show a player's money. `port` names the session. */
export function olderMarket(dir: string, port: string) {
  if (!existsSync(dir)) return;
  const files = readdirSync(dir).filter((name) => /^(market|keeper)-/.test(name) && name.endsWith(`-${port}.json`)).map((name) => join(dir, name));
  const old = files.filter((file) => {
    const { app, layout } = saved(file);
    return !!app && layout !== LAYOUT;
  });
  if (!old.length) return;
  return `This session has a Tapline market that another version made (${old.join(", ")}). Only that version can settle the bets that are open there, so this one changed nothing. Go back to it and end the session with it, as in https://flyby.network/docs/operator/#close. Then update and open a new one.`;
}

function saved(file: string): { app?: string; layout?: number } {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // The keeper says so itself. The error could have a piece of a key in it.
    return {};
  }
}
