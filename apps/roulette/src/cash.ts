// The way out and back in: the button in the header, and what it opens.

import { type Flyby, NotTaken, refusal } from "@flyby/sdk";
import { $, toNotice, whyNot } from "../../buttons.ts";
import { Told } from "../../money.ts";
import { pageOf, type SignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { brief } from "../../who.ts";
import { isShort } from "./gift.ts";
import type { Player } from "./player.ts";
import { CENT, dollars } from "./table.ts";

const step = (text: string) => { $("step").textContent = text; };
/** A deposit that got no answer is asked about again after this long. */
const AGAIN_MS = 10_000;
/** Somebody with nothing here or there may have dollars on their way there, or a read of them failed. So their account is looked at
 * again, this often and for this long after the page opened, they signed in or cashed out. */
const [LOOK_MS, LOOKS_MS] = [20_000, 5 * 60_000];

/** `sent` is told once dollars left, and `came` once some are back. Returns what shows how much there is to cash out. */
export function startCash(
  flyby: Flyby, me: Player, signIn: SignIn, say: (text: string, link?: { href: string; text: string }) => void, sent: () => void, came: () => void,
) {
  const { network } = flyby.status;
  const isTestnet = network.passphrase.startsWith("Test");
  const out = $("out");
  const go = $<HTMLButtonElement>("send");
  const back = $<HTMLButtonElement>("bring");
  let busy = false;
  let held = 0n;
  /** In their account on Stellar, as last read. */
  let there = 0n;
  /** The newest read or deposit counts, whichever answer comes last. */
  let latest = 0;
  let [looked, isLooking] = [0, false];
  let looksUntil = Date.now() + LOOKS_MS;
  let isBringing = false;
  let next = 0;

  function show(now = held) {
    held = now;
    const some = held >= CENT;
    const more = there >= CENT && !me.comingBack;
    $("cash").hidden = !signIn.who || !(some || more || busy);
    if ($("cash").hidden && !out.hidden) {
      const isHeld = out.contains(document.activeElement);
      out.hidden = true;
      if (isHeld) toNotice();
    }
    if (!signIn.who) return;
    $("to").textContent = brief(signIn.who.address);
    // What is open stays as it is until that is done.
    if (!busy) {
      $("leave").hidden = !some;
      $("back").hidden = !more;
      $("cash").textContent = $("leave").hidden ? "Bring back" : "Cash out";
      $("sum").textContent = $("leave").hidden ? "Bring dollars back" : `Cash out ${dollars(held)}`;
      $("there").textContent = dollars(there);
    }
    // One that was approved before the page closed, or got no answer, goes on by itself.
    if (me.comingBack && !isBringing && Date.now() > next) void bring(false);
    else if ($("cash").hidden && !me.comingBack && !isLooking && Date.now() < looksUntil && Date.now() - looked > LOOK_MS) void lookThere();
  }

  /** Returns whether it could be read. */
  async function lookThere() {
    const mine = ++latest;
    if (!signIn.who) return false;
    [looked, isLooking] = [Date.now(), true];
    const now = await me.there().catch((e) => void console.warn("Could not read the account on Stellar:", e));
    if (mine !== latest) return false;
    isLooking = false;
    there = now ?? there;
    show();
    return now !== undefined;
  }

  /** Has all dollars of the account that signed in come back. If it is not `isNew` it only goes on with those on their way. */
  async function bring(isNew: boolean) {
    const { who } = signIn;
    if (isBringing || !who || (isNew && busy)) return;
    isBringing = true;
    if (isNew) busy = true;
    [go, back].forEach((one) => (one.ariaDisabled = String(busy)));
    let sum = dollars(me.comingBack);
    const tell = isNew ? step : () => {};
    let [isHeld, isMine] = [false, false];
    if (isNew) step("Getting your account on Stellar ready");
    else if (!next) say(`Your ${sum} is still on its way from Stellar.`);
    try {
      isMine = await me.bringBack(who, {
        prepare: isNew ? async () => {} : undefined,
        all: (all) => { sum = dollars(all); },
        asks: () => {
          if (out.hidden) throw new Told("Nothing was sent, as you closed this before it was ready.");
          tell(`Approve ${sum} ${who.how === "wallet" ? "in your wallet" : "with your passkey"}`);
        },
        waits: () => tell("Your other tab is at it. If it asks you to approve, do that there"),
        sent: () => tell(`${sum} is on its way to the table`),
      });
      if (isMine) {
        latest++;
        [there, looked, isLooking] = [0n, Date.now(), false];
        say(`${sum} is back at the table.`);
      } else if (isNew && await lookThere()) {
        // The other tab, which this one waited for, is done or gave up.
        say(there >= CENT ? "Your other tab didn't bring it back, so nothing came. You can try again here." : "Your other tab brought it back.");
      } else if (isNew) say("Your other tab is done. Your balance shows whether it brought anything.");
      if (isNew && (isMine || there < CENT)) {
        isHeld = out.contains(document.activeElement);
        out.hidden = true;
      }
      came();
    } catch (e) {
      console.error(e);
      next = Date.now() + AGAIN_MS;
      // One that is still kept may come.
      if (!me.comingBack) say(whyNot(e));
      else if (isNew) say(`No answer yet for your ${sum}. This page goes on asking, also if you open it again later.`);
    } finally {
      isBringing = false;
      if (isNew) busy = false;
      [go, back].forEach((one) => (one.ariaDisabled = String(busy)));
      if (isNew) step("");
      // Once all came, a server of Stellar's that is behind would show them there again.
      const read = isMine || lookThere();
      show();
      await read;
      if (isHeld) toNotice();
    }
  }

  /** Sends all dollars to the account that signed in. */
  async function send() {
    if (busy) return;
    busy = true;
    // Not `disabled`, which would take the keyboard's place away.
    [go, back].forEach((one) => (one.ariaDisabled = "true"));
    let [sending, held] = [false, false];
    try {
      const who = await signIn.need();
      const to = brief(who.address);
      await payable(network, who, me.token, step);
      // They went back to the table meanwhile.
      if (out.hidden) throw new Told("Nothing was sent. Your account is ready for it now.");
      if (!(await me.funds()).held) throw new Told("There is nothing to send right now.");
      sending = true;
      step(`Sending it to ${to}`);
      const link = isTestnet ? { href: pageOf(who.address), text: "See the account" } : undefined;
      let sum = "";
      const amount = await me.cashOutDollars(() => {
        say(`${sum} has arrived at ${to} on Stellar.`, link);
        looksUntil = Date.now() + LOOKS_MS;
        void lookThere();
      });
      sum = dollars(amount);
      looksUntil = Date.now() + LOOKS_MS;
      say(`${sum} is on its way to ${to} on Stellar.`, link);
      held = out.contains(document.activeElement);
      out.hidden = true;
      sent();
    } catch (e) {
      console.error(e);
      say(sending ? whyNotSent(e) : whyNotReady(e));
    } finally {
      busy = false;
      [go, back].forEach((one) => (one.ariaDisabled = "false"));
      step("");
      show();
      if (held) toNotice();
    }
  }

  $("cash").onclick = () => {
    out.hidden = !out.hidden;
    if (out.hidden) return;
    ($("leave").hidden ? back : go).focus();
    void lookThere();
  };
  $("stay").onclick = () => {
    out.hidden = true;
    $("cash").focus();
  };
  out.onkeydown = (e) => {
    if (e.key === "Escape") $("stay").click();
  };
  go.onclick = () => void send();
  back.onclick = () => void bring(true);
  signIn.onChange(() => {
    there = 0n;
    looksUntil = Date.now() + LOOKS_MS;
    void lookThere();
  });
  void lookThere();
  return show;
}

function whyNotSent(e: unknown) {
  if (isShort(e)) return "Your account needs a free top-up first, so nothing was sent. Try again in a minute.";
  if (e instanceof NotTaken || e instanceof Told) return whyNot(e);
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNotReady(e: unknown) {
  if (e instanceof Told || e instanceof NotTaken || e instanceof WalletError || String(e).includes("did not sign this transaction")) return whyNot(e);
  return "Your account is not ready yet, and nothing was sent. Try again.";
}
