// A chip goes down only once somebody is signed in.

import { NotSignedIn, type SignIn } from "../../signin.ts";

/** What was tapped: a spot, and with which chip. */
export interface Tap {
  spot: number;
  chip: number;
}

/** Whether the chip may go down now. Has them sign in first if nobody is, and then says so if bets have closed meanwhile. */
export async function seated(signIn: Pick<SignIn, "who" | "need">, tap: Tap, isOpen: () => boolean, say: (text: string) => void) {
  if (signIn.who) return true;
  try {
    await signIn.need(JSON.stringify(tap));
  } catch (e) {
    if (e instanceof NotSignedIn) return false;
    throw e;
  }
  return stands(isOpen, say);
}

/** What was tapped before the page started over for whoever signed in, if it can still go down. */
export function tappedBefore(signIn: Pick<SignIn, "wanted">, isOpen: () => boolean, say: (text: string) => void): Tap | undefined {
  const wanted = signIn.wanted();
  if (wanted !== undefined && stands(isOpen, say)) return JSON.parse(wanted);
}

function stands(isOpen: () => boolean, say: (text: string) => void) {
  if (!isOpen()) say("You are in. The next round opens in a moment: tap your number then.");
  return isOpen();
}
