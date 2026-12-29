// What pages do with a record that is lent to a session, whatever is in it.

import { type Flyby, openHub, openRpc, type StellarNetwork, until } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { Told } from "./money.ts";

/** The test keys that this browser has for the contract `home`: an account on Stellar and a key on the session. Made once and kept, as only
 * they get back what was lent. */
export function keysFor(home: string) {
  const at = `test-keys ${home}`;
  const kept: { owner: string; player: number[] } = JSON.parse(localStorage.getItem(at) ?? "null")
    ?? { owner: Keypair.random().secret(), player: [...crypto.getRandomValues(new Uint8Array(32))] };
  localStorage.setItem(at, JSON.stringify(kept));
  return { owner: Keypair.fromSecret(kept.owner), player: Uint8Array.from(kept.player) };
}

/** What the hub keeps of a record of `home` while it is lent, by whichever session. Needs nothing of one. */
export async function recordOf({ network, hub }: { network: StellarNetwork; hub: string }, home: string, key: Uint8Array) {
  return (await openHub(network, hub).record({ app: home, key })).result;
}
type Held = Awaited<ReturnType<typeof recordOf>> | undefined;

/** About how long a ledger takes. */
const LEDGER_S = 5;

/** Whether a record is lent, and as which loan, was asked to come home, whether its contract's `rollback` would work, and if not, in how
 * many seconds about. */
export async function standing(network: StellarNetwork, record: Held) {
  const from = record?.rollback_from;
  const ledgers = from ? from - (await openRpc(network).getLatestLedger()).sequence : 0;
  return { away: !!record, delegation: record?.delegation, asked: !!from, late: !!from && ledgers <= 0, wait: Math.max(0, ledgers) * LEDGER_S };
}

/** The number of a record that is still on the session, to go on with. Nothing once it is home. */
export async function stillThere(flyby: Pick<Flyby, "arrived" | "status">, record: () => Promise<Held>) {
  const held = await record();
  if (!held) return;
  // Its number means another record here.
  if (held.operator !== flyby.status.operator) throw new Told("Another session has it. Bring it home first.");
  const isHome = async () => (await record())?.delegation !== held.delegation;
  if (held.rollback_from) {
    // It was asked to come home, so the session lets go of it any moment.
    await until(500, isHome);
    return;
  }
  return (await flyby.arrived(held.delegation, isHome)) ? held.delegation : undefined;
}

/** Asks for a record and waits until it is home, or finds that it is. One that the session didn't give back in time is taken back, as it
 * last reached Stellar. `wasUp` if this page had it on the session. */
export async function bringHome(
  isAway: () => Promise<boolean>, wasUp: boolean, ask: () => Promise<unknown>,
  { loan, takeBack }: { loan: () => ReturnType<typeof standing>; takeBack: () => Promise<unknown> },
) {
  // A server of Stellar's that is behind may not know yet that it left.
  for (let looks = wasUp ? 3 : 1; looks-- > 0; ) {
    if (await isAway()) {
      if ((await loan()).late) return void (await takeBack());
      await ask();
      return until(1000, async () => !(await isAway())).catch(async (e) => {
        const { asked, wait } = await loan();
        throw asked ? new Told(`The session hasn't given it back yet. Try again in about ${Math.ceil(wait / 60)} min, and Stellar takes it back without the session.`) : e;
      });
    }
    if (looks) await new Promise((done) => setTimeout(done, 2000));
  }
}
