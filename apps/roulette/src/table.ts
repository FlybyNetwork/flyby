// The rules of the table, as contract/src/lib.rs has them.

import { engineAddress, type Flyby } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import type { ContractAddress } from "@thruputchain/client";

/** Round `n` begins `n` times this after 1970, takes bets first and spins for the rest. */
export const ROUND_MS = 18_000;
export const BETS_MS = 11_000;
/** In the last of that nothing is taken back. */
export const FIRM_MS = 3000;
/** So long after bets closed anyone can clear a round that is over. */
export const CLEAR_MS = 60_000;
/** Without the operator's part so long after bets closed, or without a ledger so long after that part, all bets come back. */
export const LOST_MS = 120_000;
export const LAND_MS = 3_600_000;
/** The numbers 0 to 36, then red, black, odd, even, low, high, three dozens and three columns. */
export const SPOTS = 49;
/** How many numbers the table remembers. */
const KEPT = 20;
/** A test dollar, in its smallest unit, and the smallest bet. */
export const DOLLAR = 10_000_000n;
export const LEAST = DOLLAR / 10n;
/** Less than this would read as nothing. */
export const CENT = DOLLAR / 100n;
/** The most that a player can have on a spot in one round. */
export const most = (spot: number) => (spot <= 36 ? 50n : 100n) * DOLLAR;
/** What a chip can be, in dollars. */
export const CHIPS = [0.1, 1, 5, 25];
export const inUnits = (dollars: number) => BigInt(Math.round(dollars * Number(DOLLAR)));
/** How the table on Stellar writes that there was no number yet. */
const NONE = 255;

const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export type Tone = "zero" | "red" | "black";
export const toneOf = (number: number): Tone => (number === 0 ? "zero" : REDS.has(number) ? "red" : "black");
/** A number as it is called out. */
export const called = (number: number) => (number === 0 ? "Zero" : `${number} ${toneOf(number)}`);

const OUTSIDE = ["Red", "Black", "Odd", "Even", "1–18", "19–36", "1st 12", "2nd 12", "3rd 12", "2:1", "2:1", "2:1"];
export const labelOf = (spot: number) => (spot <= 36 ? String(spot) : OUTSIDE[spot - 37]!);
const SPOKEN = [
  "red", "black", "odd", "even", "1 to 18", "19 to 36", "the first dozen", "the second dozen", "the third dozen",
  "the first column", "the second column", "the third column",
];
export const spoken = (spot: number) => (spot <= 36 ? `number ${spot}` : SPOKEN[spot - 37]!);

/** What a bet pays back in all for each dollar on it, if it wins. */
export const pays = (spot: number) => (spot <= 36 ? 36 : spot <= 42 ? 2 : 3);

export function wins(spot: number, number: number) {
  if (spot <= 36) return spot === number;
  if (number === 0) return false;
  if (spot === 37) return REDS.has(number);
  if (spot === 38) return !REDS.has(number);
  if (spot === 39) return number % 2 === 1;
  if (spot === 40) return number % 2 === 0;
  if (spot === 41) return number <= 18;
  if (spot === 42) return number > 18;
  if (spot <= 45) return Math.floor((number - 1) / 12) === spot - 43;
  return (number - 1) % 3 === spot - 46;
}

export const total = (bets: readonly bigint[]) => bets.reduce((sum, bet) => sum + bet, 0n);
/** By spot: what everyone bet, and how much of it is this player's and how much the computers'. */
export interface Bets {
  all: readonly bigint[];
  mine: readonly bigint[];
  computers: readonly bigint[];
}
export interface Laid extends Bets {
  /** How many have a bet there without being a computer, if anyone but this player has. */
  people?: number;
  /** How many of the computers have a bet there. */
  bots?: number;
}
/** Who has a bet on the table, in a few words. Players are people once it `isKnown` which of them are computers. */
export function atTable({ people, bots, mine }: Pick<Laid, "people" | "bots" | "mine">, isKnown: boolean) {
  if (people) return `${people} ${isKnown ? (people === 1 ? "person" : "people") : people === 1 ? "player" : "players"} at the table`;
  if (!bots) return "";
  const them = `${bots} ${bots === 1 ? "bot" : "bots"}`;
  return total(mine) ? `You and ${them}` : `${them} at the table`;
}
/** The bets that the table has said it took. The others lie there from the tap on, and may still come back. */
export const taken = (mine: readonly bigint[], asked: readonly bigint[]) => mine.map((bet, spot) => bet - asked[spot]!);
/** What a player's bets by spot pay once the ball is on `number`. */
export const due = (bets: readonly bigint[], number: number) =>
  total(bets.map((bet, spot) => (wins(spot, number) ? bet * BigInt(pays(spot)) : 0n)));

/** What a round came to for a player: what they bet, what comes back, and the difference. Without a number the ball never
 * landed, and all of it comes back. */
export function broughtBy(bets: readonly bigint[], number: number | undefined) {
  const staked = total(bets);
  const back = number === undefined ? staked : due(bets, number);
  return { staked, back, net: back - staked };
}

/** Which round it is at a time on the session, and how far it has come. */
export function roundAt(now: number) {
  const round = Math.floor(now / ROUND_MS);
  const into = now - round * ROUND_MS;
  return { round, into, isOpen: into < BETS_MS, left: Math.max(0, BETS_MS - into) };
}
/** When a round's bets close. */
export const closes = (round: number) => round * ROUND_MS + BETS_MS;

/** When `void` can end a round whose ball hasn't landed, by the session's clock. */
export async function endsAt({ client, status }: Pick<Flyby, "client" | "status">, app: ContractAddress, round: number) {
  const { value } = await FlybyRandom.v0_1.sealed.view({ client, address: engineAddress(status.random), args: { app, tag: BigInt(round) } });
  return value?.answer ? Number(value.answer.at) + LAND_MS : closes(round) + LOST_MS;
}

/** The table as Stellar keeps it: the last round with a ball, the latest numbers, newest first, and the hash of that round. */
export function readTable(state: Uint8Array) {
  if (state.length < 48 + KEPT) return { round: -1, numbers: [], digest: new Uint8Array() };
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength);
  return {
    round: Number(view.getBigUint64(8)),
    numbers: [...state.subarray(48, 48 + KEPT)].filter((number) => number !== NONE),
    digest: state.slice(48 + KEPT, 48 + KEPT + 32),
  };
}

/** Rounded down: nobody is shown more than they have. */
export const dollars = (amount: bigint) =>
  `$${(Number(amount / (DOLLAR / 100n)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** As short as a chip on the table needs it. */
export const short = (amount: bigint) =>
  (Number(amount) / Number(DOLLAR)).toLocaleString("en-US", { notation: "compact", maximumSignificantDigits: 3 });
