import { type Flyby, openHub, openRpc } from "@flyby/sdk";
import type { rpc } from "@stellar/stellar-sdk";

/** Ledgers to look for the newest commit in: about a quarter of an hour. */
const BACK = 180;

/** The most events that are asked for at once. */
const PAGE = 200;

const from = (ledger: number) => Math.max(1, ledger - BACK);

export type Server = Pick<rpc.Server, "getEvents">;

export interface Commit { tx: string; ledger: number; at: Date }

/** The newest commit up to `ledger` of the app whose contract on Stellar is `home`, if there was one lately. */
export const newestCommit = async (...of: Parameters<typeof lateCommits>): Promise<Commit | undefined> => (await lateCommits(...of)).findLast((one) => one.ledger <= of[2]);

/** All commits of that app in the last quarter of an hour, oldest first. */
export async function lateCommits({ network, hub, operator }: Flyby["status"], home: string, ledger: number, server: Server = openRpc(network)): Promise<Commit[]> {
  const topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: home })];
  const filters = [{ type: "contract" as const, contractIds: [hub], topics }];
  const all: rpc.Api.EventResponse[] = [];
  for (let page: rpc.Api.GetEventsResponse | undefined; !page || page.events.length === PAGE; all.push(...page.events)) {
    page = await server.getEvents({ filters, limit: PAGE, ...(page ? { cursor: page.cursor } : { startLedger: from(ledger) }) });
  }
  return all.map(({ txHash, ledger, ledgerClosedAt }) => ({ tx: txHash, ledger, at: new Date(ledgerClosedAt) }));
}

/** Since when `lateCommits` has all of them, by the first thing that happened on Stellar from there on: ledgers aren't equally fast everywhere. */
export async function lateSince({ network }: Flyby["status"], ledger: number, server: Server = openRpc(network)) {
  const { events: [first] } = await server.getEvents({ filters: [], startLedger: from(ledger), limit: 1 });
  return first && new Date(first.ledgerClosedAt);
}
