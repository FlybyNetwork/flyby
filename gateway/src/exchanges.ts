// One price for a coin in dollars from many exchanges at once, so that a push on one of them can't take it past what the others say.

import { watchClock } from "./watch-clock.ts";
import { FRESH_MS, type PriceSource, SILENT_MS, since } from "./prices.ts";
import { load, replaceAside, toText } from "./text.ts";

/** Price and size, as the exchange writes them. */
type Offer = [price: unknown, size: unknown, ...unknown[]] | undefined;

interface Market {
  /** Its prices are in dollars, and those of the others in USDT or alike. */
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
  /** When it said so by its own clock, in milliseconds. What comes late is old. */
  when?(message: any): number | undefined;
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
  when: ({ data }) => Number(data?.[0].ts),
});
const ofBybit = (kind: string): Market => ({
  url: `wss://stream.bybit.com/v5/public/${kind}`,
  hello: (coin) => ({ op: "subscribe", args: [`orderbook.1.${coin}USDT`] }),
  ping: { op: "ping" },
  read: ({ topic, data }) => (topic ? [data.s, data.b[0], data.a[0]] : undefined),
  when: ({ ts }) => ts,
});
const ofBitget = (instType: string): Market => ({
  url: "wss://ws.bitget.com/v2/ws/public",
  hello: (coin) => ({ op: "subscribe", args: [{ instType, channel: "books1", instId: `${coin}USDT` }] }),
  ping: "ping",
  read: ({ arg, data }) => (data ? [arg.instId, data[0].bids[0], data[0].asks[0]] : undefined),
  when: ({ data }) => Number(data?.[0].ts),
});
const ofGate = (url: string, kind: string): Market => ({
  url,
  hello: (coin) => ({ time: Math.floor(Date.now() / 1000), channel: `${kind}.book_ticker`, event: "subscribe", payload: [`${coin}_USDT`] }),
  read: ({ event, result }) => (event === "update" ? [result.s, [result.b, result.B], [result.a, result.A]] : undefined),
  when: ({ result }) => result?.t,
});
/** Its numbers for the pairs. */
const ON_LIGHTER: Record<string, number> = { BTC: 1, XLM: 119, ETH: 0, SOL: 2 };

/** No exchange is here more than twice, once with its futures. */
export const MARKETS: Record<string, Market> = {
  binance: ofBinance("wss://data-stream.binance.vision/ws", "bookTicker"),
  "binance futures": { ...ofBinance("wss://fstream.binance.com/ws", "depth5@100ms"), isFuture: true, when: ({ E }) => E },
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
    when: ({ data }) => Date.parse(data?.[0]?.timestamp),
  },
  bitstamp: {
    inDollars: true,
    url: "wss://ws.bitstamp.net",
    hello: (coin) => ({ event: "bts:subscribe", data: { channel: `order_book_${coin.toLowerCase()}usd` } }),
    read: ({ event, channel, data }) => (event === "data" ? [channel.slice("order_book_".length).toUpperCase(), data.bids[0], data.asks[0]] : undefined),
    when: ({ data }) => Number(data?.microtimestamp) / 1000,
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
    when: ({ timestamp }) => Date.parse(timestamp),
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
    when: ({ data }) => data?.time,
  },
  lighter: {
    isFuture: true,
    url: "wss://mainnet.zklighter.elliot.ai/stream?readonly=true",
    hello: (coin) => (coin in ON_LIGHTER ? { type: "subscribe", channel: `ticker/${ON_LIGHTER[coin]}` } : undefined),
    ping: { type: "ping" },
    read: ({ ticker }) => (ticker ? [ticker.s, [ticker.b.price, ticker.b.size], [ticker.a.price, ticker.a.size]] : undefined),
    when: ({ timestamp }) => timestamp,
  },
  aster: { ...ofBinance("wss://fstream.asterdex.com/ws", "depth5@100ms"), isFuture: true, when: ({ E }) => E },
};

/** This coin is never quiet. While it is heard, an offer for another one stands. */
const LOUD = "BTC";
/** Asked faster, some hang up. */
const ASK_MS = 500;
/** One that hangs up on a coin does it within this time, so nothing else is asked until then. */
const ANSWER_MS = 2000;
/** A line without an offer for this long is opened anew. */
const DEAD_MS = 10_000;
/** A market counts as heard for this long, but its price only for `SILENT_MS`: if most lines stall, theirs are old ones. */
const AWAY_MS = 3000;
/** Two clocks part by less than this share of the time. What is late for longer stays late: with more, it would soon count as new. */
const DRIFT = 0.00005;
/** One message with a wrong time makes those after it seem this much later at most. */
const FALL_MS = 100;
/** What was heard later than now by more than this was heard before this clock was set back. */
const BACK_MS = 100;
/** A coin that a market hung up on is asked for again after this long. */
const REFUSED_MS = 3_600_000;
/** One whose offers have not changed for this long is left out: trade there may have been halted. */
const STANDS_MS = 60_000;
/** Fewer than this make no price. */
export const ENOUGH = 5;
/** Nor do futures without so many that trade the coin itself. */
const ENOUGH_SPOT = 3;
/** So many of the highest and of the lowest are left out, which is as many as one exchange has here. */
const EDGE = 2;
/** If those that are left are further apart than this, nobody can tell which is right. */
export const FAR = 0.003;
/** Before anything is learned, the prices for the coin itself have to be this close together. On two hours of 29 December 2026 they always
 * were within 0.07%. */
export const CLOSE = 0.002;
/** Further apart than this is unusual. Prices go on, but what is sold on them should pay less. */
const RESTLESS = 0.0007;
/** One that is usually further than this from the others trades another coin by that name, or nobody knows what. */
const ODD = 0.05;
/** What is usual is learned once a second, as the average of about ten minutes. */
const LEARN_MS = 1000;
export const LONG = 600;
/** What USDT is worth is good for this long after somebody last agreed. */
const RATE_MS = 60_000;
const SAVE_MS = 60_000;
const FEW = "Too few exchanges are heard";
/** What was learned is good for a day. */
const KEPT_MS = 86_400_000;
/** But it counts no more than the average of a minute, as it may have changed meanwhile. */
const KEPT_TIMES = 60;
const PING_MS = 15_000;

const mean = (all: number[]) => all.reduce((sum, one) => sum + one, 0) / all.length;
const median = (all: number[]) => {
  const sorted = all.toSorted((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

function follow(market: Market, coins: string[], isOutage: (coin: string) => boolean, isAhead: (took: number) => boolean) {
  const offers = new Map<string, { said: string; price: number | undefined; changed: number }>();
  /** How often in a row the line ended right after it was asked for a coin, without a word on it. Some hang up on one they don't have. */
  const refused = new Map<string, number>();
  let heard = 0;
  const isRefused = (coin: string) => (refused.get(coin) ?? 0) > 1;
  /** How long its offers take to get here at least, give or take what the two clocks differ. A new line keeps it, or it would take what
   * comes late from the start for the usual. */
  let least = Infinity, before = 0;
  /** That when the clock was last looked at. */
  let usual: number | undefined;
  /** How much longer the last one took. */
  let late = 0;
  let asked: { coin: string; at: number } | undefined;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  let turn: NodeJS.Timeout;
  let again: NodeJS.Timeout | undefined;
  const wanted = () => [...new Set([LOUD, ...coins])].filter((coin) => !isRefused(coin) || isOutage(coin));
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
    asked = undefined;
    let isFirst = true;
    reopen(DEAD_MS);
    const ask = ([coin, ...rest]: string[]) => {
      if (mine !== socket) return;
      // An exchange can end what it says of one coin alone.
      if (!coin) return void (turn = setTimeout(() => ask(wanted().filter((one) => performance.now() - (offers.get(one)?.changed ?? -Infinity) >= STANDS_MS)), STANDS_MS));
      const at = performance.now(), hello = market.hello(coin);
      asked = { coin, at };
      if (hello) mine.send(JSON.stringify(hello));
      const next = () => {
        if (!hello || offers.has(coin) || performance.now() - at >= ANSWER_MS) ask(rest);
        else turn = setTimeout(next, ASK_MS);
      };
      turn = setTimeout(next, ASK_MS);
    };
    mine.onopen = () => {
      if (market.first) mine.send(JSON.stringify(market.first));
      ask(wanted());
    };
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return;
      try {
        const message = JSON.parse(String(data)), now = performance.now();
        const [pair, bid, ask] = market.read(message) ?? [];
        const took = now - (market.when?.(message) || now);
        // A word that is no offer shows nothing of the market. Nor does a time that is still to come: all after it would seem late.
        if (!pair || isAhead(took)) return;
        reopen(DEAD_MS);
        least = Math.max(Math.min(took, least + (now - before) * DRIFT), isFirst || least === Infinity ? -Infinity : least - FALL_MS);
        [before, isFirst] = [now, false];
        late = took - least;
        const at = Date.now() - late;
        heard = heard > Date.now() ? at : Math.max(heard, at);
        const said = JSON.stringify([bid, ask]);
        const coin = /^(.+?)(?:[-_/]?USDT?(?:-SWAP)?)?$/.exec(pair)![1]!;
        if (offers.get(coin)?.said === said) return;
        const [b, a] = [bid, ask].map((offer) => (Number(offer?.[1]) > 0 ? Number(offer![0]) : 0)) as [number, number];
        // Without offers on both sides there is no price. Sizes count for nothing else: a large offer that nobody takes costs nothing.
        offers.set(coin, { said, price: b > 0 && a >= b ? (b + a) / 2 : undefined, changed: performance.now() });
        if (refused.delete(coin) && !refused.size) again = void clearTimeout(again);
      } catch {
        // No news of offers.
      }
    };
    // Always followed by the end of the line, which is dealt with there.
    mine.onerror = () => {};
    mine.onclose = () => {
      if (mine !== socket) return;
      // A line on which nothing was heard says nothing of the coin.
      if (asked && offers.has(LOUD) && !offers.has(asked.coin) && performance.now() - asked.at < ANSWER_MS) {
        refused.set(asked.coin, (refused.get(asked.coin) ?? 0) + 1);
        again ??= setTimeout(() => {
          again = undefined;
          refused.clear();
          open();
        }, REFUSED_MS);
      }
      offers.clear();
      clearTimeout(turn);
      reopen(1000);
    };
  };
  open();
  const pings = market.ping && setInterval(() => socket?.readyState === 1 && socket.send(typeof market.ping === "string" ? market.ping : JSON.stringify(market.ping)), PING_MS);
  return {
    isRefused,
    isLate: () => late >= FRESH_MS,
    /** What was usual may be from before a jump of the clock. */
    anew: () => void ([least, usual] = [Infinity, undefined]),
    /** This clock got ahead by so much since the last time, or behind, and its offers take as long as before. */
    moved(by: number) {
      if (!market.when) return;
      // If it fell behind, the offers since then seemed quicker than any, which is no news of what is usual.
      if (usual !== undefined) least = (by < 0 ? Math.max(least, usual) : least) + by;
      if (least < Infinity) usual = least;
    },
    /** It would look new again once the clock is there, so the line counts as heard only from its next word on. */
    forget: () => {
      if (heard > Date.now() + BACK_MS) heard = 0;
    },
    said(coin: string, within: number) {
      const now = offers.get(coin);
      return now?.price && since(heard) < within && performance.now() - now.changed < STANDS_MS ? { price: now.price, at: heard } : undefined;
    },
    stop: () => {
      clearTimeout(retry);
      clearTimeout(turn);
      clearTimeout(again);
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

/** One price of the markets for a coin itself and of its futures, each corrected for its usual distance. Futures count only while they
 * agree with the others, as they can leave the coin for long. */
export function together(spot: Said[], futures: Said[]) {
  if (spot.length < ENOUGH_SPOT) return;
  const [own, theirs] = [spot, futures].map((all) => median(all.map(({ price }) => price))) as [number, number];
  const isSplit = Math.abs(theirs / own - 1) > RESTLESS;
  const now = middle(isSplit ? spot : [...spot, ...futures]);
  return now && { ...now, isUnsettled: isSplit || now.apart > RESTLESS };
}

/** Makes one price of what each market says in dollars. As each is corrected for its usual distance from the others, it hardly matters
 * who is heard just now. The level is that of the markets for the coin itself. If it makes none, `without` is told why. */
export function blend(shares: Shares = new Map(), without: (why: "few" | "apart") => void = () => {}) {
  let learnt = -Infinity;
  /** Until so much is learned after a start with nothing, the price is unsettled. */
  let looks = Math.max(0, ...[...shares.values()].map(({ times }) => times));
  const isFuture = (name: string) => !!MARKETS[name]!.isFuture;
  const isOdd = ({ share }: { share: number }) => Math.abs(share - 1) > ODD;
  const count = (said: Map<string, Said>) => {
    const [spot, futures] = [false, true].map((kind) => [...said].flatMap(([name, { price, at }]) => {
      const usual = shares.get(name);
      return usual && !isOdd(usual) && isFuture(name) === kind ? { price: price / usual.share, at } : [];
    })) as [Said[], Said[]];
    return together(spot, futures);
  };
  const start = (said: Map<string, Said>, isWrong: boolean) => {
    const plain = middle([...said].filter(([name]) => !isFuture(name)).map(([, one]) => one), ENOUGH_SPOT);
    if (said.size < ENOUGH || !plain || plain.apart > CLOSE) return;
    // What was learned is wrong only if all of them agree without it.
    if (isWrong && middle([...said.values()])!.apart > CLOSE) return;
    if (isWrong) shares.clear();
    if (!shares.size) looks = 0;
    for (const [name, { price }] of said) if (!shares.has(name)) shares.set(name, { share: price / plain.price, times: 1 });
  };
  const learn = (said: Map<string, Said>, now: number) => {
    for (const [name, { price }] of said) {
      const { share, times } = shares.get(name) ?? { share: price / now, times: 0 };
      shares.set(name, { share: share + (price / now - share) / Math.min(times + 1, LONG), times: times + 1 });
    }
    const spot = [...shares].filter(([name, usual]) => !isFuture(name) && !isOdd(usual)).map(([, { share }]) => share);
    // Slowly, so that the price makes no step when a market comes or goes.
    const level = spot.length >= ENOUGH_SPOT ? 1 + (median(spot) - 1) / LONG : 1;
    for (const one of shares.values()) one.share /= level;
  };
  return (said: Map<string, Said>) => {
    let now = count(said);
    if (!now || now.apart > FAR) {
      start(said, !!now);
      now = count(said);
    }
    // Without a price nothing is learned, or a split would become what is usual.
    if (!now || now.apart > FAR) {
      // With nothing learned, enough of them make none only if they agree too little to begin with.
      const isEnough = said.size >= ENOUGH && [...said.keys()].filter((name) => !isFuture(name)).length >= ENOUGH_SPOT;
      return void without(now || (!shares.size && isEnough) ? "apart" : "few");
    }
    if (performance.now() - learnt >= LEARN_MS) {
      learn(said, now.price);
      learnt = performance.now();
      looks++;
    }
    return { ...now, isUnsettled: now.isUnsettled || looks < KEPT_TIMES };
  };
}

/** What USDT is worth, by what Bitcoin costs in dollars at some exchanges and in USDT at others. It moves 13 of 16 markets at once, so it
 * follows slowly, and one exchange alone never moves it.
 *
 * | Heard | It goes towards                            | There is a price while   | It is settled while |
 * | ----- | ------------------------------------------ | ------------------------ | ------------------- |
 * | three | the middle one                             | that one agrees          | that one agrees     |
 * | two   | the nearer one, or none if it lies between | one of them agrees       | both agree          |
 * | one   | none                                       | that one agrees          | never               |
 * | none  | none                                       | never                    | never               |
 *
 * They agree within `RESTLESS` of what it was. A price goes on for `RATE_MS` after that, but ends at once if what it goes towards is `FAR`
 * away. Two that are missed for less than `AWAY_MS` leave it settled. It starts once two agree with each other. */
export function worth() {
  let rate: number | undefined;
  let learnt = -Infinity, sure = -Infinity, settled = -Infinity;
  return (dollars: number[], usdt: number[]) => {
    const now = usdt.length < ENOUGH_SPOT ? [] : dollars.map((price) => price / median(usdt));
    if (!rate) {
      const sorted = now.toSorted((a, b) => a - b);
      if (!sorted.some((one, i) => one / sorted[i - 1]! - 1 <= RESTLESS)) return;
      rate = median(now);
    }
    const off = now.map((one) => one / rate! - 1);
    // Who is missing votes for what it was.
    const towards = median([...off, 0, 0, 0].slice(0, Math.max(3, off.length)));
    const agree = (off.length > 2 ? [towards] : off).map((one) => Math.abs(one) <= RESTLESS);
    if (agree.includes(true)) sure = performance.now();
    if (off.length > 1 && !agree.includes(false)) settled = performance.now();
    if (off.length > 1 && performance.now() - learnt >= LEARN_MS) {
      rate *= 1 + Math.max(-FAR, Math.min(FAR, towards)) / LONG;
      learnt = performance.now();
    }
    return Math.abs(towards) <= FAR && performance.now() - sure < RATE_MS ? { rate, isSure: !agree.includes(false) && performance.now() - settled < AWAY_MS } : undefined;
  };
}

/** By coin, with when it last had a price. */
type Kept = Record<string, { at: number; shares: [name: string, share: number, times: number][] }>;
function readKept(file: string): Kept {
  try {
    return Object.fromEntries(Object.entries(load(file) as Kept).filter(([, { at }]) => since(at) < KEPT_MS));
  } catch {
    // It is learned anew.
    return {};
  }
}

/** Follows some coins at all exchanges, over one line to each market. What it learns of them is kept in `file`. */
export function exchanges(coins: string[], file?: string, onError: (error: unknown) => void = console.error, onJump: (ms: number) => void = () => {}) {
  // If fewer than make a price would be left, it is the network that ends the lines.
  const isOutage = (coin: string): boolean => all.filter(({ isRefused }) => !isRefused(coin)).length < ENOUGH;
  const all = Object.entries(MARKETS).map(([name, market]) => ({ name, market, ...follow(market, coins, isOutage, (took) => clock.isAhead(took)) }));
  const kept = file ? readKept(file) : {};
  const worthNow = worth();
  const usdt = () => {
    const [dollars, others] = [true, false].map((side) =>
      all.flatMap(({ market, said }) => (!market.isFuture && !!market.inDollars === side && said(LOUD, SILENT_MS)?.price) || []));
    return worthNow(dollars!, others!);
  };
  const each = new Map(coins.map((coin) => {
    const shares: Shares = new Map(kept[coin]?.shares.flatMap(([name, share, times]) => (name in MARKETS ? [[name, { share, times: Math.min(times, KEPT_TIMES) }]] : [])));
    let why: string | undefined;
    const price = blend(shares, (lacks) => void (why = lacks === "few" ? FEW : "The exchanges are too far apart")), learned = { at: kept[coin]?.at ?? 0 };
    let told: { price: number; at: number; isUnsettled: boolean } | undefined;
    const latest = () => {
      for (const { forget } of all) forget();
      if (told && told.at > Date.now() + BACK_MS) told = undefined;
      const now = usdt();
      why = "Too few exchanges say what USDT is worth, or they are too far apart";
      if (!now) return;
      const within = (ms: number) => all.flatMap(({ name, market, said }) => {
        const one = said(coin, ms);
        return one ? [[name, { price: one.price * (market.inDollars ? 1 : now.rate), at: one.at }] as const] : [];
      });
      // Who is late would leave a post too little time. But if all are, one that may land is better than none.
      const made = price(new Map(within(FRESH_MS))) ?? (why === FEW ? price(new Map(within(SILENT_MS))) : undefined);
      if (!made) return;
      learned.at = Date.now();
      const isUnsettled = made.isUnsettled || !now.isSure;
      // The feed takes nothing older than what it has, so that stands with its own time. If this clock ran ahead then, it counts no more.
      if (told && made.at < told.at && told.at <= Date.now()) return since(told.at) < SILENT_MS ? { ...told, isUnsettled: isUnsettled || told.isUnsettled } : undefined;
      return (told = { price: made.price, at: made.at, isUnsettled });
    };
    return [coin, { shares, latest, learned, why: () => why }] as const;
  }));
  /** How many are heard for a coin. */
  const heard = (coin: string) => all.filter(({ said, isLate }) => said(coin, AWAY_MS) && !isLate()).length;
  const clock = watchClock((by) => {
    all.forEach((one) => one.moved(by));
    if (Math.abs(by) >= FRESH_MS) onJump(by);
  }, () => all.forEach((one) => one.anew()));
  const most = new Map<string, number>();
  // Also while nobody asks for a price.
  const learning = setInterval(() => {
    for (const one of each.values()) one.latest();
  }, LEARN_MS);
  let saved: Promise<void> | undefined;
  const saving = file && setInterval(() => {
    if (!usdt()) return;
    const now = Object.fromEntries([...each].map(([coin, { shares, learned }]) => [coin, { ...learned, shares: [...shares].map(([name, { share, times }]) => [name, share, times]) }]));
    saved = replaceAside(file, toText(now)).catch(onError);
  }, SAVE_MS);
  return {
    heard,
    /** Whether fewer than half are heard of those that were, or of all if the coin is traded everywhere. */
    isFew(coin: string, isEverywhere: boolean) {
      const now = heard(coin);
      most.set(coin, Math.max(now, most.get(coin) ?? (isEverywhere ? all.length : 0)));
      return 2 * now < most.get(coin)!;
    },
    of: (coin: string): PriceSource => ({ latest: each.get(coin)!.latest, why: each.get(coin)!.why, stop: () => {} }),
    stop: () => {
      clock.stop();
      clearInterval(learning);
      clearInterval(saving);
      all.forEach((one) => one.stop());
      return saved;
    },
  };
}
