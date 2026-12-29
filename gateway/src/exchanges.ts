// One price for a coin in dollars from many exchanges at once, so that a push on one of them can't take it past what the others say.

import { type PriceSource, SILENT_MS } from "./prices.ts";
import { load, replaceAside, toText } from "./text.ts";

/** Price and size, as the exchange writes them. */
type Offer = [price: unknown, size: unknown, ...unknown[]] | undefined;

interface Market {
  /** Its prices are in dollars, and those of the others in USDT or alike. It also says what USDT is worth. */
  inDollars?: true;
  /** What it trades is a promise on the coin, which can be worth a little more or less than the coin. */
  isFuture?: true;
  url: string;
  /** To be sent once. */
  first?: object;
  /** Asks it for a coin. One a time, as some refuse a whole list for one they don't have. */
  hello(coin: string): object | undefined;
  /** To be sent now and then, or it hangs up. */
  ping?: object | string;
  /** The pair, its best bid and its best ask. `undefined` for what is no news of offers. */
  read(message: any): [pair: string, bid: Offer, ask: Offer] | undefined;
}

const ofBinance = (url: string, stream: string): Market => ({
  url,
  hello: (coin) => ({ method: "SUBSCRIBE", params: [`${coin.toLowerCase()}usdt@${stream}`], id: 1 }),
  // Without its many small changes in between it says a tenth as much.
  read: ({ s, b, B, a, A }) => (s ? (Array.isArray(b) ? [s, b[0], a[0]] : [s, [b, B], [a, A]]) : undefined),
});
const ofOkx = (kind: string): Market => ({
  url: "wss://ws.okx.com/ws/v5/public",
  hello: (coin) => ({ op: "subscribe", args: [{ channel: "bbo-tbt", instId: `${coin}-USDT${kind}` }] }),
  ping: "ping",
  read: ({ arg, data }) => (data ? [arg.instId, data[0].bids[0], data[0].asks[0]] : undefined),
});
const ofBybit = (kind: string): Market => ({
  url: `wss://stream.bybit.com/v5/public/${kind}`,
  hello: (coin) => ({ op: "subscribe", args: [`orderbook.1.${coin}USDT`] }),
  ping: { op: "ping" },
  read: ({ topic, data }) => (topic ? [data.s, data.b[0], data.a[0]] : undefined),
});
const ofBitget = (instType: string): Market => ({
  url: "wss://ws.bitget.com/v2/ws/public",
  hello: (coin) => ({ op: "subscribe", args: [{ instType, channel: "books1", instId: `${coin}USDT` }] }),
  ping: "ping",
  read: ({ arg, data }) => (data ? [arg.instId, data[0].bids[0], data[0].asks[0]] : undefined),
});
const ofGate = (url: string, kind: string): Market => ({
  url,
  hello: (coin) => ({ time: Math.floor(Date.now() / 1000), channel: `${kind}.book_ticker`, event: "subscribe", payload: [`${coin}_USDT`] }),
  read: ({ event, result }) => (event === "update" ? [result.s, [result.b, result.B], [result.a, result.A]] : undefined),
});
/** Its numbers for the pairs. */
const ON_LIGHTER: Record<string, number> = { BTC: 1, XLM: 119, ETH: 0, SOL: 2 };

/** No exchange is here more than twice, once with its futures. */
export const MARKETS: Record<string, Market> = {
  binance: ofBinance("wss://data-stream.binance.vision/ws", "bookTicker"),
  "binance futures": { ...ofBinance("wss://fstream.binance.com/ws", "depth5@100ms"), isFuture: true },
  okx: ofOkx(""),
  "okx futures": { ...ofOkx("-SWAP"), isFuture: true },
  bybit: ofBybit("spot"),
  "bybit futures": { ...ofBybit("linear"), isFuture: true },
  bitget: ofBitget("SPOT"),
  "bitget futures": { ...ofBitget("USDT-FUTURES"), isFuture: true },
  gate: ofGate("wss://api.gateio.ws/ws/v4/", "spot"),
  "gate futures": { ...ofGate("wss://fx-ws.gateio.ws/v4/ws/usdt", "futures"), isFuture: true },
  kraken: {
    inDollars: true,
    url: "wss://ws.kraken.com/v2",
    hello: (coin) => ({ method: "subscribe", params: { channel: "ticker", symbol: [`${coin}/USD`], event_trigger: "bbo" } }),
    read: ({ channel, data }) => (channel === "ticker" ? [data[0].symbol, [data[0].bid, data[0].bid_qty], [data[0].ask, data[0].ask_qty]] : undefined),
  },
  bitstamp: {
    inDollars: true,
    url: "wss://ws.bitstamp.net",
    hello: (coin) => ({ event: "bts:subscribe", data: { channel: `order_book_${coin.toLowerCase()}usd` } }),
    read: ({ event, channel, data }) => (event === "data" ? [channel.slice("order_book_".length).toUpperCase(), data.bids[0], data.asks[0]] : undefined),
  },
  coinbase: {
    inDollars: true,
    url: "wss://advanced-trade-ws.coinbase.com",
    first: { type: "subscribe", product_ids: ["BTC-USD"], channel: "heartbeats" },
    hello: (coin) => ({ type: "subscribe", product_ids: [`${coin}-USD`], channel: "ticker" }),
    read: ({ channel, events }) => {
      const now = channel === "ticker" && events[0].tickers[0];
      return now ? [now.product_id, [now.best_bid, now.best_bid_quantity], [now.best_ask, now.best_ask_quantity]] : undefined;
    },
  },
  hyperliquid: {
    isFuture: true,
    url: "wss://api.hyperliquid.xyz/ws",
    hello: (coin) => ({ method: "subscribe", subscription: { type: "bbo", coin } }),
    ping: { method: "ping" },
    read: ({ channel, data }) => {
      if (channel !== "bbo") return;
      const [bid, ask] = data.bbo.map((one: { px: string; sz: string } | null) => one && [one.px, one.sz]);
      return [data.coin, bid, ask];
    },
  },
  lighter: {
    isFuture: true,
    url: "wss://mainnet.zklighter.elliot.ai/stream?readonly=true",
    hello: (coin) => (coin in ON_LIGHTER ? { type: "subscribe", channel: `ticker/${ON_LIGHTER[coin]}` } : undefined),
    ping: { type: "ping" },
    read: ({ ticker }) => (ticker ? [ticker.s, [ticker.b.price, ticker.b.size], [ticker.a.price, ticker.a.size]] : undefined),
  },
  aster: { ...ofBinance("wss://fstream.asterdex.com/ws", "depth5@100ms"), isFuture: true },
};

/** This coin is never quiet, and tells that a line is alive. */
const LOUD = "BTC";
/** What most prices are in. */
const COIN_OF_PRICES = "USDT";
/** Asked faster, some hang up. */
const ASK_MS = 500;
/** A line without a word for this long is taken for dead. */
const DEAD_MS = 10_000;
/** A market counts as heard for this long, but its price only for `SILENT_MS`: if most lines stall, theirs are old ones. */
const AWAY_MS = 3000;
/** One whose offers have not changed for this long is left out: trade there may have been halted. */
const STANDS_MS = 60_000;
/** Fewer than this make no price. */
export const ENOUGH = 5;
/** So many of the highest and of the lowest are left out, which is as many as one exchange has here. */
const EDGE = 2;
/** If those that are left are further apart than this, nobody can tell which is right. */
const FAR = 0.003;
/** Before anything is learned, the prices for the coin itself have to be this close together. On two hours of 29 December 2026 they always
 * were within 0.07%, and those of futures and coins together within 0.19%. */
export const CLOSE = 0.002;
/** Further apart than this is unusual, and it takes some calm until it counts as over. Prices go on, but what is sold on them should pay less. */
const RESTLESS = 0.0007;
const CALM_MS = 5000;
/** One that is usually further than this from the others trades another coin by that name, or nobody knows what. */
const ODD = 0.05;
/** How far each usually is from the others is learned once a second, as the average of about ten minutes. */
const LEARN_MS = 1000;
const LONG = 600;
/** What USDT is worth is an average of about this many seconds. */
const RATE_LONG = 60;
/** Two that say what USDT is worth are believed if they are this close. */
const RATE_CLOSE = 0.001;
const SAVE_MS = 60_000;
/** What was learned is good for a day. */
const KEPT_MS = 86_400_000;
const PING_MS = 15_000;

/** Either way, as this clock can be put right meanwhile. */
const since = (time: number) => Math.abs(Date.now() - time);
const mean = (all: number[]) => all.reduce((sum, one) => sum + one, 0) / all.length;
const median = (all: number[]) => {
  const sorted = all.toSorted((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

function follow(market: Market, coins: string[]) {
  const offers = new Map<string, { said: string; price: number | undefined; changed: number }>();
  const known = new Set<string>();
  /** How often the line ended right after it was asked for a coin that it never had. Some hang up on that. */
  const refused = new Map<string, number>();
  let heard = 0;
  let asked = LOUD;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  let turn: NodeJS.Timeout;
  const reopen = (after: number) => {
    clearTimeout(retry);
    retry = setTimeout(open, after);
  };
  const open = () => {
    socket?.close();
    clearTimeout(turn);
    const mine = (socket = new WebSocket(market.url));
    // What it said before may have changed since.
    offers.clear();
    reopen(DEAD_MS);
    const ask = (rest: string[]) => {
      if (mine !== socket || !rest.length) return;
      asked = rest[0]!;
      const hello = market.hello(asked);
      if (hello) mine.send(JSON.stringify(hello));
      turn = setTimeout(ask, ASK_MS, rest.slice(1));
    };
    mine.onopen = () => {
      if (market.first) mine.send(JSON.stringify(market.first));
      ask([...new Set([LOUD, ...(market.inDollars ? [COIN_OF_PRICES] : []), ...coins])].filter((coin) => (refused.get(coin) ?? 0) < 2));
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
        known.add(coin);
      } catch {
        // No news of offers.
      }
    };
    // Always followed by the end of the line, which is dealt with there.
    mine.onerror = () => {};
    mine.onclose = () => {
      if (mine !== socket) return;
      if (asked !== LOUD && !known.has(asked)) refused.set(asked, (refused.get(asked) ?? 0) + 1);
      offers.clear();
      clearTimeout(turn);
      reopen(1000);
    };
  };
  open();
  const pings = market.ping && setInterval(() => socket?.readyState === 1 && socket.send(typeof market.ping === "string" ? market.ping : JSON.stringify(market.ping)), PING_MS);
  return {
    said(coin: string, within: number) {
      const now = offers.get(coin);
      return now?.price && since(heard) < within && since(now.changed) < STANDS_MS ? { price: now.price, at: heard } : undefined;
    },
    stop: () => {
      clearTimeout(retry);
      clearTimeout(turn);
      clearInterval(pings);
      const last = socket;
      socket = undefined;
      last?.close();
    },
  };
}

interface Said {
  price: number;
  at: number;
}
/** The usual distance of each market from the others, and from how many looks. */
type Shares = Map<string, { share: number; times: number }>;

/** The average without the highest and lowest few, how far apart those are that it lies between, and when the first of them was said.
 * None if there are too few. Of five or six only one counts, or two, but how far apart they are is that of the middle three or four. */
export function middle(said: Said[], least = ENOUGH) {
  if (said.length < least) return;
  const sorted = said.toSorted((a, b) => a.price - b.price);
  const without = (edge: number) => sorted.slice(edge, sorted.length - edge);
  const around = without(Math.min(EDGE, (said.length - 3) >> 1));
  return {
    price: mean(without(Math.min(EDGE, (said.length - 1) >> 1)).map(({ price }) => price)),
    apart: around.at(-1)!.price / around[0]!.price - 1,
    at: Math.min(...around.map(({ at }) => at)),
  };
}

/** Makes one price of what each market says in dollars. As each is corrected for its usual distance from the others, it hardly matters
 * who is heard just now. The level is that of the markets for the coin itself. */
export function blend(isFuture: (name: string) => boolean, shares: Shares = new Map()) {
  let learnt = -Infinity;
  const corrected = (said: Map<string, Said>) =>
    [...said].flatMap(([name, { price, at }]) => {
      const share = shares.get(name)?.share;
      return share && Math.abs(share - 1) <= ODD ? { price: price / share, at } : [];
    });
  const start = (said: Map<string, Said>, isKnown: boolean) => {
    const plain = middle([...said].filter(([name]) => !isFuture(name)).map(([, one]) => one), 3);
    if (said.size < ENOUGH || !plain || plain.apart > CLOSE) return;
    // If futures run away from the coin, that is no reason to forget where they usually are.
    if (isKnown && middle([...said.values()])!.apart > CLOSE) return;
    shares.clear();
    for (const [name, { price }] of said) shares.set(name, { share: price / plain.price, times: 1 });
  };
  // Also while they don't agree, or some that part from the others for good would end the price for good.
  const learn = (said: Map<string, Said>, { price: now, apart }: { price: number; apart: number }) => {
    for (const [name, { price }] of said) {
      const { share, times } = shares.get(name) ?? { share: price / now, times: 0 };
      shares.set(name, { share: share + (price / now - share) / (apart > FAR ? LONG : Math.min(times + 1, LONG)), times: times + 1 });
    }
    const spot = [...shares].filter(([name, { share }]) => !isFuture(name) && Math.abs(share - 1) <= ODD).map(([, { share }]) => share);
    // Slowly, so that the price makes no step when a market comes or goes.
    const level = spot.length >= 3 ? 1 + (median(spot) - 1) / LONG : 1;
    for (const one of shares.values()) one.share /= level;
  };
  return (said: Map<string, Said>) => {
    let now = middle(corrected(said));
    // What was learned is wrong if they agree without it.
    if (!now || now.apart > FAR) {
      start(said, !!now);
      now = middle(corrected(said));
    }
    if (now && since(learnt) >= LEARN_MS) {
      learn(said, now);
      learnt = Date.now();
    }
    return now && now.apart <= FAR ? now : undefined;
  };
}

/** What USDT is worth by those who trade it in dollars: the middle one, or two that agree. */
export function worth(said: number[]) {
  if (said.length < 2 || (said.length === 2 && Math.abs(said[0]! / said[1]! - 1) > RATE_CLOSE)) return;
  return median(said);
}

interface Kept {
  at: number;
  rate: { price: number; at: number } | undefined;
  shares: Record<string, [name: string, share: number, times: number][]>;
}
function readKept(file: string): Kept | undefined {
  try {
    const kept = load(file) as Kept;
    return since(kept.at) < KEPT_MS ? kept : undefined;
  } catch {
    // It is learned anew.
  }
}

/** Follows some coins at all exchanges, over one line to each market. What it learns of them is kept in `file`. */
export function exchanges(coins: string[], file?: string, onError: (error: unknown) => void = console.error) {
  const all = Object.entries(MARKETS).map(([name, market]) => ({ name, market, ...follow(market, coins) }));
  const kept = file ? readKept(file) : undefined;
  let rate = kept?.rate;
  const rated = () => {
    const now = worth(all.flatMap(({ market, said }) => (market.inDollars && said(COIN_OF_PRICES, DEAD_MS)?.price) || []));
    if (now) rate = { price: rate ? rate.price + (now - rate.price) / RATE_LONG : now, at: Date.now() };
  };
  const heard = (coin: string, within: number) => {
    const usdt = rate && since(rate.at) < KEPT_MS ? rate.price : undefined;
    return new Map(all.flatMap(({ name, market, said }) => {
      const now = said(coin, within), one = market.inDollars ? 1 : usdt;
      return now && one ? [[name, { price: now.price * one, at: now.at }] as const] : [];
    }));
  };
  const each = new Map(coins.map((coin) => {
    const shares: Shares = new Map(kept?.shares[coin]?.map(([name, share, times]) => [name, { share, times }]));
    const price = blend((name) => !!MARKETS[name]?.isFuture, shares);
    let told = 0;
    const one = {
      shares,
      /** When its markets were last too few or unusually far apart. */
      stirred: Date.now(),
      latest: () => {
        // Without the rate the few in dollars would be all there is.
        const now = rate && price(heard(coin, SILENT_MS));
        if (!now || now.apart > RESTLESS) one.stirred = Date.now();
        if (!now) return;
        // The feed takes nothing older than what it has. What was told while this clock ran ahead counts no more once it is put right.
        told = Math.max(told > Date.now() ? 0 : told, now.at);
        return { price: now.price, at: told };
      },
    };
    return [coin, one] as const;
  }));
  // Also while nobody asks for a price.
  const learning = setInterval(() => {
    rated();
    for (const one of each.values()) one.latest();
  }, LEARN_MS);
  let saved: Promise<void> | undefined;
  const saving = file && setInterval(() => {
    if (!rate) return;
    const shares = Object.fromEntries([...each].map(([coin, { shares }]) => [coin, [...shares].map(([name, { share, times }]) => [name, share, times])]));
    saved = replaceAside(file, toText({ at: Date.now(), rate, shares })).catch(onError);
  }, SAVE_MS);
  return {
    /** How many are heard for a coin. */
    heard: (coin: string) => all.filter(({ said }) => said(coin, AWAY_MS)).length,
    /** Also if it doesn't follow that coin. */
    isUnsettled: (coin: string) => since(each.get(coin)?.stirred ?? Date.now()) < CALM_MS,
    of: (coin: string): PriceSource => ({ latest: each.get(coin)!.latest, stop: () => {} }),
    stop: () => {
      clearInterval(learning);
      clearInterval(saving);
      all.forEach((one) => one.stop());
      return saved;
    },
  };
}
