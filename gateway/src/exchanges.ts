// One price for a coin in dollars from many exchanges at once, so that a push on one of them, or on two, moves nothing.

import { type PriceSource, SILENT_MS } from "./prices.ts";

/** Price and size, as the exchange writes them. */
type Offer = [price: unknown, size: unknown, ...unknown[]] | undefined;

interface Market {
  /** Its prices are in dollars, and those of the others in a coin worth about one. */
  inDollars?: true;
  url: string;
  /** What to ask it for. One coin a time, as some refuse a whole list for one they don't have. */
  hello(coin: string): object[];
  /** To be sent now and then, or it hangs up. */
  ping?: object | string;
  /** The pair, its best bid and its best ask. `undefined` for what is no news of offers. */
  read(message: any): [pair: string, bid: Offer, ask: Offer] | undefined;
}

const ofBinance = (url: string, stream: string): Market => ({
  url,
  hello: (coin) => [{ method: "SUBSCRIBE", params: [`${coin.toLowerCase()}usdt@${stream}`], id: 1 }],
  // Without its many small changes in between it says a tenth as much.
  read: ({ s, b, B, a, A }) => (s ? (Array.isArray(b) ? [s, b[0], a[0]] : [s, [b, B], [a, A]]) : undefined),
});
const ofOkx = (kind: string): Market => ({
  url: "wss://ws.okx.com/ws/v5/public",
  hello: (coin) => [{ op: "subscribe", args: [{ channel: "bbo-tbt", instId: `${coin}-USDT${kind}` }] }],
  ping: "ping",
  read: ({ arg, data }) => (data ? [arg.instId, data[0].bids[0], data[0].asks[0]] : undefined),
});
const ofBybit = (kind: string): Market => ({
  url: `wss://stream.bybit.com/v5/public/${kind}`,
  hello: (coin) => [{ op: "subscribe", args: [`orderbook.1.${coin}USDT`] }],
  ping: { op: "ping" },
  read: ({ topic, data }) => (topic ? [data.s, data.b[0], data.a[0]] : undefined),
});
const ofBitget = (instType: string): Market => ({
  url: "wss://ws.bitget.com/v2/ws/public",
  hello: (coin) => [{ op: "subscribe", args: [{ instType, channel: "books1", instId: `${coin}USDT` }] }],
  ping: "ping",
  read: ({ arg, data }) => (data ? [arg.instId, data[0].bids[0], data[0].asks[0]] : undefined),
});
const ofGate = (url: string, kind: string): Market => ({
  url,
  hello: (coin) => [{ time: Math.floor(Date.now() / 1000), channel: `${kind}.book_ticker`, event: "subscribe", payload: [`${coin}_USDT`] }],
  read: ({ event, result }) => (event === "update" ? [result.s, [result.b, result.B], [result.a, result.A]] : undefined),
});
/** Its numbers for the pairs. */
const ON_LIGHTER: Record<string, number> = { BTC: 1, XLM: 119 };

/** No exchange is here more than twice, once with its futures. */
export const MARKETS: Record<string, Market> = {
  binance: ofBinance("wss://data-stream.binance.vision/ws", "bookTicker"),
  "binance futures": ofBinance("wss://fstream.binance.com/ws", "depth5@100ms"),
  okx: ofOkx(""),
  "okx futures": ofOkx("-SWAP"),
  bybit: ofBybit("spot"),
  "bybit futures": ofBybit("linear"),
  bitget: ofBitget("SPOT"),
  "bitget futures": ofBitget("USDT-FUTURES"),
  gate: ofGate("wss://api.gateio.ws/ws/v4/", "spot"),
  "gate futures": ofGate("wss://fx-ws.gateio.ws/v4/ws/usdt", "futures"),
  kraken: {
    inDollars: true,
    url: "wss://ws.kraken.com/v2",
    hello: (coin) => [{ method: "subscribe", params: { channel: "ticker", symbol: [`${coin}/USD`], event_trigger: "bbo" } }],
    read: ({ channel, data }) => (channel === "ticker" ? [data[0].symbol, [data[0].bid, data[0].bid_qty], [data[0].ask, data[0].ask_qty]] : undefined),
  },
  bitstamp: {
    inDollars: true,
    url: "wss://ws.bitstamp.net",
    hello: (coin) => [{ event: "bts:subscribe", data: { channel: `order_book_${coin.toLowerCase()}usd` } }],
    read: ({ event, channel, data }) => (event === "data" ? [channel.slice("order_book_".length).toUpperCase(), data.bids[0], data.asks[0]] : undefined),
  },
  coinbase: {
    inDollars: true,
    url: "wss://advanced-trade-ws.coinbase.com",
    hello: (coin) => ["ticker", "heartbeats"].map((channel) => ({ type: "subscribe", product_ids: [`${coin}-USD`], channel })),
    read: ({ channel, events }) => {
      const now = channel === "ticker" && events[0].tickers[0];
      return now ? [now.product_id, [now.best_bid, now.best_bid_quantity], [now.best_ask, now.best_ask_quantity]] : undefined;
    },
  },
  hyperliquid: {
    url: "wss://api.hyperliquid.xyz/ws",
    hello: (coin) => [{ method: "subscribe", subscription: { type: "bbo", coin } }],
    ping: { method: "ping" },
    read: ({ channel, data }) => {
      if (channel !== "bbo") return;
      const [bid, ask] = data.bbo.map((one: { px: string; sz: string } | null) => one && [one.px, one.sz]);
      return [data.coin, bid, ask];
    },
  },
  lighter: {
    url: "wss://mainnet.zklighter.elliot.ai/stream?readonly=true",
    hello: (coin) => (coin in ON_LIGHTER ? [{ type: "subscribe", channel: `ticker/${ON_LIGHTER[coin]}` }] : []),
    ping: { type: "ping" },
    read: ({ ticker }) => (ticker ? [ticker.s, [ticker.b.price, ticker.b.size], [ticker.a.price, ticker.a.size]] : undefined),
  },
  aster: ofBinance("wss://fstream.asterdex.com/ws", "depth5@100ms"),
};

/** This coin is never quiet, and tells that a line is alive. */
const LOUD = "BTC";
/** A line without a word for this long is taken for dead. */
const DEAD_MS = 10_000;
/** A market not heard for this long is left out until it is. */
const AWAY_MS = 3000;
/** And so is one whose offers have not changed for this long: trade there may have been halted. */
const STANDS_MS = 60_000;
/** Fewer than this make no price. */
export const ENOUGH = 5;
/** So many of the highest and of the lowest are left out, which is as many as one exchange has here. */
const EDGE = 2;
/** If those that are left are further apart than this, nobody can tell which is right. */
const FAR = 0.003;
/** Further apart than this is unusual, and it takes some calm until it counts as over. Prices go on, but what is sold on them should pay less. */
const RESTLESS = 0.0007;
const CALM_MS = 5000;
/** One that is usually further than this from the others trades another coin by that name, or nobody knows what. */
const ODD = 0.05;
/** How far each usually is from the others is learned once a second, as the average of about ten minutes. */
const LEARN_MS = 1000;
const LONG = 600;
const PING_MS = 15_000;

/** Either way, as this clock can be put right meanwhile. */
const since = (time: number) => Math.abs(Date.now() - time);
const mean = (all: number[]) => all.reduce((sum, one) => sum + one, 0) / all.length;

function follow(market: Market, coins: string[]) {
  const offers = new Map<string, { said: string; price: number | undefined; changed: number }>();
  let heard = 0;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  const reopen = (after: number) => {
    clearTimeout(retry);
    retry = setTimeout(open, after);
  };
  const open = () => {
    socket?.close();
    const mine = (socket = new WebSocket(market.url));
    // What it said before may have changed since.
    offers.clear();
    reopen(DEAD_MS);
    mine.onopen = () => {
      for (const ask of [...new Set([LOUD, ...coins])].flatMap(market.hello)) mine.send(JSON.stringify(ask));
    };
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return;
      reopen(DEAD_MS);
      heard = Date.now();
      try {
        const [pair, bid, ask] = market.read(JSON.parse(String(data))) ?? [];
        const said = JSON.stringify([bid, ask]);
        const coin = pair && /^(.+?)(?:[-_/]?USD.*)?$/.exec(pair)![1]!;
        if (!coin || offers.get(coin)?.said === said) return;
        const [b, a] = [bid, ask].map((offer) => (Number(offer?.[1]) > 0 ? Number(offer![0]) : 0)) as [number, number];
        // Without offers on both sides there is no price. Sizes count for nothing else: a large offer that nobody takes costs nothing.
        offers.set(coin, { said, price: b > 0 && a >= b ? (b + a) / 2 : undefined, changed: heard });
      } catch {
        // No news of offers.
      }
    };
    // Always followed by the end of the line, which is dealt with there.
    mine.onerror = () => {};
    mine.onclose = () => {
      if (mine !== socket) return;
      offers.clear();
      reopen(1000);
    };
  };
  open();
  const pings = market.ping && setInterval(() => socket?.readyState === 1 && socket.send(typeof market.ping === "string" ? market.ping : JSON.stringify(market.ping)), PING_MS);
  return {
    said(coin: string) {
      const now = offers.get(coin);
      return now?.price && since(heard) < AWAY_MS && since(now.changed) < STANDS_MS ? { price: now.price, at: heard } : undefined;
    },
    stop: () => {
      clearTimeout(retry);
      clearInterval(pings);
      const last = socket;
      socket = undefined;
      last?.close();
    },
  };
}

/** The average without the highest and lowest few, and how far apart the rest are. None if there are too few. */
export function middle(prices: number[]) {
  if (prices.length < ENOUGH) return;
  const kept = prices.toSorted((a, b) => a - b).slice(EDGE, -EDGE);
  return { price: mean(kept), apart: kept.at(-1)! / kept[0]! - 1 };
}

/** Makes one price of what each of `names` says. As each is corrected for its usual distance from the others, it hardly matters
 * who is heard just now, and the level is that of the markets in dollars. */
export function blend(inDollars: (name: string) => boolean) {
  const usual = new Map<string, { share: number; times: number }>();
  let learnt = -Infinity;
  const corrected = (said: Map<string, number>) =>
    [...said].flatMap(([name, price]) => {
      const share = usual.get(name)?.share;
      return share && Math.abs(share - 1) <= ODD ? price / share : [];
    });
  // Also while they don't agree, or a coin that is no longer worth a dollar would end the price for good.
  const learn = (said: Map<string, number>) => {
    const price = (middle(corrected(said)) ?? middle([...said.values()]))?.price;
    if (!price) return;
    for (const [name, its] of said) {
      const { share, times } = usual.get(name) ?? { share: its / price, times: 0 };
      usual.set(name, { share: share + (its / price - share) / Math.min(times + 1, LONG), times: times + 1 });
    }
    // The middle one, so that pushing one of them for long doesn't move the level.
    const dollars = [...usual].filter(([name]) => inDollars(name)).map(([, { share }]) => share).sort((a, b) => a - b);
    const level = dollars[dollars.length >> 1] ?? 1;
    for (const one of usual.values()) one.share /= level;
  };
  return (said: Map<string, number>) => {
    if (since(learnt) >= LEARN_MS) {
      learn(said);
      learnt = Date.now();
    }
    const now = middle(corrected(said));
    return now && now.apart <= FAR ? now : undefined;
  };
}

/** Follows some coins at all exchanges, over one line to each market. */
export function exchanges(coins: string[]) {
  const all = Object.entries(MARKETS).map(([name, market]) => ({ name, ...follow(market, coins) }));
  /** When its markets were last too few or unusually far apart. */
  const stirred = new Map<string, number>();
  const heard = (coin: string) => new Map(all.flatMap(({ name, said }) => { const now = said(coin); return now ? [[name, now] as const] : []; }));
  return {
    /** How many are heard for a coin. */
    heard: (coin: string) => heard(coin).size,
    isUnsettled: (coin: string) => since(stirred.get(coin) ?? 0) < CALM_MS,
    of(coin: string): PriceSource {
      const price = blend((name) => !!MARKETS[name]!.inDollars);
      let told = 0;
      return {
        latest: () => {
          const said = heard(coin);
          const now = price(new Map([...said].map(([name, one]) => [name, one.price])));
          if (!now || now.apart > RESTLESS) stirred.set(coin, Date.now());
          // As new as the second one heard: two that speak show that our own line is well.
          const at = [...said.values()].map((one) => one.at).sort((a, b) => b - a)[1]!;
          // Once an exchange is lost the others may have been heard before what was told last, and the feed takes nothing older.
          // What was told while this clock ran ahead counts no more once it is put right.
          if (told > Date.now()) told = 0;
          if (!now || at < told || Date.now() - at >= SILENT_MS) return;
          told = at;
          return { price: now.price, at };
        },
        stop: () => {},
      };
    },
    stop: () => all.forEach((one) => one.stop()),
  };
}
