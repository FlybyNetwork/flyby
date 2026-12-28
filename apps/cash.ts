import type { Flyby } from "@flyby/sdk";
import type { Account } from "./account.ts";
import { $ } from "./buttons.ts";
import { xlm } from "./money.ts";

let latest = 0;

/** Sends all a player has to their account on Stellar, and returns what to say of it. Once Stellar has paid, the
 * notice says that instead, unless it says something else by then. A page that gives `tell` gets it instead, to say when it likes. */
export async function cashOut(me: Pick<Account, "account" | "cashOut">, { status }: Pick<Flyby, "status">, again: () => Promise<unknown>, tell?: (...what: (string | Node)[]) => void) {
  const to = me.account, account = `${to.slice(0, 4)}…${to.slice(-4)}`;
  const mine = ++latest;
  let paid!: () => void;
  const there = new Promise<void>((done) => (paid = done));
  const sum = `${xlm(await me.cashOut(to, paid))} XLM`;
  await again();
  const going = `${sum} is on its way to ${account} on Stellar.`;
  // After a turn, as the page shows what this returns first.
  void there.then(() => setTimeout(() => {
    const notice = $("notice"), arrived = `${sum} has arrived at ${account} on Stellar.`;
    if (mine !== latest || (!tell && !["", going].includes(notice.textContent))) return;
    tell ??= (text, ...more) => ((notice.textContent = text as string), more.length && notice.append(...more));
    if (!status.network.passphrase.startsWith("Test")) return tell(arrived);
    const look = document.createElement("a");
    look.href = `https://testnet.steexp.com/${to.startsWith("C") ? "contract" : "account"}/${to}`;
    look.target = "_blank";
    look.rel = "noopener";
    look.textContent = "See the account";
    tell(arrived, " ", look);
  }));
  return going;
}
