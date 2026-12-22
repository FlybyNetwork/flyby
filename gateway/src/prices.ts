import type { ContractAddress } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { gas, type Wallet } from "@flyby/sdk";
import type { Pace } from "./pace.ts";

/** Prices are posted with 8 decimals. */
export const PRICE = 100_000_000;
/** An unchanged price is posted again this often, so readers can tell it is live. */
const REPEAT_MS = 100;
/** A source that has been silent this long is no longer trusted. */
const SILENT_MS = 2000;

export interface PriceSource {
  latest(): { price: number; at: number } | undefined;
  stop(): void;
}

/** Follows the middle of the best bid and offer on Binance's public market data. */
export function binance(symbol: string): PriceSource {
  let last: { price: number; at: number } | undefined;
  let socket: WebSocket;
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  const open = () => {
    socket = new WebSocket(`wss://data-stream.binance.vision/ws/${symbol}@bookTicker`);
    socket.onmessage = ({ data }) => {
      const { b, a } = JSON.parse(String(data));
      const price = (Number(b) + Number(a)) / 2;
      if (price > 0) last = { price, at: Date.now() };
    };
    socket.onclose = () => {
      if (!stopped) retry = setTimeout(open, 1000);
    };
  };
  open();
  return {
    latest: () => (last && Date.now() - last.at < SILENT_MS ? last : undefined),
    stop: () => {
      stopped = true;
      clearTimeout(retry);
      socket.close();
    },
  };
}

/** Posts the source's price to the feed, at most once a block. */
export function postPrices(
  wallet: Wallet,
  feed: ContractAddress,
  source: PriceSource,
  pace: Pick<Pace, "blockMs">,
  onError: (error: unknown) => void,
) {
  let posted = 0n;
  let at = 0;
  let timer: NodeJS.Timeout;
  const post = () => {
    timer = setTimeout(post, pace.blockMs());
    const now = source.latest();
    if (!now) return;
    const price = BigInt(Math.round(now.price * PRICE));
    if (price === posted && Date.now() - at < REPEAT_MS) return;
    posted = price;
    at = Date.now();
    // Not awaited: the next block's price must not wait for this one's receipt.
    wallet
      .execute({
        invocation: FlybyFeed.v0_1.push.invocation(feed, gas(), { price }),
        gasLimit: gas(50_000_000n),
        expiryBlocks: 100n,
      })
      .catch(onError);
  };
  post();
  return () => clearTimeout(timer);
}
