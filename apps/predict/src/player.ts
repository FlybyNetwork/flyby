// Stakes on the session, by whoever signed in.

import { engineAddress, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { Told } from "../../money.ts";
import { due, type Ended, type House, LEAST, type Pair } from "./bet.ts";
import { Predict } from "./predict.ts";

const { market, pots, stakeOf, result, stake, claim } = Predict.v0_1;
export const START = 100;
/** Where the rounds that a player has stakes on are kept, by contract and player. */
const ROUNDS = "predict-rounds-";
/** Where a player's bets that ended are kept until a page has told of them, and then until their round is forgotten. */
const ENDED = "predict-ended-";
/** None of two lists is lost, as nobody would collect what its rounds brought. */
const both = (one: string, other: string) => JSON.stringify([...new Set([...JSON.parse(one), ...JSON.parse(other)])]);

export class Player extends Account {
  constructor(flyby: Flyby, contracts: { app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "predict", start: BigInt(START) * TOKEN, spends: [token] });
    for (const key of Object.keys(localStorage)) if (key.startsWith(ROUNDS) && !key.slice(ROUNDS.length).includes("-")) this.mine(key, both);
  }

  #ask = (app: ContractAddress) => ({ client: this.flyby.client, address: app });

  async market(app = this.app) {
    return (await market.view({ ...this.#ask(app), args: undefined })).value ?? undefined;
  }

  /** What is on up and on down: from everyone, and from this player. */
  async stakes(round: bigint, app = this.app) {
    const [all, mine] = await Promise.all([
      pots.view({ ...this.#ask(app), args: { round } }),
      stakeOf.view({ ...this.#ask(app), args: { round, player: this.address } }),
    ]);
    return { pots: all.value as Pair, mine: mine.value as Pair };
  }

  /** What our computer has on a round, and what it has left. */
  async house(round: bigint, player: ContractAddress): Promise<House> {
    const [stake, has] = await Promise.all([
      stakeOf.view({ ...this.#ask(this.app), args: { round, player } }),
      this.flyby.balance(engineAddress(this.flyby.status.tokens[0]!.engine), player),
    ]);
    return { stake: stake.value as Pair, has };
  }

  async result(round: bigint, app = this.app) {
    return (await result.view({ ...this.#ask(app), args: { round } })).value ?? undefined;
  }

  async stake(round: bigint, up: boolean, amount: bigint) {
    if (amount < LEAST) throw new Told("Bet at least 0.1 XLM.");
    // Kept before it is sent, as a stake nobody remembers is never claimed.
    this.#keep(this.app, [...new Set([...this.#rounds(this.app), round])]);
    await this.call(stake.invocation(this.app, gas(), { round, up, amount }), stake);
  }

  /** The rounds that owe this player something. */
  async owed() {
    return (await this.bets()).filter(({ amount }) => amount > 0n);
  }

  /** This player's bets that weren't collected, also on contracts that this one replaced. One on a round that is over stays in `news`
   * until it was told. */
  async bets() {
    const mine = `-${toBase58(this.address)}`;
    const apps = Object.keys(localStorage).filter((key) => key.startsWith(ROUNDS) && key.endsWith(mine))
      .map((key) => key.slice(ROUNDS.length, -mine.length));
    const all = apps.map((app) => engineAddress(app)).map(async (app) => {
      try {
        return await this.#betsOn(app);
      } catch (e) {
        if (toBase58(app) === toBase58(this.app)) throw e;
        // An earlier session's contract is gone with it.
        return [];
      }
    });
    return (await Promise.all(all)).flat();
  }

  /** Rounds that are over and owe nothing are forgotten. */
  async #betsOn(app: ContractAddress) {
    const rounds = this.#rounds(app);
    if (!rounds.length) return [];
    // Before the stakes, so that one in a round found over is among them.
    const open = (await this.market(app))?.open ?? 0n;
    const seen = await Promise.all(
      rounds.map(async (round) => {
        const [closed, { mine }] = await Promise.all([this.result(round, app), this.stakes(round, app)]);
        const staked = mine[0] + mine[1];
        // A round that nobody has a stake in never gets a result.
        const over = !!closed || (round < open && !staked);
        return { app, round, over, staked, amount: closed ? due(closed, mine) : 0n };
      }),
    );
    this.#note(seen.filter((s) => s.over && s.staked));
    const settled = seen.filter((s) => s.over && s.amount === 0n);
    this.#forget(app, settled.map((s) => s.round));
    for (const lost of settled) {
      // The contract pays for the storage of a lost stake until it is deleted.
      if (lost.staked) this.claim(lost).catch((e) => console.warn("Could not delete a lost stake:", e));
    }
    return seen.filter((s) => s.staked);
  }

  /** Bets that ended and that no page has told of yet, whichever tab found them. */
  get news(): Ended[] {
    return this.#noted.filter(({ isTold }) => !isTold);
  }

  /** They were told, in this tab, so no other tells of them again. */
  told(bets: Ended[]) {
    this.#noted = this.#noted.map((one) => (bets.some(({ app, round }) => app === one.app && round === one.round) ? { ...one, isTold: true } : one));
  }

  #note(bets: { app: ContractAddress; round: bigint; staked: bigint; amount: bigint }[]) {
    const known = this.#noted;
    // Another tab may have told of one and forgotten its round since this one read it.
    const more = bets.map((one) => ({ ...one, app: toBase58(one.app), isTold: false }))
      .filter(({ app, round }) => this.#rounds(engineAddress(app)).includes(round) && !known.some((one) => one.app === app && one.round === round));
    if (more.length) this.#noted = [...known, ...more];
  }

  get #noted(): (Ended & { isTold: boolean })[] {
    const saved: Record<"app" | "round" | "staked" | "amount", string>[] = JSON.parse(localStorage.getItem(ENDED + toBase58(this.address)) ?? "[]");
    return (saved as (typeof saved[number] & { isTold: boolean })[])
      .map(({ app, round, staked, amount, isTold }) => ({ app, round: BigInt(round), staked: BigInt(staked), amount: BigInt(amount), isTold }));
  }

  set #noted(bets) {
    const stays = bets.filter(({ app, round, isTold }) => !isTold || this.#rounds(engineAddress(app)).includes(round));
    localStorage.setItem(ENDED + toBase58(this.address), JSON.stringify(stays.map(({ app, round, staked, amount, isTold }) => (
      { app, round: String(round), staked: String(staked), amount: String(amount), isTold }))));
  }

  async claim({ app, round }: { app: ContractAddress; round: bigint }) {
    try {
      await this.call(claim.invocation(app, gas(), { round }), claim);
    } catch (e) {
      // Another tab was first, or an older contract paid by another rule.
      if (!(e instanceof Error) || e.message !== "NothingToClaim") throw e;
    }
    this.#forget(app, [round]);
  }

  /** Collects what ended rounds owe, for a cash-out to take along. Returns how much could not be, which stays owed. */
  async collect() {
    let left = 0n;
    for (const one of await this.owed()) {
      try {
        await this.claim(one);
      } catch (e) {
        console.warn("Could not collect:", e);
        left += one.amount;
      }
    }
    return left;
  }

  #place = (app: ContractAddress) => this.mine(ROUNDS + toBase58(app), both);
  #rounds = (app: ContractAddress): bigint[] => JSON.parse(localStorage.getItem(this.#place(app)) ?? "[]").map(BigInt);

  #keep(app: ContractAddress, rounds: bigint[]) {
    localStorage.setItem(this.#place(app), JSON.stringify(rounds.map(String)));
  }

  /** From the list as it is now: a stake may have joined it meanwhile. */
  #forget(app: ContractAddress, rounds: bigint[]) {
    if (rounds.length) this.#keep(app, this.#rounds(app).filter((round) => !rounds.includes(round)));
    this.#noted = this.#noted;
  }
}
