// What Stellar has of the market, read from Stellar itself and not from the session.

import { type Flyby, readOptions, TOKEN } from "@flyby/sdk";
import { Client as Home, type Market } from "@flyby/sdk/bindings/stellar/exchange/index.js";
import { type Commit, newestCommit, type Server } from "../../commits.ts";
import { count } from "./amount.ts";

export interface Kept {
  /** Nothing before the first save. */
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

/** Hundredths only of the small ones, and never more than there is. */
function short(amount: bigint) {
  const hundredths = Number((amount * 100n) / TOKEN);
  if (amount && !hundredths) return "under 0.01";
  return hundredths < 100_000 && hundredths % 100 ? count(hundredths / 100, 2) : count(Math.floor(hundredths / 100));
}

/** The market's rows on the page, from top to bottom. */
export const rowsOf = (m: Market) => [
  m.trades ? (Number(m.last) / Number(TOKEN)).toFixed(5) : "None yet",
  m.trades.toLocaleString("en"),
  `${short(m.base_held)} / ${short(m.base_owed)}`,
  `${short(m.quote_held)} / ${short(m.quote_owed)}`,
];

export function agoOf(seconds: number) {
  if (seconds < 90) return `${Math.max(0, Math.round(seconds))} s ago`;
  return seconds < 5400 ? `${Math.round(seconds / 60)} min ago` : `${Math.round(seconds / 3600)} h ago`;
}
