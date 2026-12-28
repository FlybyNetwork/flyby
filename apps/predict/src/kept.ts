// What Stellar has of the market, read from Stellar itself and not from the session.

import { type Flyby, openRpc, readOptions } from "@flyby/sdk";
import { Client as Home, type Market } from "@flyby/sdk/bindings/stellar/predict/index.js";
import type { rpc } from "@stellar/stellar-sdk";
import { xlm } from "../../money.ts";
import { type Commit, newestCommit, type Server } from "../../commits.ts";

export interface Kept {
  /** Nothing before the first round with bets. */
  market?: Market;
  commit?: Commit;
}

export async function readKept({ status }: Pick<Flyby, "status">, home: string, contract: Pick<Home, "market"> = new Home({ ...readOptions(status.network), contractId: home }), server?: Server): Promise<Kept> {
  const read = await contract.market();
  const market = read.result.unwrap() ?? undefined;
  const { latestLedger } = read.simulation as { latestLedger: number };
  // Without it the market is still worth showing.
  const commit = await newestCommit(status, home, latestLedger, server).catch((e) => void console.warn("Could not find the commit:", e));
  return { market, commit };
}

/** How many seconds a Stellar ledger took on average, over all that the network's server still has: about a week on testnet. */
export async function ledgerSeconds(network: Flyby["status"]["network"], server: Pick<rpc.Server, "getTransaction"> = openRpc(network)) {
  // Any answer tells the times, also that there is no such transaction.
  const { latestLedger, oldestLedger, latestLedgerCloseTime, oldestLedgerCloseTime } = await server.getTransaction("0".repeat(64));
  const [ledgers, seconds] = [latestLedger - oldestLedger, Number(latestLedgerCloseTime) - Number(oldestLedgerCloseTime)];
  return ledgers > 0 && seconds > 0 ? seconds / ledgers : undefined;
}

/** The rows on the page, from top to bottom. */
export const rowsOf = ({ played, ups, downs, held, owed }: Market) => [
  `${played.toLocaleString("en")}, ${ups.toLocaleString("en")} up and ${downs.toLocaleString("en")} down`,
  `${xlm(held)} / ${xlm(owed)} XLM`,
];

/** The rounds that Stellar keeps, newest first, with both prices of each. */
export function roundsOf({ rounds }: Market, named: (round: bigint) => string) {
  const dollars = (price: bigint) => (Number(price) / 1e8).toLocaleString("en", { style: "currency", currency: "USD" });
  return rounds.map(({ number, start, end, outcome }) => `${named(number)}: ${["up", "down", "given back"][outcome]}${start && end ? `, ${dollars(start)} to ${dollars(end)}` : ""}`);
}

export function ago(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds} s ago` : seconds < 5400 ? `${Math.round(seconds / 60)} min ago` : `${Math.round(seconds / 3600)} h ago`;
}
