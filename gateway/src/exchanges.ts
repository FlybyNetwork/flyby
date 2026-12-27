// One price for a coin in dollars from several exchanges at once, for a coin that is quiet at each of them.

import { type PriceSource, SILENT_MS } from "./prices.ts";

/** The best offers at one exchange, and how much is on offer at each. */
interface Offers {
  bid: number;
  bids: number;
  ask: number;
  asks: number;
}
interface Exchange {
  url(coin: string): string;
  /** What to ask it for. The second coin is never quiet, and tells that the line is alive. */
  hello?(coin: string): object[];
  /** To be sent now and then, or it hangs up. */
  ping?: object;
  /** `undefined` for what is no news of this coin's offers. */
  read(coin: string, message: any): (string | undefined)[] | undefined;
}

const LOUD = "BTC";
/** Each says: best bid, how much, best ask, how much. */
export const EXCHANGES: Record<string, Exchange> = {
  binance: {
    url: (coin) => `wss://data-stream.binance.vision/ws/${[coin, LOUD].map((c) => `${c.toLowerCase()}usdt@bookTicker`).join("/")}`,
    read: (coin, { s, b, B, a, A }) => (s === `${coin}USDT` ? [b, B, a, A] : undefined),
  },
  okx: {
    url: () => "wss://ws.okx.com:8443/ws/v5/public",
    hello: (coin) => [{ op: "subscribe", args: [coin, LOUD].map((c) => ({ channel: "bbo-tbt", instId: `${c}-USDT` })) }],
    read: (coin, { arg, data }) => (arg?.instId === `${coin}-USDT` && data ? [...top(data[0].bids), ...top(data[0].asks)] : undefined),
  },
  bybit: {
    url: () => "wss://stream.bybit.com/v5/public/spot",
    hello: (coin) => [{ op: "subscribe", args: [coin, LOUD].map((c) => `orderbook.1.${c}USDT`) }],
    ping: { op: "ping" },
    read: (coin, { topic, data }) => (topic === `orderbook.1.${coin}USDT` ? [...top(data.b), ...top(data.a)] : undefined),
  },
  kraken: {
    url: () => "wss://ws.kraken.com/v2",
    hello: (coin) => [{ method: "subscribe", params: { channel: "ticker", symbol: [coin, LOUD].map((c) => `${c}/USD`), event_trigger: "bbo" } }],
    read: (coin, { channel, data }) => {
      const now = channel === "ticker" && data.find((d: { symbol: string }) => d.symbol === `${coin}/USD`);
      return now ? [now.bid, now.bid_qty, now.ask, now.ask_qty] : undefined;
    },
  },
  bitstamp: {
    url: () => "wss://ws.bitstamp.net",
    hello: (coin) => [coin, LOUD].map((c) => ({ event: "bts:subscribe", data: { channel: `order_book_${c.toLowerCase()}usd` } })),
    read: (coin, { event, channel, data }) =>
      event === "data" && channel === `order_book_${coin.toLowerCase()}usd` ? [...top(data.bids), ...top(data.asks)] : undefined,
  },
};
const top = (side: string[][]) => [side[0]?.[0], side[0]?.[1]];

/** A line without a word for this long is taken for dead. */
const DEAD_MS = 10_000;
/** An exchange not heard for this long is left out until it is. The price is only as new as the second one heard.
 * With half of this they come and go once a second, and the price moves twice as much. */
const AWAY_MS = 1000;
/** And so is one whose offers have not changed for this long: trade there may have been halted. */
const STANDS_MS = 60_000;
/** One further than this from the middle one, or from either of the middle two, is left out. */
const FAR = 0.003;
/** Fewer that agree than this make no price. */
const ENOUGH = 2;
const PING_MS = 15_000;

/** The side with less on offer is the one the price is about to leave. */
const middle = ({ bid, bids, ask, asks }: Offers) => (bid * asks + ask * bids) / (bids + asks);

function follow(exchange: Exchange, coin: string) {
  let offers: Offers | undefined;
  let changed = 0;
  let heard = 0;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  const reopen = (after: number) => {
    clearTimeout(retry);
    retry = setTimeout(open, after);
  };
  const open = () => {
    socket?.close();
    const mine = (socket = new WebSocket(exchange.url(coin)));
    // What it said before may have changed since.
    offers = undefined;
    reopen(DEAD_MS);
    mine.onopen = () => {
      for (const ask of exchange.hello?.(coin) ?? []) mine.send(JSON.stringify(ask));
    };
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return;
      reopen(DEAD_MS);
      heard = Date.now();
      let said: number[] | undefined;
      try {
        said = exchange.read(coin, JSON.parse(String(data)))?.map(Number);
      } catch {
        return;
      }
      if (!said) return;
      const [bid, bids, ask, asks] = said as [number, number, number, number];
      const now = { bid, bids, ask, asks };
      if (offers && String(Object.values(offers)) === String(Object.values(now))) return;
      // Without offers on both sides there is no price.
      offers = bid > 0 && ask >= bid && bids > 0 && asks > 0 ? now : undefined;
      changed = heard;
    };
    // Always followed by the end of the line, which is dealt with there.
    mine.onerror = () => {};
    mine.onclose = () => {
      if (mine !== socket) return;
      offers = undefined;
      reopen(1000);
    };
  };
  open();
  const pings = exchange.ping && setInterval(() => socket?.readyState === 1 && socket.send(JSON.stringify(exchange.ping)), PING_MS);
  return {
    said: () => (offers && since(heard) < AWAY_MS && since(changed) < STANDS_MS ? { price: middle(offers), at: heard } : undefined),
    stop: () => {
      clearTimeout(retry);
      clearInterval(pings);
      const last = socket;
      socket = undefined;
      last?.close();
    },
  };
}

/** Either way, as this clock can be put right meanwhile. */
const since = (time: number) => Math.abs(Date.now() - time);

/** The average of those exchanges that agree, and since when enough of them have said so. */
export function average(said: { price: number; at: number }[]) {
  const sorted = said.map(({ price }) => price).sort((a, b) => a - b);
  const half = sorted.length >> 1;
  const mids = [sorted[half]!, sorted[sorted.length - 1 - half]!];
  const agreed = said.filter(({ price }) => mids.every((mid) => Math.abs(price / mid - 1) <= FAR));
  if (agreed.length < ENOUGH) return;
  const at = agreed.map((one) => one.at).sort((a, b) => b - a)[ENOUGH - 1]!;
  return { price: agreed.reduce((sum, { price }) => sum + price, 0) / agreed.length, at };
}

export function exchanges(coin: string): PriceSource {
  const all = Object.values(EXCHANGES).map((exchange) => follow(exchange, coin));
  let told = 0;
  return {
    latest: () => {
      const now = average(all.map((one) => one.said()).filter((said) => said !== undefined));
      // Once an exchange is lost the others may have been heard before what was told last, and the feed takes nothing older.
      // What was told while this clock ran ahead counts no more once it is put right.
      if (told > Date.now()) told = 0;
      if (!now || now.at < told || Date.now() - now.at >= SILENT_MS) return;
      told = now.at;
      return now;
    },
    stop: () => all.forEach((one) => one.stop()),
  };
}
