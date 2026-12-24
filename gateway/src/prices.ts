import type { ContractAddress } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { gas, type Wallet } from "@flyby/sdk";
import type { Pace } from "./pace.ts";

/** Prices are posted with 8 decimals. */
export const PRICE = 100_000_000;
/** An unchanged price is posted again this often, so readers can tell it is live. */
const REPEAT_MS = 100;
/** For a slower feed. Under half a second, as a post can be late by a whole block. */
export const EACH_SECOND_MS = 400;
/** After this long without a word the last price is not posted again. A contract sees only when
 * it was posted, so this adds to the age it allows: Tapline's `STALE` and this fit in its `LEAD`. */
const SILENT_MS = 500;
/** After this long without a word, the connection itself is taken for dead. */
const DEAD_MS = 10_000;

export interface PriceSource {
  latest(): { price: number; at: number } | undefined;
  stop(): void;
}

/** Follows the middle of the best bid and offer on Binance's public market data. */
export function binance(symbol: string): PriceSource {
  let last: { price: number; at: number } | undefined;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  const open = () => {
    socket?.close();
    const mine = new WebSocket(`wss://data-stream.binance.vision/ws/${symbol}@bookTicker`);
    socket = mine;
    retry = setTimeout(open, DEAD_MS);
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return;
      retry.refresh();
      const { b, a } = JSON.parse(String(data));
      const price = (Number(b) + Number(a)) / 2;
      if (price > 0) last = { price, at: Date.now() };
    };
    mine.onclose = () => {
      if (mine !== socket) return;
      clearTimeout(retry);
      retry = setTimeout(open, 1000);
    };
  };
  open();
  return {
    latest: () => (last && Date.now() - last.at < SILENT_MS ? last : undefined),
    stop: () => {
      clearTimeout(retry);
      const last = socket;
      socket = undefined;
      last?.close();
    },
  };
}

/** Posts the source's price to the feed, at most once a block and once in `leastMs`. */
export function postPrices(
  wallet: Wallet,
  feed: ContractAddress,
  source: PriceSource,
  pace: Pick<Pace, "blockMs">,
  onError: (error: unknown) => void,
  repeatMs = REPEAT_MS,
  leastMs = 0,
) {
  let posted = 0n;
  let at = 0;
  let timer: NodeJS.Timeout;
  const post = () => {
    timer = setTimeout(post, Math.max(leastMs, pace.blockMs()));
    const now = source.latest();
    if (!now) return;
    const price = BigInt(Math.round(now.price * PRICE));
    if (price === posted && Date.now() - at < repeatMs) return;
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
