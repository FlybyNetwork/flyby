// What a witness ends with. "All right" only if nothing was left open, "differs" only if the blocks contradict what it names,
// and everything else is "couldn't check". A session whose clock is minutes fast or whose engine was updated can look the same
// as one that differs, and the message says so then.

/** For a script. Neither Node nor npm ends with these by itself. */
export const ENDS = { right: 0, differs: 20, unchecked: 21 } as const;

/** What is on Stellar is proven not to be what the session's blocks say. */
export class Differs extends Error {}

/** All that was compared up to a block. */
export interface Compared {
  block: number;
  time: number;
  commits: number;
  actions: number;
  cashOuts: number;
  /** The last transaction that matches. */
  last?: string;
  /** Actions that ran and failed on Stellar. They match all the same, and it may be the app's own doing. */
  failed: string[];
  /** The state that the check began with, if not with the first block. */
  from?: { block: number; time: number };
  /** The first block whose state was signed on Stellar as we have it, and the transaction. */
  signed?: { block: number; hash: string };
  /** How many signed states can't be compared, as the session's engine began with another first block than ours. */
  unlike?: number;
  /** How many landed that can be from before it. They were not compared. */
  before?: number;
  /** Transactions that no block explains so far. */
  open: string[];
  /** Those that landed a while before the block that explains them, so a clock is wrong. */
  early: string[];
  /** The blocks make commits or cash-outs, and not one is on Stellar. */
  isUnheard: boolean;
}

export const clock = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z/, " UTC");
export const number = (n: number) => n.toLocaleString("en");
export const many = (n: number, what: string) => `${number(n)} ${what}${n === 1 ? "" : "s"}`;
export const words = (e: unknown) => (e as { message?: string } | undefined)?.message || String(e);

const NAMED = 5;
const names = (all: string[]) => all.slice(0, NAMED).join(", ") + (all.length > NAMED ? ` and ${number(all.length - NAMED)} more` : "");

/** What no block explains, or only one that came later. */
export const unsettled = ({ open, early }: Pick<Compared, "open" | "early">) => [
  ...(open.length ? [`Open, as no block explains ${open.length === 1 ? "it" : "them"} so far: ${names(open)}`] : []),
  ...(early.length ? [`More than a minute before the block that explains ${early.length === 1 ? "it" : "them"}, so a clock may be wrong: ${names(early)}`] : []),
];

export function describe({ block, time, commits, actions, cashOuts, last, failed, from, signed, unlike, before, open, early, isUnheard }: Compared) {
  return [
    `block ${number(block)}, made at ${clock(time)}. On Stellar ${many(commits, "commit")}, ${many(actions, "action")} and ${many(cashOuts, "cash-out")} match${last ? `, the last in ${last}` : ""}`,
    ...(from ? [`It began with the state that the session gave of block ${number(from.block)}, made at ${clock(from.time)}. All before that is taken on trust, with ${many(before ?? 0, "transaction")} on Stellar that can be from then`] : []),
    ...(signed ? [`The state after block ${number(signed.block)} is the one that was signed on Stellar in ${signed.hash}`] : from ? ["No state since then was signed on Stellar"] : []),
    ...(unlike ? [`${many(unlike, "state")} signed on Stellar can't be compared, as the session's engine began with another first block than ours. The blocks themselves were all run and compared`] : []),
    ...(failed.length ? [`${many(failed.length, "action")} of these failed there: ${names(failed)}`] : []),
    ...unsettled({ open, early }),
    ...(isUnheard ? ["The blocks make commits or cash-outs, and none of them is on Stellar. Is this the operator that your app names?"] : []),
  ].join(". ");
}

/** `why` is what ended it before it was done, if anything did. */
export function verdict(done: Compared | undefined, why?: unknown): { code: number; text: string } {
  if (why instanceof Differs) return { code: ENDS.differs, text: `DIFFERS: ${why.message}` };
  const soFar = done ? `. It came to ${describe(done)}` : "";
  if (why !== undefined) return { code: ENDS.unchecked, text: `COULDN'T CHECK: ${words(why)}${soFar}` };
  if (!done) return { code: ENDS.unchecked, text: "COULDN'T CHECK: It ended before anything was compared" };
  if (done.open.length || done.early.length || done.isUnheard) return { code: ENDS.unchecked, text: `COULDN'T CHECK everything${soFar}` };
  return { code: ENDS.right, text: `ALL RIGHT up to ${describe(done)}` };
}
