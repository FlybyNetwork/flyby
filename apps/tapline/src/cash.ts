// The way out: the button in the header, and what it opens.

import { type Flyby, NoAnswer, NotTaken, refusal } from "@flyby/sdk";
import { able, toNotice, whyNot } from "../../buttons.ts";
import { Told, xlm } from "../../money.ts";
import { pageOf, type SignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { DOLLAR, dollars } from "./market.ts";
import type { Player } from "./player.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const step = (text: string) => { $("step").textContent = text; };

interface Page {
  /** What went wrong. */
  say: (text: string) => void;
  /** What left, and where to look at it. Gives what shows it, to be told once it is there, and to hold the keyboard's place. */
  log: (text: string, link?: string) => HTMLElement;
  sent: () => void;
  /** It is over, either way. */
  done: () => void;
}

/** Everything leaves to the account that signed in, and nothing here asks where to. */
export function startCash({ status: { network, tokens } }: Pick<Flyby, "status">, me: Player, signIn: SignIn, { say, log, sent, done }: Page, pay = payable) {
  const out = $("out");
  const [send, old, back] = [$<HTMLButtonElement>("send"), $<HTMLButtonElement>("old"), $<HTMLButtonElement>("back")];
  const isTestnet = network.passphrase.startsWith("Test");
  let isBusy = false;
  let isHearing = false;
  const busy = (is: boolean) => {
    isBusy = is;
    for (const one of [send, old, back]) able(one, !is);
  };
  /** The dollars in their own account on Stellar. */
  let away = 0n;
  let isRead = false;
  /** The latest read or transfer decides, whichever answer comes last. */
  let latest = 0;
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
    old.textContent = `Send the ${xlm(xlms)} XLM you had before`;
    if (isHere && $("cash").hidden) toNotice();
    else if (isHere && at!.hidden) $("stay").focus();
  }

  /** Reads what their account on Stellar has. */
  async function read() {
    const mine = ++latest;
    if (!signIn.who) return;
    isRead = false;
    const sum = await me.outside();
    if (mine !== latest) return;
    away = sum;
    isRead = true;
    show(...shown);
  }

  async function look() {
    await read();
    await hear();
  }

  /** With nothing left there, no button would tell what became of the last transfer. */
  async function hear() {
    if (isBusy || isHearing || !back.hidden || !me.isComing) return;
    isHearing = true;
    try {
      const landed = await me.hear();
      if (!landed) return;
      told(landed.hash, landed.sum, true);
      done();
    } catch (e) {
      if (!isLost(e)) throw e;
      say(whyNot(e));
    } finally {
      isHearing = false;
    }
  }

  function told(hash: string, sum: bigint, isEarlier: boolean) {
    if (isEarlier) say(`The ${dollars(sum)} you sent before went through.`);
    return log(`${dollars(sum)} ${isEarlier ? "from before went through" : "on its way back"}`, isTestnet ? `https://testnet.steexp.com/tx/${hash}` : undefined);
  }

  /** Closes the panel. The keyboard goes to the line that says where the money is, if it was in here. */
  function close(line: HTMLElement) {
    const isHere = out.contains(document.activeElement);
    out.hidden = true;
    if (!isHere) return;
    line.focus({ preventScroll: true });
    // Some screens have no room for the line.
    if (document.activeElement !== line) toNotice();
  }

  function goOn() {
    busy(false);
    step("");
    show(...shown);
    done();
  }

  async function bring() {
    if (isBusy) return;
    busy(true);
    try {
      const who = await signIn.need();
      step(who.how === "wallet" ? "Approve it in your wallet" : "Approve it with your passkey");
      const { hash, sum, isEarlier } = await me.bringBack(await who.signer(), away);
      const line = told(hash, sum, isEarlier);
      latest++;
      away = 0n;
      if (isEarlier) await look().catch(console.warn);
      // What is left takes another press.
      if (away < DOLLAR / 100n) close(line);
    } catch (e) {
      console.error(e);
      const isOpen = me.isComing && !(e instanceof Told || e instanceof NotTaken || e instanceof WalletError);
      say(isOpen ? "No answer yet. Press it again to continue. It won't be sent twice." : whyNotReady(e, "That didn't go through, and nothing was sent. Try again."));
      read().then(() => {
        if (isOpen && back.hidden) say("No answer yet. Your balance shows it once it has arrived.");
        return hear();
      }).catch(console.warn);
    } finally {
      goOn();
    }
  }

  async function leave(isOld: boolean) {
    if (isBusy) return;
    busy(true);
    let sending = false;
    try {
      const who = await signIn.need();
      const to = brief(who.address);
      await pay(network, who, isOld ? tokens[0]!.stellar : me.token, step);
      // They went back to playing meanwhile, and taps went on.
      if (out.hidden) throw new Told("Nothing was sent. Your account is ready for it now.");
      if (!(isOld ? await me.balance() : (await me.funds()).held)) throw new Told("There is nothing to send right now.");
      sending = true;
      step(`Sending it to ${to}`);
      let line: HTMLElement | undefined;
      let sum = "";
      const paid = () => {
        if (line) line.textContent = `${sum} is on Stellar`;
        look().catch(console.warn);
      };
      const amount = await (isOld ? me.cashOutOld(paid) : me.cashOutDollars(paid));
      sum = isOld ? `${xlm(amount)} XLM` : dollars(amount);
      line = log(`${sum} on its way to ${to}`, isTestnet ? pageOf(who.address) : undefined);
      close(line);
      sent();
    } catch (e) {
      console.error(e);
      say(sending ? whyNotSent(e) : whyNotReady(e));
    } finally {
      goOn();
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
  return {
    show, look,
    get isBusy() { return isBusy; },
    /** Nothing was there yet, or it could not be read. A cash-out from before a reload may still be on its way. */
    get looksAgain() { return !isRead || !away; },
  };
}

function whyNotSent(e: unknown) {
  if (e instanceof NotTaken || e instanceof Told) return whyNot(e);
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

/** Stellar no longer knows the transaction. */
const isLost = (e: unknown) => String(e).includes("cannot say whether");

function whyNotReady(e: unknown, otherwise = "Your account isn't ready yet, and nothing was sent. Try again.") {
  const isKnown = [Told, NotTaken, NoAnswer, WalletError].some((kind) => e instanceof kind) || isLost(e) || String(e).includes("did not sign this transaction");
  return isKnown ? whyNot(e) : otherwise;
}
