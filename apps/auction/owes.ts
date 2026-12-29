import { toBase58 } from "@thruputchain/client";
import { lumens, once, type Owing } from "../owed.ts";
import { auction, Auction } from "./src/auction.ts";

/** What players have in the contract, for --replace and live/owed.ts. */
export const owes: Owing = async (address, { all, each }) => {
  const bids = once(await all(address, "BidEvent", auction.v0_1.BidEvent), (e) => `${e.auction} ${toBase58(e.bidder)}`);
  const ids = once(bids.map((e) => e.auction as bigint));
  const sales = await each(ids.map((id) => Auction.v0_1.sale.viewRequest({ address, args: { auction: id } })));
  const tops = new Map(ids.map((id, i) => [id, sales[i].top as bigint]));
  return {
    isXlmOnly: true,
    parts: [
      ...[...tops].map(([id, top]) => ({
        ask: Auction.v0_1.sale.viewRequest({ address, args: { auction: id } }),
        owes: (sale: { over: boolean; best: unknown; kept: bigint }) => lumens(sale.over ? 0n : (sale.best ? top : 0n) + sale.kept),
      })),
      ...bids.map(({ auction: id, bidder }) => ({
        ask: Auction.v0_1.bidOf.viewRequest({ address, args: { auction: id, bidder } }),
        owes: (bid: unknown) => lumens(bid ? tops.get(id)! : 0n),
      })),
    ],
  };
};
