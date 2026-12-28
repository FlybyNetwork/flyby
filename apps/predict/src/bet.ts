// What a bet pays, and what the page says of it.

import { TOKEN } from "@flyby/sdk";
import { Told, typed, xlm } from "../../money.ts";
import type { predict } from "./predict.ts";

/** As in contract/src/lib.rs. */
export const LEAST = TOKEN / 10n;
/** The most that our computer stakes on a round. */
export const COVER = 200n * TOKEN;

/** What somebody typed as their bet. A comma before one or two digits is a decimal one; `1,000` may mean either, so it's asked again. */
export function amountIn(text: string) {
  const plain = text.replace(/^(\s*\d*),(\d{1,2}\s*)$/, "$1.$2");
  if (!/^\s*(\d+\.?\d*|\.\d+)\s*$/.test(plain)) throw new Told("Type an amount such as 1000 or 2.5.");
  if (Number(plain) > 1_000_000_000) throw new Told("That's too much. Type a smaller amount.");
  return typed(plain);
}

/** On up and on down. */
export type Pair = readonly [bigint, bigint];
export const NONE: Pair = [0n, 0n];
export const add = ([up, down]: Pair, isUp: boolean, amount: bigint): Pair => (isUp ? [up + amount, down] : [up, down + amount]);

/** What a stake pays, as `due` in contract/src/lib.rs works it out. */
export function due({ outcome, up, down }: Pick<predict.v0_1.Closed, "outcome" | "up" | "down">, [mineUp, mineDown]: Pair) {
  if (outcome === 2n) return mineUp + mineDown;
  const [right, wrong, won, lost] = outcome === 0n ? [up, down, mineUp, mineDown] : [down, up, mineDown, mineUp];
  const matched = right < wrong ? right : wrong;
  return won + (won * matched) / right + (lost * (wrong - matched)) / wrong;
}

/** What `mine` pays if the round ends up or down. With nobody on one side, everyone gets their bet back. */
export const worth = ([up, down]: Pair, mine: Pair, isUp: boolean) => due({ outcome: !up || !down ? 2n : isUp ? 0n : 1n, up, down }, mine);

/** What our computer stakes on a round, and on which side: what the smaller one lacks. */
export function reply([up, down]: Pair, [mineUp, mineDown]: Pair, balance: bigint) {
  const lacks = up > down ? up - down : down - up;
  const amount = [lacks, COVER - mineUp - mineDown, balance].reduce((least, one) => (one < least ? one : least));
  return amount < LEAST ? undefined : { up: up < down, amount };
}

/** What our computer has on a round, and what it has left. */
export interface House { stake: Pair; has: bigint }
/** How much more of a round it can cover. */
export const cover = ({ stake: [up, down], has }: House) => [COVER - up - down, has].reduce((least, one) => (one < least ? one : least));

const says = (what: string, bet: bigint, isUp: boolean, pots: Pair) => {
  const mine = add(NONE, isUp, bet);
  const [right, wrong] = [worth(pots, mine, isUp), worth(pots, mine, !isUp)];
  return `${what} gets ${xlm(right)} if it ${isUp ? "rises" : "falls"}${wrong ? `, or ${xlm(wrong)} back` : ""}`;
};

/** What the bets of somebody who has both sides pay in all. */
export const together = (isUp: boolean, mine: Pair, pots: Pair, your = "Your") =>
  `${your} ${xlm(mine[0] + mine[1])} on both sides gets ${xlm(worth(pots, mine, isUp))} if it ${isUp ? "rises" : "falls"}`;

/** What a bet that is typed pays if it goes on this side and nobody else bets any more but our computer. `mine` is there already. */
export function promise(isUp: boolean, bet: bigint, pots: Pair, house?: House, mine = NONE) {
  const after = add(pots, isUp, bet);
  const answer = house && reply(after, house.stake, house.has);
  const all = answer ? add(after, answer.up, answer.amount) : after;
  if (mine[isUp ? 1 : 0]) return together(isUp, add(mine, isUp, bet), all, "With this, your");
  return all[isUp ? 1 : 0] ? says(xlm(bet), bet, isUp, all) : `${xlm(bet)} comes back unless somebody bets on ${isUp ? "down" : "up"}`;
}

/** What a bet that is there, with none on the other side, pays as the round stands. */
export const standing = (isUp: boolean, bet: bigint, pots: Pair) =>
  pots[isUp ? 1 : 0] ? says(`Your ${xlm(bet)}`, bet, isUp, pots) : `Nobody covers your ${xlm(bet)} yet`;

/** How much of a side is our computer's. */
export const ours = (pot: bigint, its: bigint) => (its <= 0n ? "" : its >= pot ? ", all our bot's" : `, ${xlm(its)} our bot's`);

/** A bet on a round that is over: what was staked and what that paid. */
export interface Ended { app: string; round: bigint; staked: bigint; amount: bigint }

/** How much was won or lost, which can be less than the page shows elsewhere. */
export function size(gained: bigint) {
  const much = gained > 0n ? gained : -gained;
  return much < TOKEN / 100n ? "less than 0.01" : xlm(much);
}

/** How all these bets ended, in one sentence. `named` gives the time of a bet's round, if it's known, and `isAway` says that nobody looked. */
export function outcome(bets: Ended[], named: (bet: Ended) => string | undefined, isAway: boolean) {
  const gained = bets.reduce((sum, { staked, amount }) => sum + amount - staked, 0n);
  const how = gained > 0n ? "won" : gained < 0n ? "lost" : "";
  const sum = how && `you ${how} ${size(gained)} XLM`;
  const at = bets.length === 1 && named(bets[0]!), on = at ? ` on ${at}` : "";
  const said = bets.length === 1
    ? (sum ? `${sum}${on}` : `your bet${on} came back`)
    : `${bets.length} rounds with your bets ended. In all, ${sum || "you got back what you bet"}`;
  return { gained, how, text: isAway ? `While you were away, ${said}` : said[0]!.toUpperCase() + said.slice(1) };
}
