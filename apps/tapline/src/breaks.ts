import { type Flyby, gas } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import type { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { isWild } from "./odds.ts";
import { Tapline } from "./tapline.ts";
import type { Verdict } from "./verdict.ts";

/** Most breaks are over before anyone could read of them, and what is shown stays as long as it takes to read. */
const READ_MS = 1500;
/** One that comes back this soon is the same. */
const SAME_MS = 3000;

/** The seconds until squares are back, if what is said of a break names them. */
export function secondsLeft(why: string) {
  const left = / in (\d+) s$/.exec(why)?.[1];
  return left === undefined ? undefined : Number(left);
}

/** Says when to tell of a break in the sale. */
export class Breaks {
  /** Why nothing is on sale, also while it is not shown yet. */
  why = "";
  #began: number | undefined;
  #shown: number | undefined;
  #last = 0;
  #told = "";

  /** What to show at `now`, if nobody can tap because of `why`. */
  show(why: string, now: number, short: boolean) {
    this.why = why;
    if (short) {
      // Nobody asked for a while, as with the page hidden.
      if (now - this.#last > SAME_MS) this.#began = this.#shown = undefined;
      this.#began ??= now;
      this.#last = now;
      if (now - this.#began < READ_MS) return "";
      this.#shown ??= now;
      return (this.#told = why);
    }
    if (!why && this.#shown !== undefined && now - this.#shown < READ_MS) return this.#told;
    this.#shown = undefined;
    if (why || now - this.#last > SAME_MS) this.#began = undefined;
    return why;
  }
}

export const NO_PRICE = "No live price right now. A column that gets too few prices gives untouched stakes back.";
export const LATE = "Short break: the price is late. Your squares stay.";
export const TOO_WILD = "Too wild right now. Squares are back when it calms down. Yours play on.";
export const APART = "No sure price right now: the exchanges don't agree, or too few answer. A column that gets too few prices gives untouched stakes back.";
/** While squares are sold, but pay less. */
export const WILD = "Wild prices, lower odds for now";
export const UNSURE = "The price is a little unsure, lower odds for now";
export const REFUSED = "Stellar refused this board's last totals, so no new squares open until it accepts some. Your squares play on.";

type Quote = Awaited<ReturnType<typeof FlybyFeed.v0_1.quote.view>>["value"];

/** Why nothing can be on sale at `now`, if the price or a refusal is the reason. `silent` is how long no price came, in
 * milliseconds. After a refusal nothing further down would bring squares back. */
export function whyPaused({ silent, isRefused, quote, now, wildest }: { silent: number; isRefused: boolean; quote: Quote; now: number; wildest: bigint }) {
  if (silent > 3000) return NO_PRICE;
  if (isRefused) return REFUSED;
  // The contract sells nothing until it has a minute of unbroken prices.
  const left = quote ? Number(quote.since) + 60 - Math.floor(now / 1000) : 60;
  if (left > 0) return `Squares open in ${left} s`;
  // It takes no taps on a price older than half a second.
  if (now - Number(quote!.at / 1_000_000n) > 500) return LATE;
  if (isWild(quote!, wildest)) return TOO_WILD;
}

/** What a page knows of a refusal. Stellar may take long, so nothing waits for its answer. */
export class Refusal {
  is = false;
  #askedAt = Number.NEGATIVE_INFINITY;
  #asked = 0;
  #heard = 0;
  #last: Verdict = {};
  readonly #ask: (last: Verdict) => Promise<Verdict>;
  readonly #clock: () => number;

  constructor(ask: (last: Verdict) => Promise<Verdict>, clock = () => performance.now()) {
    [this.#ask, this.#clock] = [ask, clock];
  }

  /** Asks again, every ten seconds at most. */
  look() {
    if (this.#clock() - this.#askedAt < 10_000) return;
    this.#askedAt = this.#clock();
    const turn = ++this.#asked;
    this.#ask(this.#last).then((verdict) => {
      // A later one was quicker.
      if (turn > this.#heard) [this.#heard, this.#last, this.is] = [turn, verdict, verdict.ok === false];
    }).catch(console.warn);
  }

  /** Squares are open, so an answer that is still on its way is an old one. */
  over() {
    this.is = false;
    this.#heard = this.#asked;
  }
}

const SHUT: Record<string, string> = {
  LosingFast: "The pool lost a lot in the last hour or two, so no new squares for now",
  PoolTooSmall: "The pool is too empty to open new squares",
};

/** Why the market opens no column, if that is for want of money. The call is only tried, and not sent. */
export async function whyShut(client: Pick<Flyby["client"], "simulateInvocation">, app: ContractAddress, column: number) {
  const { open } = Tapline.v0_1;
  const { calldata, entrypoint } = open.invocation(app, gas(), { column: BigInt(column) });
  const { output } = await client.simulateInvocation({ address: app, calldata, entrypoint });
  if (!("abortData" in output)) return;
  const { variant } = open.decodeException(output.abortData as Uint8Array) as { variant?: string };
  return variant && SHUT[variant];
}
