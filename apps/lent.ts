// What pages do with a record that is lent to a session, whatever is in it.

import { type Flyby, openRpc, type StellarNetwork, until } from "@flyby/sdk";

type Held = Awaited<ReturnType<Flyby["record"]>>;
/** About how long a ledger takes. */
const LEDGER_S = 5;

/** Whether a record is lent, and by which loan, was asked to come home, whether its contract's `rollback` would work, and if not, in
 * how many seconds about. Needs nothing of a session. */
export async function standing(network: StellarNetwork, record: { delegation: bigint; rollback_from?: number | null } | null | undefined) {
  const from = record?.rollback_from;
  const ledgers = from ? from - (await openRpc(network).getLatestLedger()).sequence : 0;
  return { away: !!record, delegation: record?.delegation, asked: !!from, late: !!from && ledgers <= 0, wait: Math.max(0, ledgers) * LEDGER_S };
}

/** The number of a record that is still on the session, to go on with. Nothing once it is home. */
export async function stillThere(flyby: Pick<Flyby, "arrived">, record: () => Promise<Held>) {
  const held = await record();
  if (!held) return;
  const isHome = async () => (await record())?.delegation !== held.delegation;
  if (held.rollback_from) {
    // It was asked to come home, so the session lets go of it any moment.
    await until(500, isHome);
    return;
  }
  return (await flyby.arrived(held.delegation, isHome)) ? held.delegation : undefined;
}

/** Asks for a record and waits until it is home, or finds that it is. `wasUp` if this page had it on the session. */
export async function bringHome(isAway: () => Promise<boolean>, wasUp: boolean, ask: () => Promise<unknown>) {
  // A server of Stellar's that is behind may not know yet that it left.
  for (let looks = wasUp ? 3 : 1; looks-- > 0; ) {
    if (await isAway()) {
      await ask();
      return until(1000, async () => !(await isAway()));
    }
    if (looks) await new Promise((done) => setTimeout(done, 2000));
  }
}
