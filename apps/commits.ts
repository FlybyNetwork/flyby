import { type Flyby, openHub, openRpc } from "@flyby/sdk";
import type { rpc } from "@stellar/stellar-sdk";

/** Ledgers to look for the newest commit in: about a quarter of an hour. */
const BACK = 180;

export type Server = Pick<rpc.Server, "getEvents">;

export interface Commit { tx: string; ledger: number; at: Date }

/** The newest commit of the app whose contract on Stellar is `home`, if there was one lately. */
export const newestCommit = async (...of: Parameters<typeof lateCommits>): Promise<Commit | undefined> => (await lateCommits(...of)).at(-1);

/** All commits of that app in the last quarter of an hour, oldest first. */
export async function lateCommits({ network, hub, operator }: Flyby["status"], home: string, ledger: number, server: Server = openRpc(network)): Promise<Commit[]> {
  const topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: home })];
  const { events } = await server.getEvents({ filters: [{ type: "contract", contractIds: [hub], topics }], startLedger: Math.max(1, ledger - BACK), limit: 200 });
  return events.map(({ txHash, ledger, ledgerClosedAt }) => ({ tx: txHash, ledger, at: new Date(ledgerClosedAt) }));
}
