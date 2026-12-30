// The hub's events, read from Stellar itself rather than from the gateway.

import { openRpc, type StellarNetwork } from "@flyby/sdk";
import { scValToNative } from "@stellar/stellar-sdk";

export interface Entry {
  id: string;
  name: string;
  tx: string;
  ledger: number;
  at: Date;
  /** The contract or token it is about. */
  about?: string;
  fields: Record<string, unknown>;
}

/** So many ledgers are read back: about an hour on testnet, and less where they close quicker. */
export const BACK = 720;
const PAGE = 200;

/** Reads one operator's events of the last `BACK` ledgers, then keeps up. `take` also gets
 * the latest ledger, and whether that was all there is so far. */
export async function readHub(
  { network, hub, operator }: { network: StellarNetwork; hub: string; operator: number },
  take: (entries: Entry[], ledger: number, all: boolean) => void,
  rpc: Pick<ReturnType<typeof openRpc>, "getHealth" | "getEvents"> = openRpc(network),
) {
  const filters = [{ type: "contract" as const, contractIds: [hub] }];
  let cursor: string | undefined;
  let last = "";
  for (;;) {
    let full = false;
    try {
      const from = async () => {
        const { oldestLedger, latestLedger } = await rpc.getHealth();
        return { startLedger: Math.max(oldestLedger, latestLedger - BACK) };
      };
      const page = await rpc.getEvents({
        filters,
        limit: PAGE,
        ...(cursor ? { cursor } : await from()),
      });
      cursor = page.cursor;
      full = page.events.length === PAGE;
      const entries = page.events.flatMap((e): Entry[] => {
        const [name, whose, about] = e.topic.map((t) => scValToNative(t));
        if (whose !== operator || e.id <= last) return [];
        return [{
          id: e.id,
          name: String(name),
          tx: e.txHash,
          ledger: e.ledger,
          at: new Date(e.ledgerClosedAt),
          about: about && String(about),
          fields: scValToNative(e.value) ?? {},
        }];
      });
      const end = page.events.at(-1)?.id ?? last;
      // Reading again from the start must not move it back.
      if (end > last) last = end;
      take(entries, page.latestLedger, !full);
    } catch (e) {
      console.warn("Could not read Stellar, trying again:", e);
      // The server forgets old ledgers, and a cursor into them with them.
      cursor = undefined;
    }
    if (!full) await new Promise((done) => setTimeout(done, 2500));
  }
}
