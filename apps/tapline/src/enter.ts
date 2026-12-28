// Who plays with test dollars has signed in first. Practice needs no account.

import { NotSignedIn, type SignIn } from "../../signin.ts";

const IN = "You're logged in. Tap a square.";

/** Asks whoever tapped a square who plays. That tap is over, as its odds are too old by then. */
export async function logInFirst(signIn: Pick<SignIn, "need">, say: (text: string) => void) {
  try {
    await signIn.need("a square");
    say(IN);
  } catch (e) {
    if (!(e instanceof NotSignedIn)) throw e;
  }
}

/** Goes on from there, if the page had to start over for whoever signed in. */
export function cameBack(signIn: Pick<SignIn, "wanted">, say: (text: string) => void) {
  if (signIn.wanted() !== undefined) say(IN);
}
