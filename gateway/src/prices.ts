import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress, Invocation } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { gas, type Wallet } from "@flyby/sdk";
import type { Pace } from "./pace.ts";

/** Prices are posted with 8 decimals. */
export const PRICE = 100_000_000;
/** A price is posted this often, changed or not: every one is history kept on disk, and readers can tell by it that the price is live. */
const POST_MS = 100;
/** At rest a price may take this long to land, as nothing is sold on it. */
const REST_LAND_MS = 350;
/** A price that lands longer than this after it was said is refused. A contract sees only when it landed. Tapline sells on it for another
 * half second, so both fit in the second before a column, in which it sells nothing. With blocks `SLOW_MS` apart or more they don't. */
export const SILENT_MS = 500;
/** With blocks this far apart, many prices would be too old in the next one. They have two blocks to land then. */
const SLOW_MS = 200;
/** So what is older than this is left out if there is enough without it. A post needs up to 73 ms to its block, as counted on a session of
 * 105 blocks a second. */
export const FRESH_MS = 400;

/** At rest a price comes this long after each second began, so that no second goes without one. */
const INTO_SECOND_MS = 100;
/** Prices due at the same moment are this little apart. */
const JOIN_MS = 5;
const PUSH_GAS = 50_000_000n;

/** Either way, as this clock can be put right meanwhile. */
export const since = (time: number) => Math.abs(Date.now() - time);
const nanoseconds = (ms: number) => BigInt(Math.round(ms)) * 1_000_000n;

export interface PriceSource {
  /** `at` is when the source said it, by this clock. */
  latest(): { price: number; at: number; /** The source itself warns of it. */ isDoubted?: boolean; /** What it is made from is unusually far apart. */ isUnsettled?: boolean } | undefined;
  stop(): void;
}

/** A source that breaks says so once, and has no price until it works again: a throw in a timer would end the gateway. */
export function careful(source: PriceSource, onError: (error: unknown) => void): PriceSource {
  let isBroken = false;
  return {
    ...source,
    latest: () => {
      try {
        const now = source.latest();
        isBroken = false;
        return now;
      } catch (error) {
        if (!isBroken) onError(error);
        isBroken = true;
      }
    },
  };
}

const CALM_MS = 5000;
/** A price is also unsettled at a start, and for five seconds after it was or there was none, whatever the cause. */
export function calm(source: PriceSource): PriceSource {
  let stirred = Date.now();
  return {
    ...source,
    latest: () => {
      const now = source.latest();
      if (!now || now.isUnsettled) stirred = Date.now();
      return now && { ...now, isUnsettled: since(stirred) < CALM_MS };
    },
  };
}

/** The feeds that have a source, as /status has them, each time as their price is then. */
export const shown = (feeds: { name: string; engine: string }[], sources: Map<string, PriceSource>) =>
  feeds.filter(({ name }) => sources.has(name)).map(({ name, engine }) => ({
    name,
    engine,
    get unsettled() { return (sources.get(name)!.latest()?.isUnsettled ?? true) || undefined; },
  }));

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

/** Posts the source's price to the feed ten times a second. `join` sends the prices of a
 * session at rest, and the first one after it. */
export function postPrices(
  wallet: Pick<Wallet, "execute"> & { join?: ReturnType<typeof together> },
  feed: ContractAddress,
  source: PriceSource,
  pace: Pick<Pace, "blockMs"> & Partial<Pick<Pace, "resting" | "onWake">>,
  onError: (error: unknown) => void,
) {
  const { latest } = careful(source, onError);
  let told = 0n;
  let at = 0;
  let timer: NodeJS.Timeout;
  const post = async (wakes = false) => {
    clearTimeout(timer);
    const rests = !!pace.resting?.();
    const now = latest();
    const next = !rests ? pace.blockMs() : now ? 1000 - (Date.now() % 1000) + INTO_SECOND_MS : INTO_SECOND_MS;
    timer = setTimeout(post, next);
    if (!now) return;
    if (!wakes && !rests && since(at) < POST_MS) return;
    at = Date.now();
    // A price that a busy engine held up is worth nothing. But if blocks are far apart, it waits for the next one. At rest it makes its own.
    const blockMs = pace.blockMs(), waits = rests ? REST_LAND_MS : blockMs >= SLOW_MS ? 2 * blockMs : 0;
    const until = Math.max(now.at + SILENT_MS, waits && at + waits);
    // Each is newer than the last, or one that was overtaken could replace it: offers can change while the oldest one stands.
    const seen = nanoseconds(now.at);
    told = seen <= told ? told + 1n : seen;
    const price = BigInt(Math.round(now.price * PRICE));
    const invocation = FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: told, until: nanoseconds(until) });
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
