// A bet: from the price of its press, for ten seconds, up or down.

/** So long each one runs, as in contract/src/lib.rs. */
export const RUNS_MS = 10_000;
/** What a win pays for each XLM, and how long after the press the price to beat is read. As there too. */
export const PAYS = 1.95;
export const START_MS = 200;
/** A bet that has none by then gives the stake back. There too. */
export const START_BY_MS = 1000;
/** No bet is taken without a price that is newer than this, and none ends at an older one. There too. */
export const STALE_MS = 700;
/** The most bets of one player that are open at once. There too. */
export const MOST_OPEN = 20;
/** What a win brings on top of the stake. */
export const gain = (stake: number) => Math.round(stake * (100 * PAYS - 100)) / 100;

export interface Price { at: number; price: number }
export interface Bet {
  /** The session's number for it. None while it is sent, or in practice. */
  id?: bigint;
  up: boolean;
  /** In whole XLM or points, as shown. */
  stake: number;
  /** The price to beat, in dollars. The level is drawn there. */
  start: number;
  /** That one hasn't come yet, and `start` is the price of the press. */
  waits?: boolean;
  /** When it began and when it ends, in milliseconds on the session. */
  at: number;
  ends: number;
  state: "sending" | "open" | "won" | "lost" | "back";
  /** The price that decided it. */
  end?: number;
  /** When this page saw it begin, end, or turn out not to have been taken, to move and fade it. */
  seen: number;
  ended?: number;
  dropped?: number;
  /** Said beside how it ended. */
  why?: string;
}

/** Where a bet stands at this price: 1 if it wins, -1 if it loses, 0 if the price is the same. */
export const standing = ({ up, start }: Pick<Bet, "up" | "start">, price: number) => Math.sign(price - start) * (up ? 1 : -1);
export const stateAt = (bet: Pick<Bet, "up" | "start">, price: number) => (["lost", "back", "won"] as const)[standing(bet, price) + 1]!;

/** The price that decides a bet which ends then: the one in force at that moment, where the line stands at the end mark. */
export const deciding = (prices: readonly Price[], ends: number) => prices.findLast(({ at }) => at <= ends)?.price;

/** The price that tells how a bet stands. None before it has a price to beat, nor once it is over: its result is the session's to say. */
export const seenAt = (bet: Bet, prices: readonly Price[], now: number) => (!bet.waits && now < bet.ends ? prices.at(-1)?.price : undefined);

export const written = (sum: number) => sum.toLocaleString("en", { maximumFractionDigits: 2 });
/** What its chip says. `price` is missing while no prices come. */
export function chip(bet: Bet, price?: number) {
  const { state, stake, up, why } = bet, sum = written(stake);
  const how = state === "won" ? 1 : state === "lost" ? -1 : state === "open" && price !== undefined ? standing(bet, price) : 0;
  if (state === "back") return { how, text: `${why ? `${why}, ` : ""}${sum} back` };
  return { how, text: how ? (how > 0 ? `+${written(gain(stake))}` : `−${sum}`) : `${up ? "▲" : "▼"} ${sum}` };
}

/** That bets ended too long ago to find out how. A stake is missing if this page never knew it. */
export const forgotten = (stakes: readonly (number | undefined)[]) =>
  `${stakes.length > 1 ? `${stakes.length} bets` : stakes[0] ? `A bet of ${written(stakes[0])} XLM` : "A bet"} ended while you were away. Your balance is up to date.`;

/** Of bets that were sent without an answer, if too much has happened since to tell. */
export const lostSight = (count: number) =>
  `${count > 1 ? `${count} bets` : "A bet"} got no answer when you sent ${count > 1 ? "them" : "it"}, and that was too long ago for this page to tell what came of ${count > 1 ? "them" : "it"}. Your balance is up to date.`;

/** How all these bets ended while nobody looked, in one sentence. */
export function away(ended: readonly Pick<Bet, "state" | "stake">[]) {
  const sum = ended.reduce((all, { state, stake }) => all + (state === "won" ? gain(stake) : state === "lost" ? -stake : 0), 0);
  const said = sum ? `you ${sum > 0 ? "won" : "lost"} ${written(Math.abs(sum))} XLM` : ended.length === 1 ? "your bet came back" : "you got back what you bet";
  return `While you were away, ${ended.length > 1 ? `${ended.length} bets ended. In all, ` : ""}${said}.`;
}
