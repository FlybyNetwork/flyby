// Who plays: the sign-in that all apps share, started before the player's key is read, which it may hand to an account.
import { createPubkeyAccount, Ed25519Signer } from "@thruputchain/client";
import { ARENAS, willed } from "../../../src/arenas.ts";
import { key } from "../../../src/key.ts";
import { playAs } from "../../../../names.ts";
import { type SignIn, startSignIn } from "../../../../signin.ts";

let signIn: SignIn | undefined;
const gateway = () => (willed(ARENAS) ?? ARENAS[0])?.gateway ?? import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";

/** The menu has a name to set before there is a match. One in another region gets it from the page once it is there. */
const named = (url = gateway()) => playAs({ url }, { account: createPubkeyAccount({ signer: Ed25519Signer.fromSeed(key()), nonce: 0n }) });

/** Has players called what they are called in that region, once it is known whose key plays. */
export const namedIn = (url: string) => { if (signIn) named(url); };

/** With the button of the front door, or one that nobody sees where there is none. */
export function signing(button: HTMLElement = document.createElement("button")): SignIn {
  if (signIn) return signIn;
  signIn = startSignIn({
    app: "holdfast",
    name: "Holdfast",
    line: "You play with a key that this browser keeps. It can do nothing but play.",
    network: async () => (await fetch(`${gateway()}/status`).then((r) => r.json())).network,
    button,
  });
  // After it, as the sign-in may have handed the key to an account.
  named();
  signIn.onChange((who) => { if (who) named(); });
  return signIn;
}
