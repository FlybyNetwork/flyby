// The way out: the button in the header, and what it opens.

import { type Flyby, NotTaken, refusal } from "@flyby/sdk";
import { $, toNotice } from "../../buttons.ts";
import { pageOf, type SignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { isShort } from "./gift.ts";
import type { Player } from "./player.ts";
import { DOLLAR, dollars } from "./table.ts";

const step = (text: string) => { $("step").textContent = text; };

/** `sent` is told once dollars left. Returns what shows how much there is to cash out. */
export function startCash(flyby: Flyby, me: Player, signIn: SignIn, say: (text: string, link?: { href: string; text: string }) => void, sent: () => void) {
  const { network } = flyby.status;
  const isTestnet = network.passphrase.startsWith("Test");
  const out = $("out");
  const go = $<HTMLButtonElement>("send");
  let busy = false;
  let held = 0n;

  function show(now = held) {
    held = now;
    // Less than a cent would read as nothing.
    const some = held >= DOLLAR / 100n;
    $("cash").hidden = !signIn.who || (!some && !busy);
    $("sum").textContent = `Cash out ${dollars(held)}`;
    if (signIn.who) $("to").textContent = brief(signIn.who.address);
  }

  /** Sends all dollars to the account that signed in. */
  async function send() {
    if (busy) return;
    busy = true;
    // Not `disabled`, which would take the keyboard's place away.
    go.ariaDisabled = "true";
    let [sending, held] = [false, false];
    try {
      const who = await signIn.need();
      const to = brief(who.address);
      await payable(network, who, me.token, step);
      // They went back to the table meanwhile.
      if (out.hidden) throw new NotTaken("Nothing was sent. Your account is ready for it now");
      if (!(await me.funds()).held) throw new NotTaken("There is nothing to send right now");
      sending = true;
      step(`Sending it to ${to}`);
      const link = isTestnet ? { href: pageOf(who.address), text: "See the account" } : undefined;
      let sum = "";
      const amount = await me.cashOutDollars(() => say(`${sum} has arrived at ${to} on Stellar.`, link));
      sum = dollars(amount);
      say(`${sum} is on its way to ${to} on Stellar.`, link);
      held = out.contains(document.activeElement);
      out.hidden = true;
      sent();
    } catch (e) {
      console.error(e);
      say(sending ? whyNotSent(e) : whyNotReady(e));
    } finally {
      busy = false;
      go.ariaDisabled = "false";
      step("");
      show();
      if (held) $("cash").hidden ? toNotice() : $("cash").focus();
    }
  }

  $("cash").onclick = () => {
    out.hidden = !out.hidden;
    if (!out.hidden) go.focus();
  };
  $("stay").onclick = () => {
    out.hidden = true;
    $("cash").focus();
  };
  out.onkeydown = (e) => {
    if (e.key === "Escape") $("stay").click();
  };
  go.onclick = () => void send();
  signIn.onChange(() => show());
  return show;
}

function whyNotSent(e: unknown) {
  if (isShort(e)) return "Your account needs a free top-up first, so nothing was sent. Try again in a minute.";
  if (e instanceof NotTaken) return `${e.message}.`;
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNotReady(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return "You did not approve it in your wallet, so nothing was sent.";
  if (String(e).includes("did not sign this transaction")) return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you logged in with.";
  return "Your account is not ready yet, and nothing was sent. Try again.";
}
