import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress, Invocation } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { gas, type Wallet } from "@flyby/sdk";
import type { Pace } from "./pace.ts";

/** Prices are posted with 8 decimals. */
export const PRICE = 100_000_000;
/** An unchanged price is posted again this often, so readers can tell it is live. */
const REPEAT_MS = 100;
/** For a slower feed. Its price is looked at each 100 ms or a little later, and has to be posted within half a second. */
export const EACH_SECOND_MS = 350;
/** After this long without a word the last price is not posted again. A contract sees only when
 * it was posted, so this adds to the age it allows: Tapline's `STALE` and this fit in the second before a column that it sells nothing in. */
export const SILENT_MS = 500;
/** After this long without a word, the connection itself is taken for dead. */
const DEAD_MS = 10_000;

/** At rest a price comes this long after each second began, so that no second goes without one. */
const INTO_SECOND_MS = 100;
/** Prices due at the same moment are this little apart. */
const JOIN_MS = 5;
const PUSH_GAS = 50_000_000n;

const nanoseconds = (ms: number) => BigInt(Math.round(ms)) * 1_000_000n;

export interface PriceSource {
  /** `at` is when the source said it, by this clock. */
  latest(): { price: number; at: number; /** The source itself warns of it. */ isDoubted?: boolean } | undefined;
  stop(): void;
}

/** Milliseconds between a time by this clock and now, either way, as the clock can be set meanwhile: what was said before that counts as old. */
export const since = (time: number) => Math.abs(Date.now() - time);

/** A source that says nothing for as long as it is `off`. */
export const unless = (off: () => boolean, source: PriceSource): PriceSource => ({ latest: () => (off() ? undefined : source.latest()), stop: source.stop });

/** Which of the prices `known` a list in JSON stops, and what else it names. */
export function stoppedIn(text: string, known: string[]) {
  const names: unknown = JSON.parse(text);
  if (!Array.isArray(names)) throw new Error(`stopped-feeds.json should be a list such as ${JSON.stringify(known.slice(0, 1))}`);
  return { stopped: known.filter((name) => names.includes(name)), unknown: names.filter((name) => !known.includes(name)) };
}

function offers(data: unknown) {
  try {
    const { s, b, a } = JSON.parse(String(data));
    return { pair: String(s).toLowerCase(), bid: Number(b), ask: Number(a) };
  } catch {
    return;
  }
}

/** Binance speaks only when an offer changes. This pair is never quiet, so while it is heard, a quieter one's last offers stand. */
const BUSIEST = "btcusdt";
/** But not for longer than this: trade in it may have been halted. */
const STANDS_MS = 60_000;

/** Follows the middle of the best bid and offer on Binance's public market data. */
export function binance(symbol: string): PriceSource {
  let last: { price: number; at: number } | undefined;
  let socket: WebSocket | undefined;
  let retry: NodeJS.Timeout;
  const open = () => {
    socket?.close();
    const pairs = [...new Set([symbol, BUSIEST])].map((pair) => `${pair}@bookTicker`);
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
        saidAt = performance.now();
      }
      if (said !== undefined && performance.now() - saidAt < STANDS_MS) last = { price: said, at: Date.now() };
    };
    mine.onclose = () => {
      if (mine !== socket) return;
      clearTimeout(retry);
      retry = setTimeout(open, 1000);
    };
  };
  open();
  return {
    latest: () => (last && since(last.at) < SILENT_MS ? last : undefined),
    stop: () => {
      clearTimeout(retry);
      const last = socket;
      socket = undefined;
      last?.close();
    },
  };
}

/** Sends what is asked for at the same moment as one call, which makes one block, and says when it is in. */
export function together(wallet: Pick<Wallet, "execute" | "executeCallsAndWait">) {
  let waiting: Invocation[] = [];
  let sent: Promise<void> | undefined;
  const send = async () => {
    await sleep(JOIN_MS);
    const all = waiting;
    [waiting, sent] = [[], undefined];
    try {
      await wallet.executeCallsAndWait({ calls: all.map((invocation) => ({ invocation, method: FlybyFeed.v0_1.push })), gasLimit: gas(PUSH_GAS * BigInt(all.length)) });
    } catch {
      // One that is refused takes the others with it. A feed refuses a price that a newer one overtook, which is no error.
      await Promise.all(all.map((invocation) => wallet.execute({ invocation, gasLimit: gas(PUSH_GAS), expiryBlocks: 100n })));
    }
  };
  return (invocation: Invocation) => {
    waiting.push(invocation);
    return (sent ??= send());
  };
}

/** Posts the source's price to the feed, at most once a block and once in `leastMs`. `join` sends the prices of a
 * session at rest, and the first one after it. */
export function postPrices(
  wallet: Pick<Wallet, "execute"> & { join?: ReturnType<typeof together> },
  feed: ContractAddress,
  source: PriceSource,
  pace: Pick<Pace, "blockMs"> & Partial<Pick<Pace, "resting" | "onWake">>,
  onError: (error: unknown) => void,
  repeatMs = REPEAT_MS,
  leastMs = 0,
) {
  let posted = 0n;
  let at = 0;
  let timer: NodeJS.Timeout;
  const post = async (wakes = false) => {
    clearTimeout(timer);
    const rests = !!pace.resting?.();
    const now = source.latest();
    const next = !rests ? Math.max(leastMs, pace.blockMs()) : now ? 1000 - (Date.now() % 1000) + INTO_SECOND_MS : INTO_SECOND_MS;
    timer = setTimeout(post, next);
    if (!now) return;
    // A price that a busy engine held up is worth nothing. But slow blocks are far apart, except at rest, where the
    // price makes its own, and a slow source stands by its last price: that one is good until it is posted again.
    const again = repeatMs > REPEAT_MS ? repeatMs : 0;
    const until = Math.max(now.at + SILENT_MS, Date.now() + Math.max(again, rests ? 0 : 2 * pace.blockMs()));
    const price = BigInt(Math.round(now.price * PRICE));
    if (!wakes && price === posted && performance.now() - at < repeatMs) return;
    posted = price;
    at = performance.now();
    const invocation = FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: nanoseconds(now.at), until: nanoseconds(until) });
    // Only who wakes the session waits for it: the next block's price must not wait for this one's receipt.
    await (wallet.join && (rests || wakes) ? wallet.join(invocation) : wallet.execute({ invocation, gasLimit: gas(PUSH_GAS), expiryBlocks: 100n })).catch(onError);
  };
  void post();
  const forget = pace.onWake?.(() => post(true));
  return () => {
    clearTimeout(timer);
    forget?.();
  };
}
