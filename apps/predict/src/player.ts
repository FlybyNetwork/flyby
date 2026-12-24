// Stakes on the session, from the page's own test account.

import { engineAddress, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { Account } from "../../account.ts";
import { Predict, type predict } from "./predict.ts";

const { market, pots, stakeOf, result, stake, claim, wake } = Predict.v0_1;
export const START = 100;

type Pair = readonly [bigint, bigint];

/** What a stake pays, as `claim` in contract/src/lib.rs works it out. */
export function due({ outcome, up, down }: predict.v0_1.Closed, [mineUp, mineDown]: Pair) {
  if (outcome === 2n) return mineUp + mineDown;
  return outcome === 0n ? (mineUp * (up + down)) / (up || 1n) : (mineDown * (up + down)) / (down || 1n);
}

export class Player extends Account {
  #rounds: string;

  constructor(flyby: Flyby, contracts: { app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "predict", start: BigInt(START) * TOKEN, spends: [token] });
    this.#rounds = `predict-rounds-${contracts.app}`;
  }

  get #ask() {
    return { client: this.flyby.client, address: this.app };
  }

  async market() {
    return (await market.view({ ...this.#ask, args: undefined })).value ?? undefined;
  }

  /** What is on up and on down: from everyone, and from this player. */
  async stakes(round: bigint) {
    const [all, mine] = await Promise.all([
      pots.view({ ...this.#ask, args: { round } }),
      stakeOf.view({ ...this.#ask, args: { round, player: this.address } }),
    ]);
    return { pots: all.value as Pair, mine: mine.value as Pair };
  }

  async result(round: bigint) {
    return (await result.view({ ...this.#ask, args: { round } })).value ?? undefined;
  }

  async stake(round: bigint, up: boolean, amount: bigint) {
    // Kept before it is sent, as a stake nobody remembers is never claimed.
    this.rounds = [...new Set([...this.rounds, round])];
    await this.call(stake.invocation(this.app, gas(), { round, up, amount }), stake);
  }

  /** The rounds that owe this player something. Those that do not are forgotten. */
  async owed() {
    // Before the stakes, so that one in a round found over is among them.
    const open = (await this.market())?.open ?? 0n;
    const seen = await Promise.all(
      this.rounds.map(async (round) => {
        const [closed, { mine }] = await Promise.all([this.result(round), this.stakes(round)]);
        // A round that nobody has a stake in never gets a result.
        const over = !!closed || (round < open && mine[0] + mine[1] === 0n);
        return { round, over, amount: closed ? due(closed, mine) : 0n };
      }),
    );
    const settled = new Set(seen.filter((s) => s.over && s.amount === 0n).map((s) => s.round));
    if (settled.size) this.rounds = this.rounds.filter((round) => !settled.has(round));
    return seen.filter((s) => s.amount > 0n);
  }

  /** Starts the market's timer again if the operator gave up on it. */
  async wake() {
    await this.call(wake.invocation(this.app, gas()), wake);
  }

  async claim(round: bigint) {
    await this.call(claim.invocation(this.app, gas(), { round }), claim);
  }

  private get rounds(): bigint[] {
    return JSON.parse(localStorage.getItem(this.#rounds) ?? "[]").map(BigInt);
  }
  private set rounds(rounds: bigint[]) {
    localStorage.setItem(this.#rounds, JSON.stringify(rounds.map(String)));
  }
}
