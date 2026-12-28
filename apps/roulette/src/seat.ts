// A chip goes down only once somebody is signed in.

import type { sessionClock } from "../../clock.ts";
import { NotSignedIn, type SignIn } from "../../signin.ts";
import { roundAt, spoken } from "./table.ts";

type Clock = Pick<ReturnType<typeof sessionClock>, "now" | "told" | "isSet">;
/** A chip put down later than this before bets close would hardly get there. */
export const TRAVEL_MS = 150;

let isWaiting = false;
/** The round of a tap made just now, by the session's clock: this device's own can be off by more than a round. None if an earlier tap
 * still waits for that clock, or each would put down a chip. */
export async function roundNow(clock: Clock, say: (text: string) => void) {
  if (isWaiting) return;
  const at = performance.now();
  if (!clock.isSet) {
    isWaiting = true;
    say("One moment, the table is checking the time.");
    await clock.told();
    isWaiting = false;
    say("");
  }
  return roundAt(clock.now() - (performance.now() - at)).round;
}

/** Whether a chip that goes out now is there before the bets on this round close. */
export async function takes(clock: Clock, of: number) {
  await clock.told();
  const { round, isOpen, left } = roundAt(clock.now());
  return round === of && isOpen && left >= TRAVEL_MS;
}

/** What was tapped: a spot, with which chip, and for which round. */
export interface Tap {
  round: number;
  spot: number;
  chip: number;
}

/** Whether the chip may go down now. Has them sign in first if nobody is, and then says so if bets on its round have closed
 * meanwhile: the next one takes another tap. */
export async function seated(signIn: Pick<SignIn, "who" | "need">, tap: Tap, isOpen: (round: number) => Promise<boolean>, say: (text: string) => void) {
  if (signIn.who) return true;
  try {
    await signIn.need(JSON.stringify(tap));
  } catch (e) {
    if (e instanceof NotSignedIn) return false;
    throw e;
  }
  return stands(tap, isOpen, say);
}

/** Goes on with what was tapped before the page started over for whoever signed in. `picked` is told at once. */
export async function tappedBefore(
  signIn: Pick<SignIn, "wanted" | "need">, isOpen: (round: number) => Promise<boolean>, say: (text: string) => void, picked: (tap: Tap) => void,
): Promise<Tap | undefined> {
  const wanted = signIn.wanted();
  if (wanted === undefined) return;
  const tap: Tap = JSON.parse(wanted);
  picked(tap);
  // They may be watching their first dollars come, or close that.
  if (await signIn.need().then(() => stands(tap, isOpen, say), () => false)) return tap;
}

async function stands({ round, spot }: Tap, isOpen: (round: number) => Promise<boolean>, say: (text: string) => void) {
  if (await isOpen(round)) return true;
  say(`You're logged in, but bets on that round have closed. Tap ${spoken(spot)} again to bet on the next one.`);
  return false;
}
