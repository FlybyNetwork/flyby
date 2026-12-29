import { toBase58 } from "@thruputchain/client";
import { dollars, once, type Owing, total } from "../owed.ts";
import { roulette, Roulette } from "./src/roulette.ts";
import { due as paidOf, most, pays } from "./src/table.ts";

const SEAT = most(0) * BigInt(pays(0) - 1) + 3n * most(37) * BigInt(pays(37) - 1) + 2n * most(43) * BigInt(pays(43) - 1);

/** What players have in the contract, for --replace and live/owed.ts. */
export const owes: Owing = async (address, { all, each, client }) => {
  const bets = once(await all(address, "BetEvent", roulette.v0_1.BetEvent), (e) => `${e.round} ${toBase58(e.player)}`);
  const rounds = once(bets.map((e) => e.round as bigint));
  const landed = await each(rounds.map((round) => Roulette.v0_1.ball.viewRequest({ address, args: { round } })));
  const balls = new Map(rounds.map((round, i) => [round, landed[i]]));
  const open = [...balls.values()].filter((ball) => ball && Number(ball.stage) < 2).length;
  const says = Roulette.v0_1.owed.viewRequest({ address, args: undefined });
  const counts: any = (await client.readViews({ calls: [says] })).results[0];
  return {
    parts: [
      { ask: Roulette.v0_1.bank.viewRequest({ address, args: undefined }), owes: dollars, stays: true },
      ...bets.map(({ round, player }) => ({
        ask: Roulette.v0_1.betsOf.viewRequest({ address, args: { round, player } }),
        owes: (mine: bigint[]) => dollars(Number(balls.get(round)?.stage) === 2 ? paidOf(mine, Number(balls.get(round).number)) : total(mine)),
        // Landed or void.
        isDue: Number(balls.get(round)?.stage) >= 2,
      })),
    ],
    // A table from before it counted that itself has no such call.
    says: counts.kind === "abort" && counts.exception.kind === "unknown" ? undefined : says,
    isPart: true,
    // The bank sets whole seats aside for a round, 20 at the most, and no call says how many.
    loose: (more) => (open && more % SEAT === 0n && more <= 20n * SEAT * BigInt(open) ? `set aside for ${open} open round${open > 1 ? "s" : ""}` : undefined),
  };
};
