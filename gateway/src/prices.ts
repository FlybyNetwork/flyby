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

const nanoseconds = (ms: number) => BigInt(Math.round(ms)) * 1_000_000n;

export interface PriceSource {
  /** `at` is when the source said it, by this clock. */
  latest(): { price: number; at: number } | undefined;
  stop(): void;
}

function offers(data: unknown) {
  try {
    const { s, b, a } = JSON.parse(String(data));
    return { pair: String(s).toLowerCase(), bid: Number(b), ask: Number(a) };
  } catch {
    return;
  }
}

/** Binance speaks only when an offer changes. All of these together are hardly ever quiet for half a second, which each alone
 * is on a calm evening, so while any is heard, a pair's last offers stand. */
const BUSY = ["btcusdt", "ethusdt", "solusdt", "xrpusdt"];
/** But not for longer than this: trade in it may have been halted. */
const STANDS_MS = 60_000;
/** Bitcoin's own offers rest for a second or so at most, and players stake on its price. */
const BITCOIN_STANDS_MS = 2000;

/** Follows the middle of the best bid and offer on Binance's public market data. */
export function binance(symbol: string): PriceSource {
  const standsMs = symbol === "btcusdt" ? BITCOIN_STANDS_MS : STANDS_MS;
  let last: { price: number; at: number } | undefined;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  const open = () => {
    socket?.close();
    const pairs = [...new Set([symbol, ...BUSY])].map((pair) => `${pair}@bookTicker`);
    const mine = new WebSocket(`wss://data-stream.binance.vision/ws/${pairs.join("/")}`);
    // What it said before may have changed since.
    let said: number | undefined;
    let saidAt = 0;
    socket = mine;
    retry = setTimeout(open, DEAD_MS);
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return;
      retry.refresh();
      // What cannot be read, or has no offers on one side, is no price.
      const now = offers(data);
      if (!now) return;
      if (now.pair === symbol) {
        said = now.bid > 0 && now.ask >= now.bid ? (now.bid + now.ask) / 2 : undefined;
        saidAt = Date.now();
      }
      if (said !== undefined && Date.now() - saidAt < standsMs) last = { price: said, at: Date.now() };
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
    // A price that a busy engine held up is worth nothing. But resting blocks are far apart,
    // and a slow source stands by its last price: that one is good until it is posted again.
    const again = repeatMs > REPEAT_MS ? repeatMs : 0;
    const until = Math.max(now.at + SILENT_MS, Date.now() + Math.max(again, 2 * pace.blockMs()));
    const price = BigInt(Math.round(now.price * PRICE));
    if (price === posted && Date.now() - at < repeatMs) return;
    posted = price;
    at = Date.now();
    // Not awaited: the next block's price must not wait for this one's receipt.
    wallet
      .execute({
        invocation: FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: nanoseconds(now.at), until: nanoseconds(until) }),
        gasLimit: gas(50_000_000n),
        expiryBlocks: 100n,
      })
      .catch(onError);
  };
  post();
  return () => clearTimeout(timer);
}
