import { type Flyby, openHub, openRpc } from "@flyby/sdk";
import type { rpc } from "@stellar/stellar-sdk";

/** Ledgers to look for the newest commit in: about a quarter of an hour. */
const BACK = 180;

export type Server = Pick<rpc.Server, "getEvents">;

export interface Commit { tx: string; ledger: number; at: Date }

/** The newest commit of the app whose contract on Stellar is `home`, if there was one lately. */
export async function newestCommit({ network, hub, operator }: Flyby["status"], home: string, ledger: number, server: Server = openRpc(network)): Promise<Commit | undefined> {
  const topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: home })];
  const { events } = await server.getEvents({ filters: [{ type: "contract", contractIds: [hub], topics }], startLedger: ledger - BACK, limit: 200 });
  const last = events.at(-1);
  return last && { tx: last.txHash, ledger: last.ledger, at: new Date(last.ledgerClosedAt) };
}
