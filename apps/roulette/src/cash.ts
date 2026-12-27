// The way out: the button in the header, and the choice of an account it opens.

import { addressOf, type Flyby, needsMemo, NotTaken, refusal, TOKEN } from "@flyby/sdk";
import { $ } from "../../buttons.ts";
import { passkey } from "../../passkey.ts";
import { isTrusting, trust } from "../../trust.ts";
import { connect, WalletError } from "../../wallet.ts";
import type { Player } from "./player.ts";
import { DOLLAR, dollars } from "./table.ts";

const WALLET_LOOK = {
  background: "#0f1011",
  "background-secondary": "#1a1b1e",
  "foreground-strong": "#f7f8f8",
  foreground: "#f7f8f8",
  "foreground-secondary": "#8a8f98",
  primary: "#f7f8f8",
  "primary-foreground": "#08090a",
  border: "#34363c",
  "border-radius": "6px",
  "font-family": '"Geist Variable", sans-serif',
};
/** Where money can go: an account behind a passkey, one in a wallet, or one whose key this page has. */
type How = "passkey" | "wallet" | "test";

const brief = (account: string) => `${account.slice(0, 4)}…${account.slice(-4)}`;
const step = (text: string) => { $("step").textContent = text; };

/** `sent` is told once dollars left. Returns what shows how much there is to cash out. */
export function startCash(flyby: Flyby, me: Player, say: (text: string, link?: { href: string; text: string }) => void, sent: () => void) {
  const { network } = flyby.status;
  const isTestnet = network.passphrase.startsWith("Test");
  const out = $("out");
  let busy = false;
  let held = 0n;

  function show(now = held) {
    held = now;
    // Less than a cent would read as nothing.
    const some = held >= DOLLAR / 100n;
    $<HTMLButtonElement>("cash").hidden = !some && !busy;
    $("sum").textContent = `Cash out ${dollars(held)}`;
    $("again").hidden = !me.payee;
    if (me.payee) $("again").textContent = `Send it to ${brief(me.payee)}`;
  }

  /** An account of the player's own that can be paid the table's dollars. */
  async function accountOf(how: How) {
    if (how === "passkey") {
      step("Making an account that only you can spend from, with a passkey");
      return (await passkey(network, "Roulette", 100n * TOKEN)).address;
    }
    if (how === "wallet") step("Pick your wallet");
    const owner = how === "wallet" ? await connect(WALLET_LOOK) : me.own;
    const account = addressOf(owner);
    step(`Looking up ${brief(account)}`);
    if (await needsMemo(network, account)) throw new NotTaken("That address needs a memo, which a cash-out cannot carry. Use an account of your own, not an exchange's");
    await trust(network, owner, me.token, () => step("Approve one thing in your wallet: that your account may hold TESTUSD, the test dollar"));
    return account;
  }

  /** Sends all dollars, to an account picked now or to the one from before. */
  async function send(how?: How) {
    if (busy) return;
    busy = true;
    const choices = [...out.querySelectorAll<HTMLButtonElement>("button:not(#stay)")];
    for (const button of choices) button.disabled = true;
    let sending = false;
    try {
      let to = me.payee;
      if (how) {
        me.payee = to = await accountOf(how);
        // They went back to the table meanwhile.
        if (out.hidden) throw new NotTaken(`Your account ${brief(to)} is ready, and nothing was sent. "Cash out" sends to it`);
        if (!(await me.funds()).held) throw new NotTaken("Your account is ready, but there is nothing to send right now");
      } else if (!(await isTrusting(network, to!, me.token))) {
        me.payee = undefined;
        throw new NotTaken(`${brief(to!)} does not hold test dollars any more, so nothing was sent. Pick where they go again`);
      } else if (out.hidden) throw new NotTaken("Nothing was sent");
      sending = true;
      step(`Sending it to ${brief(to!)}`);
      const link = isTestnet ? { href: `https://stellar.expert/explorer/testnet/${to!.startsWith("C") ? "contract" : "account"}/${to}`, text: "See the account" } : undefined;
      let sum = "";
      const amount = await me.cashOutDollars(to!, () => say(`${sum} has arrived at ${brief(to!)} on Stellar.`, link));
      sum = dollars(amount);
      say(`${sum} is on its way to ${brief(to!)} on Stellar.`, link);
      out.hidden = true;
      sent();
    } catch (e) {
      console.error(e);
      say(sending ? whyNotSent(e) : whyNoAccount(e, how));
    } finally {
      busy = false;
      step("");
      for (const button of choices) button.disabled = false;
      show();
    }
  }

  $("passkey").hidden = !isTestnet || !("PublicKeyCredential" in window);
  $("connect").hidden = !isTestnet;
  $("test").hidden = isTestnet;
  $("cash").onclick = () => {
    out.hidden = !out.hidden;
    if (!out.hidden) out.querySelector<HTMLElement>("button:not([hidden], :disabled)")?.focus();
  };
  $("stay").onclick = () => {
    out.hidden = true;
    $("cash").focus();
  };
  out.onkeydown = (e) => {
    if (e.key === "Escape") $("stay").click();
  };
  $("again").onclick = () => void send();
  $("passkey").onclick = () => void send("passkey");
  $("connect").onclick = () => void send("wallet");
  $("test").onclick = () => void send("test");
  return show;
}

function whyNotSent(e: unknown) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (refusal(e)) return "The cash-out was refused. Your balance is untouched.";
  return "No answer to the cash-out. Your balance will show whether it went through.";
}

function whyNoAccount(e: unknown, how?: How) {
  if (e instanceof NotTaken) return `${e.message}.`;
  if (e instanceof WalletError) return how === "passkey" ? "You did not confirm it on your device, so nothing was sent." : "You did not approve it in a wallet, so nothing was sent.";
  if (String(e).includes("did not sign this transaction")) return "Your wallet signed for another account or network, so nothing was sent. Set it to testnet and the account you chose.";
  return "Your account is not ready yet, and nothing was sent. Try again.";
}
