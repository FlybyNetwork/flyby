// The way out: the button in the header, and what it opens.

import { type Flyby, NoAnswer, NotTaken, refusal } from "@flyby/sdk";
import { able, toNotice } from "../../buttons.ts";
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
  const [send, old, back] = [$<HTMLButtonElement>("send"), $<HTMLButtonElement>("old"), $<HTMLButtonElement>("back")];
  const isTestnet = network.passphrase.startsWith("Test");
  let isBusy = false;
  const busy = (is: boolean) => {
    isBusy = is;
    for (const one of [send, old, back]) able(one, !is);
  };
  /** The dollars in their own account on Stellar. */
  let away = 0n;
  let isRead = false;
  let shown: Parameters<typeof show> = [undefined, 0n, false];

  /** `xlms` is what is left from when the game was played in XLM. `isOffered` is false for one who has hardly played. */
  function show(money: bigint | undefined, xlms: bigint, isOffered: boolean) {
    shown = [money, xlms, isOffered];
    const at = document.activeElement as HTMLElement | null;
    const isHere = at === $("cash") || out.contains(at);
    // Less than a cent would read as nothing.
    const some = money !== undefined && money >= DOLLAR / 100n;
    const isAway = away >= DOLLAR / 100n;
    $("cash").hidden = !signIn.who || !(xlms || (some && isOffered) || isAway || isBusy);
    $("cash").textContent = some || xlms ? "Cash out" : "Bring back";
    if ($("cash").hidden) out.hidden = true;
    $("sum").textContent = some ? `Cash out ${dollars(money)}` : xlms ? "Cash out" : "Your test dollars";
    $("where").hidden = !some && !xlms;
    $("away").hidden = back.hidden = !isAway;
    $("there").textContent = dollars(away);
    if (signIn.who) $("to").textContent = brief(signIn.who.address);
    send.hidden = !some;
    old.hidden = !xlms;
    old.textContent = `Send ${xlm(xlms)} XLM from before`;
    if (isHere && $("cash").hidden) toNotice();
    else if (isHere && at!.hidden) $("stay").focus();
  }

  /** Reads what their account on Stellar has. */
  async function look() {
    if (!signIn.who) return;
    isRead = false;
    away = await me.outside();
    isRead = true;
    show(...shown);
  }

  /** After the panel has closed by itself. */
  function goOn(wasHere: boolean) {
    busy(false);
    step("");
    show(...shown);
    if (wasHere) $("cash").hidden ? toNotice() : $("cash").focus();
    done();
  }

  async function bring() {
    if (isBusy) return;
    busy(true);
    let wasHere = false;
    try {
      const who = await signIn.need();
      step(who.how === "wallet" ? "Approve it in your wallet" : "Approve it with your passkey");
      const sum = away;
      const hash = await me.bringBack(await who.signer(), sum);
      log(`${dollars(sum)} on its way back`, isTestnet ? `https://testnet.steexp.com/tx/${hash}` : undefined);
      wasHere = out.contains(document.activeElement);
      out.hidden = true;
      away = 0n;
    } catch (e) {
      console.error(e);
      say(me.isComing && !(e instanceof NotTaken || e instanceof WalletError) ? "No answer yet. Press it again to go on: it isn't sent twice." : whyNotReady(e, "That did not go through, and nothing was sent. Try again."));
      look().catch(console.warn);
    } finally {
      goOn(wasHere);
    }
  }

  async function leave(isOld: boolean) {
    if (isBusy) return;
    busy(true);
    let [sending, wasHere] = [false, false];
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
      const paid = () => {
        if (line) line.textContent = `${sum} is on Stellar`;
        look().catch(console.warn);
      };
      const amount = await (isOld ? me.cashOutOld(paid) : me.cashOutDollars(paid));
      sum = isOld ? `${xlm(amount)} XLM` : dollars(amount);
      line = log(`${sum} on its way to ${to}`, isTestnet ? pageOf(who.address) : undefined);
      wasHere = out.contains(document.activeElement);
      out.hidden = true;
      sent();
    } catch (e) {
      console.error(e);
      say(sending ? whyNotSent(e) : whyNotReady(e));
    } finally {
      goOn(wasHere);
    }
  }

  $("cash").onclick = () => {
    out.hidden = !out.hidden;
    if (!out.hidden) look().catch(console.warn);
    if (!out.hidden) [send, old, back, $("stay")].find((one) => !one.hidden && !(one as HTMLButtonElement).disabled)!.focus();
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
  back.onclick = () => void bring();
  return { show, look, get isBusy() { return isBusy; }, get isRead() { return isRead; } };
}

function whyNotSent(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNotReady(e: unknown, otherwise = "Your account is not ready yet, and nothing was sent. Try again.") {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return "You did not approve it, so nothing was sent.";
  if (e instanceof NoAnswer || String(e).includes("cannot say whether")) return "Stellar doesn't say whether that went through. Look at your balance before you send it again.";
  if (String(e).includes("did not sign this transaction")) return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you logged in with.";
  return otherwise;
}
