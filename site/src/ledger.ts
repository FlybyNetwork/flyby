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

/** About an hour of ledgers. */
const BACK = 720;
const PAGE = 200;

/** Reads the last hour, then keeps up. `take` also gets the latest ledger. */
export async function readHub(
  network: StellarNetwork,
  hub: string,
  take: (entries: Entry[], ledger: number) => void,
) {
  const rpc = openRpc(network);
  const filters = [{ type: "contract" as const, contractIds: [hub] }];
  let cursor: string | undefined;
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
      const entries = page.events.map((e): Entry => {
        const [name, , about] = e.topic.map((t) => scValToNative(t));
        return {
          id: e.id,
          name: String(name),
          tx: e.txHash,
          ledger: e.ledger,
          at: new Date(e.ledgerClosedAt),
          about: about && String(about),
          fields: scValToNative(e.value) ?? {},
        };
      });
      take(entries, page.latestLedger);
    } catch (e) {
      console.warn("Could not read Stellar, trying again:", e);
    }
    if (!full) await new Promise((done) => setTimeout(done, 2500));
  }
}
