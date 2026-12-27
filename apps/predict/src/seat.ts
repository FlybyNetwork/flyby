// A side is staked on only once somebody is signed in, and has test money.

import { NotSignedIn, type SignIn } from "../../signin.ts";

/** A side that was pressed, for which round, and with how much. */
export interface Pressed {
  up: boolean;
  round: string;
  amount: string;
}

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
