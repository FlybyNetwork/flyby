import type { Flyby } from "@flyby/sdk";
import type { Account } from "./account.ts";
import { $ } from "./buttons.ts";
import { xlm } from "./money.ts";

let latest = 0;

/** Sends all a player has to their account on Stellar, and returns what to say of it. Once Stellar has paid, the
 * notice says that instead, unless it says something else by then. */
export async function cashOut(me: Pick<Account, "account" | "cashOut">, { status }: Pick<Flyby, "status">, again: () => Promise<unknown>) {
  const to = me.account, account = `${to.slice(0, 4)}…${to.slice(-4)}`;
  const mine = ++latest;
  let paid!: () => void;
  const there = new Promise<void>((done) => (paid = done));
  const sum = `${xlm(await me.cashOut(to, paid))} XLM`;
  await again();
  const going = `${sum} is on its way to ${account} on Stellar.`;
  // After a turn, as the page shows what this returns first.
  void there.then(() => setTimeout(() => {
    const notice = $("notice");
    if (mine !== latest || !["", going].includes(notice.textContent)) return;
    notice.textContent = `${sum} has arrived at ${account} on Stellar.`;
    if (!status.network.passphrase.startsWith("Test")) return;
    const look = document.createElement("a");
    look.href = `https://testnet.steexp.com/${to.startsWith("C") ? "contract" : "account"}/${to}`;
    look.target = "_blank";
    look.rel = "noopener";
    look.textContent = "See the account";
    notice.append(" ", look);
  }));
  return going;
}
