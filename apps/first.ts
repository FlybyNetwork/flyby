import { NotSignedIn, type SignIn } from "./signin.ts";

/** Has whoever presses one of `buttons` in `page` sign in first, if nobody is, and then presses it for them. Does not if it is
 * off by then: `off` is told. If the page has to start over for them, `signIn.wanted` has what `wanted` gave. Nobody signs in
 * for what cannot work: `isRight` says so first. */
export function signInFirst(
  signIn: Pick<SignIn, "who" | "need">,
  page: EventTarget,
  buttons: string,
  wanted: (id: string) => string | undefined,
  off: (id: string) => void,
  isRight: (id: string) => boolean = () => true,
) {
  page.addEventListener("click", async (e) => {
    const button = (e.target as Element).closest<HTMLButtonElement>(buttons);
    if (signIn.who || !button || button.ariaDisabled === "true") return;
    // Before the button hears of it, or its form.
    e.stopPropagation();
    e.preventDefault();
    if (!isRight(button.id)) return;
    try {
      await signIn.need(wanted(button.id));
    } catch (why) {
      if (why instanceof NotSignedIn) return;
      throw why;
    }
    pressAgain(button, off);
  }, true);
}

/** Presses a button for somebody who pressed it before they were signed in. */
export function pressAgain(button: HTMLButtonElement, off: (id: string) => void) {
  if (button.ariaDisabled === "true") off(button.id);
  else button.click();
}
