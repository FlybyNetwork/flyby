// What Stellar has of the market, read from Stellar itself and not from the session.

import { type Flyby, openRpc, readOptions, TOKEN } from "@flyby/sdk";
import { Client as Home, type Market } from "@flyby/sdk/bindings/stellar/exchange/index.js";
import { type Commit, newestCommit, type Server } from "../../commits.ts";
import { count } from "./amount.ts";

/** One read of it. All of this belongs together. */
export interface Kept {
  /** Nothing before the first save. */
  market?: Market;
  /** What brought it there, if that is sure. */
  commit?: Commit;
  /** The ledger it was read at, and when that was. */
  ledger: number;
  at: number;
}

/** Reads it anew, or leaves what is `shown`, as Stellar's servers aren't all equally far and one can still have an older market. */
export async function readKept({ status }: Pick<Flyby, "status">, home: string, shown?: Kept, contract: Pick<Home, "market"> = new Home({ ...readOptions(status.network), contractId: home }), server: Server = openRpc(status.network)): Promise<Kept> {
  const at = Date.now();
  const read = await contract.market();
  const market = read.result.unwrap() ?? undefined;
  const { latestLedger: ledger } = read.simulation as { latestLedger: number };
  if (shown && (ledger < shown.ledger || (market?.at ?? 0n) < (shown.market?.at ?? 0n))) return shown;
  if (!market || (shown?.commit && shown.market?.at === market.at)) return { market, commit: shown?.commit, ledger, at };
  let seen = 0;
  const getEvents: Server["getEvents"] = async (asked) => {
    const page = await server.getEvents(asked);
    seen = page.latestLedger;
    return page;
  };
  // Without it the market is still worth showing.
  const commit = await newestCommit(status, home, ledger, { getEvents }).catch((e) => void console.warn("Could not find the commit:", e));
  // A server that is behind may not know the newest one yet.
  return { market, commit: seen < ledger ? undefined : commit, ledger, at };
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
