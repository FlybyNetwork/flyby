import { type Flyby, gas } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Tapline } from "./tapline.ts";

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
