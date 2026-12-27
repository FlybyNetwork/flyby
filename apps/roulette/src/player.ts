// Bets on the session, in its test dollars, from a key that this browser keeps.

import { engineAddress, type Flyby, gas, NotTaken } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { STORAGE } from "../../storage.ts";
import { dollarOf } from "../../tapline/src/market.ts";
import { Roulette } from "./roulette.ts";
import { CHIPS, closes, DOLLAR, due, inUnits, LEAST, LOST_MS, readTable, total, wins } from "./table.ts";

const { table, ball, pots, betsOf, bet, spin, collect, ...calls } = Roulette.v0_1;
/** What the table may take before it has to be allowed again, and when that is. */
const LEAVE = 100_000n * DOLLAR;
const MOST = inUnits(Math.max(...CHIPS));
/** After this long, what the faucet was asked for does not come any more. */
const ASKED_MS = 5000;
/** The timer throws the ball at once. If it has not by now, a player may. */
const LATE_MS = 1500;

/** As in contract/src/lib.rs. */
const [WAITING, , LANDED, VOID] = [0n, 1n, 2n, 3n];

export interface Owed {
  round: number;
  /** Those of the spots bet on that pay. */
  spots: number[];
  staked: bigint;
  amount: bigint;
  /** The ball never landed, and every bet comes back. */
  isVoid: boolean;
}

export class Player extends Account {
  private dollar: ContractAddress;
  private askedFor: string;
  private paysTo: string;
  private roundsAt: string;
  /** As last read. */
  private known?: { held: bigint; may: bigint };
  private readying?: Promise<boolean>;
  /** The dollar's contract on Stellar. */
  readonly token: string;

  constructor(flyby: Flyby, contracts: { app: string }) {
    super(flyby, engineAddress(contracts.app), { name: "roulette", start: 0n, spends: [] });
    const { engine, stellar } = dollarOf(flyby);
    this.token = stellar;
    this.dollar = engineAddress(engine);
    this.askedFor = `roulette-asked-${engine}`;
    this.paysTo = `roulette-payee-${stellar}`;
    this.roundsAt = `roulette-rounds-${contracts.app}`;
  }

  /** The account on Stellar that dollars were last cashed out to. */
  get payee() {
    return localStorage.getItem(this.paysTo) ?? undefined;
  }
  set payee(account: string | undefined) {
    if (account) localStorage.setItem(this.paysTo, account);
    else localStorage.removeItem(this.paysTo);
  }

  /** An account on Stellar whose key is in this browser. */
  get own() {
    return this.stellar;
  }

  private get at() {
    return { client: this.flyby.client, address: this.app };
  }

  /** The last round with a ball and the latest numbers, or nothing while the table is not on the session. */
  async table() {
    const { value } = await table.view({ ...this.at, args: undefined });
    return value ? readTable(value) : undefined;
  }

  /** Where a round's ball is, once someone bet on it. The number is there only if it landed. */
  async ball(round: number) {
    const { value } = await ball.view({ ...this.at, args: { round: BigInt(round) } });
    return value ? { stage: value.stage, number: value.stage === LANDED ? Number(value.number) : undefined } : undefined;
  }

  /** What is on each spot of a round: from everyone, from this player, and from the computers among the others. */
  async bets(round: number, computers: ContractAddress[]) {
    const [all, mine, ...theirs] = await Promise.all([
      pots.view({ ...this.at, args: { round: BigInt(round) } }).then(({ value }) => value),
      this.betsOf(round), ...computers.map((one) => this.betsOf(round, one)),
    ]);
    return { all, mine, computers: all.map((_, spot) => total(theirs.map((bets) => bets[spot]!))) };
  }

  private async betsOf(round: number, player = this.address) {
    return (await betsOf.view({ ...this.at, args: { round: BigInt(round), player } })).value;
  }

  /** The dollars this player holds, and those the table may take of them. */
  async funds() {
    const [held, may] = await Promise.all([
      this.flyby.balance(this.dollar, this.address, this.since), this.allowed(this.dollar),
    ]);
    return (this.known = { held, may });
  }

  /** Sees to it that this player can bet: with dollars, and with the table allowed to take them. True if they had run out
   * of dollars and got new ones. Those who ask meanwhile share the answer. */
  ready() {
    return (this.readying ??= this.prepare().finally(() => (this.readying = undefined)));
  }

  private async prepare() {
    let { held, may } = this.known ?? (await this.funds());
    let again = false;
    if (held < LEAST) {
      const { held: now, isNew } = await this.gift();
      again = isNew && may > 0n;
      this.known = { held: (held = now), may };
    }
    if (may < MOST) {
      await this.inTurn(() => this.flyby.approve(this.wallet, this.dollar, this.app, LEAVE));
      this.known = { held, may: LEAVE };
    }
    return again;
  }

  /** Has the faucet give dollars, but only once if the page is opened again or twice meanwhile. */
  private async gift() {
    const age = () => Math.abs(Date.now() - Number(localStorage.getItem(this.askedFor)));
    const come = async (until: () => boolean) => {
      for (;;) {
        const { held } = await this.funds();
        if (held >= LEAST) {
          localStorage.removeItem(this.askedFor);
          return held;
        }
        if (until()) return;
        await new Promise((done) => setTimeout(done, 100));
      }
    };
    // Looks first even if nothing was asked for: another tab may have been, or an answer came to nobody.
    const before = await come(() => age() >= ASKED_MS);
    if (before) return { held: before, isNew: false };
    // The faucet may answer without dollars when it has too few itself.
    for (let tries = 0; tries < 3; tries++) {
      localStorage.setItem(this.askedFor, String(Date.now()));
      try {
        await this.flyby.faucet(this.address, undefined, STORAGE);
      } catch (e) {
        if (e instanceof NotTaken) localStorage.removeItem(this.askedFor);
        throw e;
      }
      const end = Date.now() + 1000;
      const held = await come(() => Date.now() > end);
      if (held) return { held, isNew: true };
    }
    localStorage.removeItem(this.askedFor);
    throw new NotTaken("The faucet has no test dollars right now");
  }

  /** Sends all dollars to an account on Stellar. */
  cashOutDollars(to: string, paid?: () => void) {
    this.known = undefined;
    return this.cashOut(to, paid, this.dollar);
  }

  async bet(round: number, spot: number, amount: bigint) {
    // Kept before it is sent, as winnings that nobody remembers are never collected.
    this.keep([...new Set([...this.rounds(), round])]);
    const [salt] = crypto.getRandomValues(new BigUint64Array(1));
    await this.call(bet.invocation(this.app, gas(), { round: BigInt(round), spot: BigInt(spot), amount, salt: salt! }), bet);
  }

  /** The rounds up to `last` that owe this player something. Those that owe nothing are forgotten, and one whose ball is
   * stuck is helped along. */
  async owed(last: number, now: number): Promise<Owed[]> {
    const seen = await Promise.all(this.rounds().filter((round) => round <= last).map(async (round) => {
      const [on, bets] = await Promise.all([this.ball(round), this.betsOf(round)]);
      const isOver = !on || on.stage === LANDED || on.stage === VOID;
      if (!isOver) this.help(round, on.stage, now - closes(round));
      const isVoid = on?.stage === VOID;
      const amount = isVoid ? total(bets) : on?.number === undefined ? 0n : due(bets, on.number);
      const spots = bets.flatMap((bet, spot) => (bet && (isVoid || (on?.number !== undefined && wins(spot, on.number))) ? [spot] : []));
      return { round, isOver, isVoid, amount, spots, staked: total(bets) };
    }));
    this.forget(seen.filter(({ isOver, amount }) => isOver && !amount).map(({ round }) => round));
    return seen.filter(({ amount }) => amount);
  }

  private help(round: number, stage: bigint, late: number) {
    const args = { round: BigInt(round) };
    const help = late > LOST_MS ? calls.void : late > LATE_MS && stage === WAITING ? spin : undefined;
    // Someone else may have been first.
    if (help) this.call(help.invocation(this.app, gas(), args), help).catch((e) => console.warn("Could not help the ball:", e));
  }

  async collect({ round, spots }: Pick<Owed, "round" | "spots">) {
    try {
      await this.call(collect.invocation(this.app, gas(), { round: BigInt(round), spots: spots.map(BigInt) }), collect);
    } catch (e) {
      // Another tab was first.
      if (!(e instanceof Error) || e.message !== "NothingToCollect") throw e;
    }
    this.forget([round]);
  }

  private rounds = (): number[] => JSON.parse(localStorage.getItem(this.roundsAt) ?? "[]");

  private keep(rounds: number[]) {
    localStorage.setItem(this.roundsAt, JSON.stringify(rounds));
  }

  /** From the list as it is now: a bet may have joined it meanwhile. */
  private forget(rounds: number[]) {
    if (rounds.length) this.keep(this.rounds().filter((round) => !rounds.includes(round)));
  }
}

/** Why a bet was not taken, for people to read. */
export function whyNot(name: string) {
  if (name.includes("Closed")) return "Bets closed first. Your chip is back.";
  if (name.includes("BankTooSmall")) return "The bank cannot cover more on that spot. Try a smaller chip or another spot.";
  if (name.includes("WrongTable")) return "The table is not open right now. Your chip is back.";
  return "That bet was not taken. Your chip is back.";
}
