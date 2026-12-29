import { type Flyby, openHub, openRpc } from "@flyby/sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import type { stream } from "./stream.ts";

export type Server = Pick<rpc.Server, "getEvents" | "getTransaction">;
/** The transactions of one stream on Stellar, by their hashes. */
export interface Links { terms?: string; payout?: string; end?: string }

/** The first money comes ten minutes after the terms at most, and ledgers are not evenly long. */
const BEFORE_MS = 15 * 60_000;
/** Stellar gives 200 events at once, and looks through about half a day for them. */
const PAGES = 8;

/**
 * What Stellar's servers still have of a stream, which is about a week: the terms, the payment that brought all of `total` to the
 * worker, and the end. A stream's number is its record's on the hub.
 */
export async function linksOf(
  { network, hub, operator }: Flyby["status"], { home, app }: { home: string; app: ContractAddress },
  { id, to, ends, time, since, over }: Pick<stream.v0_1.Stream, "ends" | "time" | "since" | "over"> & { id: bigint; to: string }, total: bigint | undefined,
  server: Server = openRpc(network),
): Promise<Links> {
  const { spec } = openHub(network, hub);
  // Any answer tells the times, also that there is no such transaction.
  const { latestLedger, oldestLedger, ...times } = await server.getTransaction("0".repeat(64));
  const [last, first] = [Number(times.latestLedgerCloseTime) * 1000, Number(times.oldestLedgerCloseTime) * 1000];
  const ledgerAt = (ms: number) => Math.min(latestLedger, Math.max(oldestLedger, Math.floor(latestLedger - ((last - ms) * (latestLedger - oldestLedger)) / (last - first || 1))));
  const began = Number((ends - time) / 1_000_000n);
  const MINUTE_MS = 60_000;
  /** The first one like that from a time on, or the last of those that are parts of the same. */
  async function find(name: string, topics: object, from: number, is: (data: Record<string, unknown>) => boolean, part?: string) {
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [hub], topics: [spec.eventTopicFilter(name, topics)] }];
    let cursor: string | undefined;
    let found: { txHash: string; whole: unknown } | undefined;
    for (let i = 0; i < PAGES; i++) {
      const page = await server.getEvents(cursor ? { filters, cursor, limit: 200 } : { filters, startLedger: ledgerAt(from), limit: 200 });
      for (const { topic, value, txHash } of page.events) {
        const event = spec.parseEvent(topic, value);
        if (!event || !is(event.data)) continue;
        if (!part) return txHash;
        if (found && found.whole !== event.data[part]) return found.txHash;
        found = { txHash, whole: event.data[part] };
      }
      if (page.cursor === cursor) break;
      cursor = page.cursor;
    }
    return found?.txHash;
  }
  const [terms, payout, end] = await Promise.all([
    find("Delegated", { operator, app: home }, began - BEFORE_MS, ({ arrival }) => arrival === id),
    // `since` may be after a payment, as each pause moves it. Totals run over all that this contract sent the worker, in the order in which Stellar pays. A day's limit can bring one in parts.
    total === undefined ? undefined : find("CashedOut", { operator }, began - MINUTE_MS, (data) => data.to === to && data.total as bigint >= total && toBase58(data.player as ContractAddress) === toBase58(app), "total"),
    over ? find("Committed", { operator, app: home }, Number(since / 1_000_000n) - MINUTE_MS, ({ delegation, released }) => released === true && delegation === id) : undefined,
  ]);
  return { ...(terms && { terms }), ...(payout && { payout }), ...(end && { end }) };
}
