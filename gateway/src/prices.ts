import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, isThruputError } from "@thruputchain/client";
import { FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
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
export const SLOW_MS = 200;
/** So what is older than this is left out if there is enough without it. A post needs up to 73 ms to its block, as counted on a session of
 * 105 blocks a second. */
export const FRESH_MS = 400;

/** At rest a price comes this long after each second began, so that no second goes without one. */
const INTO_SECOND_MS = 100;
/** Prices due at the same moment are this little apart. */
const JOIN_MS = 5;
const PUSH_GAS = 50_000_000n;

const nanoseconds = (ms: number) => BigInt(Math.round(ms)) * 1_000_000n;

export interface PriceSource {
  /** `at` is when the source said it, by this clock. */
  latest(): { price: number; at: number; /** The source itself warns of it. */ isDoubted?: boolean; /** What it is made from is unusually far apart. */ isUnsettled?: boolean } | undefined;
  /** Why it has none, if it had none when it was last asked. */
  why?(): string | undefined;
  stop(): void;
}

/** Milliseconds between a time by this clock and now, either way, as the clock can be set meanwhile: what was said before that counts as old. */
export const since = (time: number) => Math.abs(Date.now() - time);

/** A source that says nothing for as long as it is `off`. */
export const unless = (off: () => boolean, source: PriceSource): PriceSource => ({
  ...source,
  latest: () => (off() ? undefined : source.latest()),
  why: () => (off() ? "The operator stopped it" : source.why?.()),
});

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
  /** Why there is no price, and for how many seconds. */
  missing(): { why: string; seconds: number } | undefined;
}

const CALM_MS = 5000;
/** A price is also unsettled at a start, and for five seconds after it was or there was none, whatever the cause. */
export function calm(source: PriceSource): CalmSource {
  let stirred = performance.now();
  /** When there was one last, if there is none. */
  let gone: number | undefined;
  const latest = () => {
    const now = source.latest();
    if (!now || now.isUnsettled) stirred = performance.now();
    gone = now ? undefined : (gone ?? performance.now());
    return now && { ...now, isUnsettled: performance.now() - stirred < CALM_MS };
  };
  return {
    ...source,
    latest,
    missing: () => (latest() || gone === undefined ? undefined : { why: source.why?.() ?? "The gateway can't tell why", seconds: Math.floor((performance.now() - gone) / 1000) }),
  };
}

/** The feeds that have a source, as /status has them, each time as their price is then. */
export const shown = (feeds: { name: string; engine: string }[], sources: Map<string, CalmSource>) =>
  feeds.filter(({ name }) => sources.has(name)).map(({ name, engine }) => ({
    name,
    engine,
    get unsettled() { return sources.get(name)!.latest()?.isUnsettled || undefined; },
    get missing() { return sources.get(name)!.missing(); },
  }));

type Push = ReturnType<typeof pushOf>;
/** The call that posts a price, and says that it is unsettled if so: apps can pay less then. */
function pushOf(feed: ContractAddress, isUnsettled: boolean, args: { price: bigint; seen: bigint; until: bigint }) {
  const method = isUnsettled ? FlybyMoments.v0_1.pushApart : FlybyFeed.v0_1.push;
  return { invocation: method.invocation(feed, gas(), args), method };
}

/** Whether a feed can say that its price is unsettled. In a session from before that, it can't. */
export async function canMark(client: Parameters<typeof FlybyMoments.v0_1.first.view>[0]["client"], feed: ContractAddress) {
  for (let tries = 1; ; tries++) {
    try {
      await FlybyMoments.v0_1.first.view({ client, address: feed, args: { at: 0n } });
      return true;
    } catch (e) {
      // A price without the mark is taken by every feed, so in doubt it goes without. An engine that is busy can still say it.
      if (isThruputError(e, "contractViewFailed") || tries === 25) return false;
      await sleep(200);
    }
  }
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

/** Posts the source's price to the feed ten times a second. `join` sends the prices of a
 * session at rest, and the first one after it. */
export function postPrices(
  wallet: Pick<Wallet, "execute"> & { join?: ReturnType<typeof together> },
  feed: ContractAddress,
  source: PriceSource,
  pace: Pick<Pace, "blockMs"> & Partial<Pick<Pace, "resting" | "onWake">>,
  onError: (error: unknown) => void,
  marks = true,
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
    if (!wakes && !rests && performance.now() - at < POST_MS) return;
    at = performance.now();
    // A price that a busy engine held up is worth nothing. But if blocks are far apart, it waits for the next one. At rest it makes its own.
    const blockMs = pace.blockMs(), waits = rests ? REST_LAND_MS : blockMs >= SLOW_MS ? 2 * blockMs : 0;
    const until = Math.max(now.at + SILENT_MS, waits && Date.now() + waits);
    // Each is newer than the last, or one that was overtaken could replace it: offers can change while the oldest one stands.
    const seen = nanoseconds(now.at);
    told = seen <= told ? told + 1n : seen;
    const price = BigInt(Math.round(now.price * PRICE));
    const push = pushOf(feed, marks && !!now.isUnsettled, { price, seen: told, until: nanoseconds(until) });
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
