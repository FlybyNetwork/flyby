// The first dollars, or a top-up, when the faucet has none to give: says so, and asks again by itself.

import { needsTokens, NotTaken } from "@flyby/sdk";
import { shareIsBack, whyNoGift } from "../../patient.ts";

const FIRST_MS = 15_000;
const LONGEST_MS = 60_000;

/** The faucet has nothing for this player right now. */
export class NoGift extends NotTaken {}
/** An account's calls are paid for with free tokens, which it can run out of. */
export const isDry = (e: unknown) => needsTokens(e);

/** Whether a call came to nothing only because there was no gift for it yet. */
export const isShort = (e: unknown) => e instanceof NoGift || isDry(e);

export interface Wait {
  why: unknown;
  /** Until it asks again. None while it asks. */
  seconds: number;
}

/** Around a player's `ready`: whoever asks meanwhile shares the answer, and after a refusal `tick` asks again in time. `came`
 * is told when that brought it. */
export function askingAgain(ready: () => Promise<boolean>, came: () => void, now = () => performance.now()) {
  let refused: { why: unknown; wait: number; until: number } | undefined;
  let asking: Promise<boolean> | undefined;

  async function ask() {
    try {
      const isNew = await ready();
      refused = undefined;
      return isNew;
    } catch (why) {
      // A tap meanwhile does not put the next time off.
      if (!refused || now() >= refused.until) {
        const wait = refused ? Math.min(LONGEST_MS, 2 * refused.wait) : FIRST_MS;
        refused = { why, wait, until: now() + wait };
      }
      throw why;
    }
  }
  const again = () => (asking ??= ask().finally(() => (asking = undefined)));
  return {
    ready: again,
    tick() {
      if (refused && !asking && now() >= refused.until) again().then(came, console.warn);
    },
    get waits(): Wait | undefined {
      return refused && { why: refused.why, seconds: Math.max(0, Math.ceil((refused.until - now()) / 1000)) };
    },
  };
}

/** What the page says meanwhile: a heading and a line. `hasDollars` is one whose account only lacks its top-up. */
export function waiting({ why, seconds }: Wait, hasDollars: boolean): [head: string, more: string] {
  const next = seconds ? `Trying again in ${seconds} s.` : "Trying again now.";
  if (!isShort(why)) return [hasDollars ? "Betting is paused" : "No test dollars yet", `No answer from the table. ${next}`];
  const head = hasDollars ? "Betting is paused" : "No test dollars yet";
  const { cause } = why as Error;
  // An account without tokens says nothing of the faucet.
  if (!cause || needsTokens(cause)) return [head, `${hasDollars ? "No free top-up right now" : "They have run out for now"}. ${next}`];
  const [what, again] = whyNoGift(cause);
  return [head, `${what}. ${shareIsBack(cause) ? `There is more ${again}. ` : ""}${next}`];
}
