// Tells whoever has tokens or records on a session that its operator has announced new signing keys.

import { openHub, type Status } from "@flyby/sdk";
import type { Client as Hub, Operator, SignerChange } from "@flyby/sdk/bindings/stellar/hub/index.js";

/** How many ledgers the new keys have to take over, as in stellar/hub/src/lib.rs. */
export const OPEN = 103_680;
const LEDGER_MS = 5000;
const EVERY_MS = 30_000;

/** What to say about an operator's last change of keys at a ledger. Nothing once it's over, or if it only calls off another. */
export function changeText(change: SignerChange | undefined, present: Operator, ledger: number, now = Date.now()) {
  if (change?.from == null || ledger >= change.from + OPEN) return "";
  const list = ({ signers, threshold }: { signers: Uint8Array[]; threshold: number }) => [threshold, ...signers.map((key) => [...key].join())].join(";");
  if (list(change) === list(present)) return "";
  const at = (then: number) => {
    const time = new Date(now + (then - ledger) * LEDGER_MS);
    return `ledger ${then.toLocaleString("en")}, about ${time.toLocaleString("en", { day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}`;
  };
  return ledger < change.from
    ? `This session's operator has announced new signing keys. They can take over from ${at(change.from)}. If you don't trust the change, cash out before then.`
    : `This session's operator has announced new signing keys, and they can take over at any moment until ${at(change.from + OPEN)}. If you don't trust the change, cash out now.`;
}

export async function readChange(hub: Pick<Hub, "signer_change" | "operator">, operator: number) {
  try {
    const { result, simulation } = await hub.signer_change({ operator });
    if (result?.from == null) return "";
    return changeText(result, (await hub.operator({ operator })).result.unwrap(), simulation!.latestLedger);
  } catch (e) {
    // A hub from before keys could be replaced has no such function.
    if (String(e).includes("MissingValue")) return "";
    throw e;
  }
}

/** Shows it in `line` for as long as the page is open. */
export async function watchChange(line: HTMLElement, session: () => Status | undefined) {
  let isKnown = false;
  for (;;) {
    const status = document.hidden ? undefined : session();
    if (status) {
      try {
        line.textContent = await readChange(openHub(status.network, status.hub), status.operator);
        isKnown = true;
      } catch (e) {
        console.warn("The hub can't be asked about new keys:", e);
        if (!isKnown) line.textContent = "Stellar isn't answering, so this page can't tell whether the operator has announced new signing keys.";
      }
      line.hidden = !line.textContent;
    }
    await new Promise((done) => setTimeout(done, status ? EVERY_MS : 1000));
  }
}
