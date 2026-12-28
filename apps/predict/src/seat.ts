// A side is staked on only once somebody is signed in, and has test money.

import { NotSignedIn, type SignIn } from "../../signin.ts";

/** A side that was pressed, for which round, and with how much. */
export interface Pressed {
  up: boolean;
  round: string;
  amount: string;
}

/** As in contract/src/lib.rs: a round's length, and how long before it runs staking stops. */
export const ROUND_MS = 12_000;
export const CLOSED_MS = 4_000;
/** Our computer covers a bet about 350 ms after the press, as measured on the public session. One that comes later than this before
 * the round closes may stay uncovered. */
export const ANSWER_MS = 1_000;
/** Our computer gives a sign of life at least every 15 seconds, and the page asks for it as often. */
export const HOUSE_MS = 45_000;
/** Whether this is the round to bet on, and still takes stakes. */
export const stands = (round: bigint, now: number) => round === BigInt(Math.floor(now / ROUND_MS)) && ROUND_MS - (now % ROUND_MS) > CLOSED_MS;
/** Leaves a bet on a round that closed meanwhile to one more press. */
export const carry = (name: string, up: boolean) => `Bets on ${name} have closed. Press ${up ? "Up" : "Down"} to bet on the next round.`;

/** Whether whoever pressed can stake now. Has them sign in first, and only then looks at what they have, and has `bring` get
 * test money if it is not enough. */
export async function seated(
  signIn: Pick<SignIn, "who" | "need">, pressed: Pressed, isReady: () => boolean, look: () => Promise<unknown>, bring: () => Promise<unknown>,
) {
  if (!signIn.who) {
    try {
      await signIn.need(JSON.stringify(pressed));
    } catch (e) {
      if (e instanceof NotSignedIn) return false;
      throw e;
    }
    await look();
  }
  if (!isReady()) await bring();
  return true;
}
