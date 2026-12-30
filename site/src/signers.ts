// Tells whoever has tokens or records on a session that its operator has announced new signing keys.

import { openHub, type Status } from "@flyby/sdk";
import type { Client as Hub, Operator, SignerChange } from "@flyby/sdk/bindings/stellar/hub/index.js";
import type { Entry } from "./ledger.ts";
import { hasMoved, isSession, lastPlace, type Place, remember } from "./last.ts";

/** How many ledgers the new keys have to take over, as in stellar/hub/src/lib.rs. */
export const OPEN = 103_680;
const LEDGER_MS = 5000;
const EVERY_MS = 30_000;
/** One failure after a good answer is only a busy server. */
const FAILURES = 3;

type Keys = { signers: Uint8Array[]; threshold: number };
/** Announcing the present keys calls off another change. */
function isSame(a: Keys, b: Keys) {
  const list = ({ signers, threshold }: Keys) => [threshold, ...signers.map((key) => [...key].join())].join(";");
  return list(a) === list(b);
}

/** What to say about an operator's last change of keys at a ledger. Nothing once it's over, or if it only calls off another. */
export function changeText(change: SignerChange | undefined, present: Operator, ledger: number, now = Date.now()) {
  if (change?.from == null || ledger >= change.from + OPEN) return "";
  if (isSame(change, present)) return "";
  const at = (then: number) => {
    const time = new Date(now + (then - ledger) * LEDGER_MS);
    return `ledger ${then.toLocaleString("en")}, about ${time.toLocaleString("en", { day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}`;
  };
  return ledger < change.from
    ? `This session's operator has announced new signing keys. They can take over from ${at(change.from)}. If you don't trust the change, withdraw before then.`
    : `This session's operator has announced new signing keys, and they can take over at any moment until ${at(change.from + OPEN)}. If you don't trust the change, withdraw now.`;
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

/** Marks each announcement that a later one replaced at once, and then those that only call off another. Whether there are new ones of those. */
export async function markChanges(entries: Entry[], ledger: number, hub: Pick<Hub, "operator">, operator: number) {
  const changes = entries.filter((e) => e.name === "signers_changing");
  for (const e of changes.slice(0, -1)) e.fields.replaced = true;
  // Before its keys can take over, the hub still has those it was made with.
  const open = changes.filter((e) => e.fields.calledOff === undefined && ledger < (e.fields.from as number));
  if (!open.length) return false;
  const present = (await hub.operator({ operator })).result.unwrap();
  for (const e of open) e.fields.calledOff = isSame(e.fields as unknown as Keys, present);
  return open.some((e) => e.fields.calledOff);
}

/** Shows it in `line` for as long as the page is open. */
export async function watchChange(line: HTMLElement, onSession: (take: (session?: { status: Status }) => void) => void) {
  let place: Place | undefined;
  let saved: Place | undefined;
  let left = 1;
  // It is stopped while its keys are changed, and its hub still says so.
  onSession((s) => {
    if (!s) return void (place ?? lastPlace().then((last) => (place ??= last)));
    // What the operator before announced isn't this one's.
    if (place && !isSession(place, s.status)) [line.textContent, line.hidden, left] = ["", true, 1];
    place = s.status;
    if (saved && !hasMoved(saved, place)) return;
    saved = place;
    remember(s.status);
  });
  for (;;) {
    const asked = document.hidden ? undefined : place;
    if (asked) {
      try {
        const text = await readChange(openHub(asked.network, asked.hub), asked.operator);
        if (!isSession(asked, place!)) continue;
        line.textContent = text;
        left = FAILURES;
      } catch (e) {
        console.warn("The hub can't be asked about new keys:", e);
        if (!isSession(asked, place!)) continue;
        // What was announced still holds.
        if (--left <= 0 && !line.textContent) line.textContent = "Stellar isn't answering, so this page can't tell whether the operator has announced new signing keys.";
      }
      line.hidden = !line.textContent;
    }
    await new Promise((done) => setTimeout(done, asked ? EVERY_MS : 1000));
  }
}
