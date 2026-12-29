// What it costs to push the gateway's price of a coin for a moment, by what the exchanges' order books have on offer.
//   node evidence/push.ts record FILE    until it is stopped: every five seconds a line for each book: [time, coin, market, bids, asks]
//   node evidence/push.ts FILE
import { appendFileSync, createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { FAR, LONG, MARKETS, together } from "../gateway/src/exchanges.ts";

const EVERY_MS = 5000;
/** How far the price is pushed, in dollars. Rows on Tapline's board are $0.00001 of XLM, and $5 of Bitcoin, or $2 at the least. */
const PUSHES: Record<string, number[]> = { BTC: [2, 5, 15, 25], XLM: [0.00001, 0.00003, 0.00005] };
/** Only so much of a book is kept. */
const NEAR = 0.005;
/** What a stranger without a discount pays for buying and selling again. */
const FEES = 0.002, FUTURES_FEES = 0.001;
/** What USDT is worth follows Bitcoin's price at two of the three exchanges that trade it in dollars, if it is held away there for so long. */
const HELD_S = [60, 300];
/** A market's usual distance from the others is that of so long before and after. */
const USUAL_MS = 300_000;
const ON_LIGHTER: Record<string, number> = { BTC: 1, XLM: 119 };

type Level = [price: number, size: number];
type Book = { bids: unknown[]; asks: unknown[] };
/** `size` is what one contract holds. */
const books: Record<string, (coin: string) => { url: string; body?: object; size?: number; read(answer: any): Book }> = {
  binance: (coin) => ({ url: `https://data-api.binance.vision/api/v3/depth?symbol=${coin}USDT&limit=1000`, read: (d) => d }),
  "binance futures": (coin) => ({ url: `https://fapi.binance.com/fapi/v1/depth?symbol=${coin}USDT&limit=500`, read: (d) => d }),
  okx: (coin) => ({ url: `https://www.okx.com/api/v5/market/books?instId=${coin}-USDT&sz=400`, read: (d) => d.data[0] }),
  "okx futures": (coin) => ({ url: `https://www.okx.com/api/v5/market/books?instId=${coin}-USDT-SWAP&sz=400`, size: coin === "BTC" ? 0.01 : 100, read: (d) => d.data[0] }),
  bybit: (coin) => ({ url: `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${coin}USDT&limit=200`, read: (d) => ({ bids: d.result.b, asks: d.result.a }) }),
  "bybit futures": (coin) => ({ url: `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${coin}USDT&limit=200`, read: (d) => ({ bids: d.result.b, asks: d.result.a }) }),
  bitget: (coin) => ({ url: `https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${coin}USDT&limit=150`, read: (d) => d.data }),
  "bitget futures": (coin) => ({ url: `https://api.bitget.com/api/v2/mix/market/merge-depth?productType=usdt-futures&symbol=${coin}USDT&limit=max`, read: (d) => d.data }),
  gate: (coin) => ({ url: `https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${coin}_USDT&limit=500`, read: (d) => d }),
  "gate futures": (coin) => ({ url: `https://fx-api.gateio.ws/api/v4/futures/usdt/order_book?contract=${coin}_USDT&limit=300`, size: coin === "BTC" ? 0.0001 : 10, read: (d) => d }),
  kraken: (coin) => ({ url: `https://api.kraken.com/0/public/Depth?pair=${coin === "BTC" ? "XBT" : coin}USD&count=500`, read: (d) => Object.values(d.result)[0] as Book }),
  bitstamp: (coin) => ({ url: `https://www.bitstamp.net/api/v2/order_book/${coin.toLowerCase()}usd/`, read: (d) => d }),
  coinbase: (coin) => ({ url: `https://api.exchange.coinbase.com/products/${coin}-USD/book?level=2`, read: (d) => d }),
  hyperliquid: (coin) => ({ url: "https://api.hyperliquid.xyz/info", body: { type: "l2Book", coin }, read: (d) => ({ bids: d.levels[0], asks: d.levels[1] }) }),
  lighter: (coin) => ({ url: `https://mainnet.zklighter.elliot.ai/api/v1/orderBookOrders?limit=200&market_id=${ON_LIGHTER[coin]}`, read: (d) => d }),
  aster: (coin) => ({ url: `https://fapi.asterdex.com/fapi/v1/depth?symbol=${coin}USDT&limit=500`, read: (d) => d }),
};

/** Each writes its levels in its own way. */
const level = (one: any): Level => (Array.isArray(one) ? [Number(one[0]), Number(one[1])] : [Number(one.price ?? one.px ?? one.p), Number(one.remaining_base_amount ?? one.sz ?? one.s)]);

async function record(to: string) {
  const look = (coin: string, name: string) => async () => {
    const { url, body, size = 1, read } = books[name]!(coin);
    const answer = await fetch(url, { signal: AbortSignal.timeout(4000), ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const { bids, asks } = read(await answer.json());
    const [b, a] = [bids.map(level).sort((x, y) => y[0] - x[0]), asks.map(level).sort((x, y) => x[0] - y[0])];
    const mid = (b[0]![0] + a[0]![0]) / 2;
    const near = (side: Level[]) => side.filter(([price]) => Math.abs(price / mid - 1) < NEAR).map(([price, amount]) => [price, amount * size]);
    appendFileSync(to, `${JSON.stringify([Date.now(), coin, name, near(b), near(a)])}\n`);
  };
  for (const coin of ["BTC", "XLM"]) for (const name of Object.keys(MARKETS)) {
    const once = () => void look(coin, name)().catch((error) => console.error(coin, name, String(error)));
    once();
    setInterval(once, EVERY_MS);
  }
}

/** The price that the gateway makes of what these markets say. */
const made = (names: string[], all: number[]) => {
  const of = (isFuture: boolean) => all.flatMap((price, i) => (!!MARKETS[names[i]!]!.isFuture === isFuture ? { price, at: 0 } : []));
  return together(of(false), of(true))?.price;
};
const mean = (all: number[]) => all.reduce((sum, one) => sum + one, 0) / all.length;
const quantile = (all: number[], part: number) => all.toSorted((a, b) => a - b)[Math.floor((all.length - 1) * part)] ?? NaN;
const mid = ([bids, asks]: [Level[], Level[]]) => (bids[0]![0] + asks[0]![0]) / 2;

/** To where a middle goes, for how much money, and how much of that is lost by paying more than the middle was. The pusher eats offers, and
 * puts a small one of their own right behind the next. */
function steps([bids, asks]: [Level[], Level[]], isUp: boolean) {
  const middleNow = mid([bids, asks]), eat = isUp ? asks : bids, tick = Math.min(...eat.slice(1).map(([price], i) => Math.abs(price - eat[i]![0])).filter((gap) => gap > 0));
  let [money, amount] = [0, 0];
  const all = [{ to: middleNow, money: 0, lost: 0 }];
  for (const [price, size] of eat) {
    all.push({ to: price - ((isUp ? 1 : -1) * tick) / 2, money, lost: Math.abs(money - amount * middleNow) });
    [money, amount] = [money + price * size, amount + size];
  }
  return all;
}

async function count(from: string) {
  const byCoin = new Map<string, Map<string, { at: number; book: [Level[], Level[]] }[]>>();
  for await (const line of createInterface({ input: createReadStream(from) })) {
    const [at, coin, name, bids, asks] = JSON.parse(line) as [number, string, string, Level[], Level[]];
    if (!bids.length || !asks.length) continue;
    if (!byCoin.has(coin)) byCoin.set(coin, new Map());
    const byName = byCoin.get(coin)!;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name)!.push({ at, book: [bids, asks] });
  }
  for (const [coin, byName] of byCoin) {
    const names = [...byName.keys()], pushes = PUSHES[coin]!, found = pushes.map(() => ({ lost: [] as number[], money: [] as number[], markets: [] as number[], held: HELD_S.map(() => [] as number[]) }));
    const prices: number[] = [];
    for (const { at } of byName.get(names[0]!)!) {
      const now = names.map((name) => byName.get(name)!.findLast((one) => Math.abs(one.at - at) < EVERY_MS)?.book);
      if (now.some((book) => !book)) continue;
      const usual = names.map((name) => mean(byName.get(name)!.filter((one) => Math.abs(one.at - at) < USUAL_MS).map(({ book }) => mid(book))));
      const own = now.map((book, i) => mid(book!) / usual[i]!), before = made(names, own);
      if (!before) continue;
      const price = quantile(usual, 0.5);
      prices.push(price);
      const best = pushes.map(() => ({ lost: Infinity, money: Infinity, markets: 0 }));
      for (const isUp of [true, false]) {
        const sign = isUp ? 1 : -1, all = now.map((book) => steps(book!, isUp));
        for (let up = 0.00002; up < 0.004; up *= 1.15) {
          // All pushed to one level, the cheapest first.
          const ways = all.flatMap((steps, i) => {
            const way = steps.find(({ to }) => sign * (to / usual[i]! / (before * (1 + sign * up)) - 1) >= 0);
            const fees = names[i] === "lighter" ? 0 : / futures$|hyperliquid|aster/.test(names[i]!) ? FUTURES_FEES : FEES;
            return way && way.to !== steps[0]!.to ? [{ i, to: way.to / usual[i]!, money: way.money, lost: way.lost + fees * way.money }] : [];
          }).sort((a, b) => a.lost - b.lost);
          const after = own.slice();
          let [lost, money] = [0, 0];
          for (const [n, push] of ways.entries()) {
            after[push.i] = push.to;
            [lost, money] = [lost + push.lost, money + push.money];
            const moved = sign * ((made(names, after) ?? before) / before - 1) * price;
            pushes.forEach((far, i) => { if (moved >= far && lost < best[i]!.lost) best[i] = { lost, money, markets: n + 1 }; });
          }
        }
      }
      if (coin === "BTC") for (const [i, far] of pushes.entries()) for (const [j, seconds] of HELD_S.entries()) {
        const share = far / price / (1 - Math.exp(-seconds / LONG));
        const ways = [true, false].map((isUp) => {
          const lost = now.flatMap((book, k) => {
            const way = MARKETS[names[k]!]!.inDollars && steps(book!, isUp).find(({ to }) => Math.abs(to / mid(book!) - 1) >= share);
            return way ? [way.lost + FEES * way.money] : [];
          }).sort((a, b) => a - b);
          return lost.length > 1 && share <= FAR ? lost[0]! + lost[1]! : Infinity;
        });
        found[i]!.held[j]!.push(Math.min(...ways));
      }
      best.forEach((one, i) => { for (const key of ["lost", "money", "markets"] as const) found[i]![key].push(one[key]); });
    }
    const dollars = (sum: number) => (sum < 10 ? `$${sum.toFixed(2)}` : `$${Math.round(sum).toLocaleString("en")}`);
    console.log(`\n${coin}, ${names.length} markets, ${prices.length} looks from ${new Date(byName.get(names[0]!)![0]!.at).toISOString()} to ${new Date(byName.get(names[0]!)!.at(-1)!.at).toISOString()}`);
    pushes.forEach((far, i) => {
      const { lost, money, markets, held } = found[i]!;
      console.log(`Pushed by $${far >= 1 ? far : far.toFixed(5)}, ${((100 * far) / quantile(prices, 0.5)).toFixed(3)}%: ${dollars(quantile(lost, 0.5))} lost in the middle, ${dollars(quantile(lost, 0.05))} in the cheapest 5 of 100 moments, with ${dollars(quantile(money, 0.5))} at hand, at ${quantile(markets, 0.5)} markets`);
      const long = HELD_S.flatMap((seconds, j) => { const sum = quantile(held[j]!, 0.5); return Number.isFinite(sum) ? `${dollars(sum)} in ${seconds} seconds` : []; });
      if (long.length) console.log(`  or, with every other coin's price, by holding Bitcoin away at two of the three that trade it in dollars: ${long.join(", ")}`);
    });
  }
}

const [what, file] = process.argv.slice(2) as [string, string?];
if (what === "record") await record(file!);
else await count(what);
