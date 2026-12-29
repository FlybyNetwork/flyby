import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import { FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
import { gas, type Wallet } from "@flyby/sdk";
import type { Pace } from "./pace.ts";

/** Prices are posted with 8 decimals. */
export const PRICE = 100_000_000;
/** An unchanged price is posted again this often, so readers can tell it is live. */
const REPEAT_MS = 100;
/** Every price is history kept on disk, so a new one waits until the last is this old. */
const LEAST_MS = 100;
/** For a slower feed. An unchanged price has to be posted again within half a second. Every price may take this long to land, so that a
 * short pause of the engine costs none. */
export const EACH_SECOND_MS = 350;
/** After this long without a word the last price is not posted again. A contract sees only when a price landed, not that it can be older by
 * this and `EACH_SECOND_MS`. Both fit in the second before a column, in which Tapline sells nothing. */
export const SILENT_MS = 500;

/** At rest a price comes this long after each second began, so that no second goes without one. */
const INTO_SECOND_MS = 100;
/** Prices due at the same moment are this little apart. */
const JOIN_MS = 5;
const PUSH_GAS = 50_000_000n;

const nanoseconds = (ms: number) => BigInt(Math.round(ms)) * 1_000_000n;

export interface PriceSource {
  /** `at` is when the source said it, by this clock. */
  latest(): { price: number; at: number; /** The source itself warns of it. */ isDoubted?: boolean; /** What it is made from is unusually far apart. */ isUnsettled?: boolean } | undefined;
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

/** What is posted and shown comes from one of these, so that no price goes out without its mark. */
export interface CalmSource extends PriceSource {
  latest(): (NonNullable<ReturnType<PriceSource["latest"]>> & { isUnsettled: boolean }) | undefined;
}

const CALM_MS = 5000;
/** A price is also unsettled at a start, and for five seconds after it was or there was none, whatever the cause. */
export function calm(source: PriceSource): CalmSource {
  let stirred = performance.now();
  return {
    ...source,
    latest: () => {
      const now = source.latest();
      if (!now || now.isUnsettled) stirred = performance.now();
      return now && { ...now, isUnsettled: performance.now() - stirred < CALM_MS };
    },
  };
}

type Push = ReturnType<typeof pushOf>;
/** The call that posts a price, and says that it is unsettled if so: apps can pay less then. */
function pushOf(feed: ContractAddress, isUnsettled: boolean, args: { price: bigint; seen: bigint; until: bigint }) {
  const method = isUnsettled ? FlybyMoments.v0_1.pushApart : FlybyFeed.v0_1.push;
  return { invocation: method.invocation(feed, gas(), args), method };
}

/** Sends what is asked for at the same moment as one call, which makes one block, and says when it is in. */
export function together(wallet: Pick<Wallet, "execute" | "executeCallsAndWait">) {
  let waiting: Push[] = [];
  let sent: Promise<void> | undefined;
  const send = async () => {
    await sleep(JOIN_MS);
    const all = waiting;
    [waiting, sent] = [[], undefined];
    try {
      await wallet.executeCallsAndWait({ calls: all, gasLimit: gas(PUSH_GAS * BigInt(all.length)) });
    } catch {
      // One that is refused takes the others with it. A feed refuses a price that a newer one overtook, which is no error.
      await Promise.all(all.map(({ invocation }) => wallet.execute({ invocation, gasLimit: gas(PUSH_GAS), expiryBlocks: 100n })));
    }
  };
  return (push: Push) => {
    waiting.push(push);
    return (sent ??= send());
  };
}

/** Posts the source's price to the feed when it changes, at once unless it did so just before. `join` sends the prices of a
 * session at rest, and the first one after it. */
export function postPrices(
  wallet: Pick<Wallet, "execute"> & { join?: ReturnType<typeof together> },
  feed: ContractAddress,
  source: PriceSource,
  pace: Pick<Pace, "blockMs"> & Partial<Pick<Pace, "resting" | "onWake">>,
  onError: (error: unknown) => void,
  repeatMs = REPEAT_MS,
) {
  const { latest } = careful(source, onError);
  let posted = 0n, wasUnsettled = false;
  let at = 0;
  let timer: NodeJS.Timeout;
  const post = async (wakes = false) => {
    clearTimeout(timer);
    const rests = !!pace.resting?.();
    const now = latest();
    const next = !rests ? pace.blockMs() : now ? 1000 - (Date.now() % 1000) + INTO_SECOND_MS : INTO_SECOND_MS;
    timer = setTimeout(post, next);
    if (!now) return;
    // A price that a busy engine held up is worth nothing. But slow blocks are far apart, except at rest, where the
    // price makes its own, and a slow source stands by its last price: that one is good until it is posted again.
    const until = Math.max(now.at + SILENT_MS, Date.now() + Math.max(EACH_SECOND_MS, rests ? 0 : 2 * pace.blockMs()));
    const price = BigInt(Math.round(now.price * PRICE)), isUnsettled = !!now.isUnsettled;
    if (!wakes && performance.now() - at < (price === posted && isUnsettled === wasUnsettled ? repeatMs : LEAST_MS)) return;
    [posted, wasUnsettled] = [price, isUnsettled];
    at = performance.now();
    const push = pushOf(feed, isUnsettled, { price, seen: nanoseconds(now.at), until: nanoseconds(until) });
    // Only who wakes the session waits for it: the next block's price must not wait for this one's receipt.
    await (wallet.join && (rests || wakes) ? wallet.join(push) : wallet.execute({ invocation: push.invocation, gasLimit: gas(PUSH_GAS), expiryBlocks: 100n })).catch(onError);
  };
  void post();
  const forget = pace.onWake?.(() => post(true));
  return () => {
    clearTimeout(timer);
    forget?.();
  };
}
