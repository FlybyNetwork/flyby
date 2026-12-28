import { FaucetEmpty, needsTokens, NoAnswer, NotTaken, refusal } from "@flyby/sdk";
import { crowdedOut } from "./closing.ts";
import { Told } from "./money.ts";
import { WalletError } from "./wallet.ts";

const ALONE = "You didn't approve it, so nothing was sent.";
/** What the session, Stellar or a wallet may say, and what that means for whoever pressed. */
const MEANS: [said: RegExp, means: string][] = [
  [/Too many cash-outs/, "Many people are cashing out, so nothing was sent. Try again in half a minute."],
  [/run out of room/, "The session is nearly full and only lets money out for now. Nothing was sent."],
  [/no more deposits/, "The session is about to end and takes no more deposits. Cash out what you have."],
  [/Another session/, "A new session has started. Reload the page to join it."],
  [/pays nobody out/, "The session has paused cash-outs, so it takes no deposits either. Try again later."],
  [/OverCap/, "The session holds all the XLM it may, so it can't take more. Try again later."],
  [/needs a memo/, "Your address needs a memo, which a cash-out can't carry. Log in with an account of your own, not an exchange's."],
  [/did not sign this transaction/, "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you logged in with."],
  [/did not (confirm|approve) it/, ALONE],
  [/has not arrived/, "Your test XLM hasn't arrived yet. Try again in a moment."],
];

/** What to say of something that failed, in plain words: what came from elsewhere is for the console. `refused` has what a contract's
 * refusals mean, by name. Whoever presses again after a call that did land pays twice. */
export function whyNot(e: unknown, refused: Record<string, string> = {}) {
  if (e instanceof Told) return e.message;
  console.warn(e);
  const text = e instanceof Error ? e.message : String(e);
  if (e instanceof WalletError) return ALONE;
  if (Object.hasOwn(refused, text)) return refused[text]!;
  if (refusal(e)) return "The session refused that, so nothing changed.";
  if (e instanceof FaucetEmpty) return "The test faucet is empty. Try again in a few minutes.";
  if (needsTokens(e)) return `Your account has run out of session tokens, which pay for calls. ${e instanceof NotTaken ? "Nothing was sent." : "Look before you try again."}`;
  if (e instanceof NoAnswer) return "No answer yet. It may still have gone through, so wait a few seconds and look before you try again.";
  const known = MEANS.find(([said]) => said.test(text));
  if (known) return known[1];
  if (crowdedOut(e) || /too much at once|^Too many/.test(text)) return "Too many calls from your network, so nothing was sent. Wait a few seconds and try again.";
  if (e instanceof NotTaken) return "The session didn't take that, so nothing was sent. Try again in a moment.";
  return "That didn't work. Look at what you have before you try again.";
}
