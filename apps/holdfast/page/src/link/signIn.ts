// Who plays: the sign-in that all apps share, started before the player's key is read, which it may hand to an account.
import { ARENAS, willed } from "../../../src/arenas.ts";
import { type SignIn, startSignIn } from "../../../../signin.ts";

let signIn: SignIn | undefined;

/** With the button of the front door, or one that nobody sees where there is none. */
export const signing = (button: HTMLElement = document.createElement("button")): SignIn =>
  (signIn ??= startSignIn({
    app: "holdfast",
    name: "Holdfast",
    line: "You play with a key that this browser keeps. It can do nothing but play.",
    network: async () => {
      const gateway = (willed(ARENAS) ?? ARENAS[0])?.gateway ?? import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
      return (await fetch(`${gateway}/status`).then((r) => r.json())).network;
    },
    button,
  }));
