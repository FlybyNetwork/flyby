// The way out: the button in the header, and what it opens.

import { type Flyby, NotTaken, refusal } from "@flyby/sdk";
import { xlm } from "../../money.ts";
import { pageOf, type SignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { DOLLAR, dollars } from "./market.ts";
import type { Player } from "./player.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const step = (text: string) => { $("step").textContent = text; };

interface Told {
  /** What went wrong. */
  say: (text: string) => void;
  /** What left, and where to look at it. Gives what shows it, to be told once it is there. */
  log: (text: string, link?: string) => { textContent: string | null };
  sent: () => void;
  /** It is over, either way. */
  done: () => void;
}

/** Everything leaves to the account that signed in, and nothing here asks where to. */
export function startCash({ status: { network, tokens } }: Pick<Flyby, "status">, me: Player, signIn: SignIn, { say, log, sent, done }: Told, pay = payable) {
  const out = $("out");
  const [send, old] = [$<HTMLButtonElement>("send"), $<HTMLButtonElement>("old")];
  const isTestnet = network.passphrase.startsWith("Test");
  let isBusy = false;

  /** `xlms` is what is left from when the game was played in XLM. `isOffered` is false for one who has hardly played. */
  function show(money: bigint | undefined, xlms: bigint, isOffered: boolean) {
    // Less than a cent would read as nothing.
    const some = money !== undefined && money >= DOLLAR / 100n;
    $("cash").hidden = !signIn.who || !(xlms || (some && isOffered) || isBusy);
    if ($("cash").hidden) out.hidden = true;
    $("sum").textContent = some ? `Cash out ${dollars(money)}` : "Cash out";
    if (signIn.who) $("to").textContent = brief(signIn.who.address);
    send.hidden = !some;
    old.hidden = !xlms;
    old.textContent = `Send ${xlm(xlms)} XLM from before`;
  }

  async function leave(isOld: boolean) {
    if (isBusy) return;
    isBusy = send.disabled = old.disabled = true;
    let sending = false;
    try {
      const who = await signIn.need();
      const to = brief(who.address);
      await pay(network, who, isOld ? tokens[0]!.stellar : me.token, step);
      // They went back to playing meanwhile, and taps went on.
      if (out.hidden) throw new NotTaken("Nothing was sent. Your account is ready for it now");
      if (!(isOld ? await me.balance() : (await me.funds()).held)) throw new NotTaken("There is nothing to send right now");
      sending = true;
      step(`Sending it to ${to}`);
      let line: { textContent: string | null } | undefined;
      let sum = "";
      const paid = () => { if (line) line.textContent = `${sum} is on Stellar`; };
      const amount = await (isOld ? me.cashOutOld(paid) : me.cashOutDollars(paid));
      sum = isOld ? `${xlm(amount)} XLM` : dollars(amount);
      line = log(`${sum} on its way to ${to}`, isTestnet ? pageOf(who.address) : undefined);
      out.hidden = true;
      sent();
    } catch (e) {
      console.error(e);
      say(sending ? whyNotSent(e) : whyNotReady(e));
    } finally {
      isBusy = send.disabled = old.disabled = false;
      step("");
      done();
    }
  }

  $("cash").onclick = () => {
    out.hidden = !out.hidden;
    if (!out.hidden) [send, old, $("stay")].find((one) => !one.hidden && !(one as HTMLButtonElement).disabled)!.focus();
  };
  $("stay").onclick = () => {
    out.hidden = true;
    $("cash").focus();
  };
  out.onkeydown = (e) => {
    if (e.key === "Escape") $("stay").click();
  };
  send.onclick = () => void leave(false);
  old.onclick = () => void leave(true);
  return { show, get isBusy() { return isBusy; } };
}

function whyNotSent(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNotReady(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return "You did not approve it, so nothing was sent.";
  if (String(e).includes("did not sign this transaction")) return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you logged in with.";
  return "Your account is not ready yet, and nothing was sent. Try again.";
}
