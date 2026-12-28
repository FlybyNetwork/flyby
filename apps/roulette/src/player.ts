// Bets on the session, in its test dollars, from a key that this browser keeps.

import { engineAddress, type Flyby, gas, lasting, NotTaken, openRpc, refill, refusal } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account, toDeposit } from "../../account.ts";
import { bringMore, type Steps } from "../../deposit.ts";
import { Told } from "../../money.ts";
import type { SignedIn } from "../../signin.ts";
import { fund, STORAGE } from "../../storage.ts";
import { dollarOf } from "../../tapline/src/market.ts";
import { heldThere } from "../../trust.ts";
import { Chips } from "./chips.ts";
import { isDry, isShort, NoGift } from "./gift.ts";
import { Roulette } from "./roulette.ts";
import { broughtBy, closes, DOLLAR, type Laid, LEAST, LOST_MS, most, readTable, SPOTS, total } from "./table.ts";

const { table, ball, laid, betsOf, bet, takeBack, spin, collect, ...calls } = Roulette.v0_1;
/** What the table may take before it has to be allowed again, and when that is. */
const LEAVE = 100_000n * DOLLAR;
/** All that one player can bet in a round. */
const MOST = total(Array.from({ length: SPOTS }, (_, spot) => most(spot)));
/** After this long, what the faucet was asked for does not come any more. */
const ASKED_MS = 5000;
/** The timer throws the ball at once. If it has not by now, a player may. */
const LATE_MS = 1500;

/** As in contract/src/lib.rs. */
const [WAITING, , LANDED, VOID] = [0n, 1n, 2n, 3n];

/** Where the rounds that a player bet on are kept, by table and player. */
const ROUNDS = "roulette-rounds-";
/** Where the newest round that brought a player something, or took it, is kept. */
const LAST = "roulette-last";
const CHIPS = "roulette-chips-";
/** Whether a call that failed surely changed nothing. */
const isNothing = (e: unknown) => e instanceof NotTaken || isShort(e) || !!refusal(e);
/** None of two lists is lost, as nobody would collect what its rounds brought. */
const both = (one: string, other: string) => JSON.stringify([...new Set([...JSON.parse(one), ...JSON.parse(other)])]);

export interface Owed {
  app: ContractAddress;
  round: number;
  /** All that were bet on. */
  spots: number[];
  staked: bigint;
  amount: bigint;
  net: bigint;
  /** The ball never landed, and every bet comes back. */
  isVoid: boolean;
}

export class Player extends Account {
  private dollar: ContractAddress;
  private askedFor: string;
  /** As last read. */
  private known?: { held: bigint; may: bigint };
  /** In bets that have no answer yet. A read may still count it as held. */
  private going = 0n;
  private readying?: Promise<boolean>;
  /** Chips that go out together once the ones before them have their answer. */
  private waiting: { round: number; spot: number; amount: bigint; done: () => void; failed: (why: unknown) => void }[] = [];
  private isSending = false;
  /** A call failed as this account has nothing left to pay for calls with. */
  private isDry = false;
  /** The dollar's contract on Stellar. */
  readonly token: string;
  readonly chips: Chips;
  /** As `owed` last saw it: rounds that should be over and whose ball has not landed. What this player bet on them is still theirs or lost. */
  stuck: { round: number; staked: bigint }[] = [];

  constructor(flyby: Flyby, contracts: { app: string }) {
    super(flyby, engineAddress(contracts.app), { name: "roulette", start: 0n, spends: [] });
    const { engine, stellar } = dollarOf(flyby);
    this.token = stellar;
    this.dollar = engineAddress(engine);
    this.askedFor = this.mine(`roulette-asked-${engine}`);
    this.chips = new Chips(this.mine(CHIPS + contracts.app));
    for (const key of Object.keys(localStorage)) if (key.startsWith(ROUNDS) && !key.slice(ROUNDS.length).includes("-")) this.mine(key, both);
  }

  /** What the newest round with bets of this player came to, also after the page is opened again. */
  get last(): { round: number; net: bigint } | undefined {
    const [round, net] = JSON.parse(localStorage.getItem(this.mine(LAST)) ?? "[]");
    return round && { round, net: BigInt(net) };
  }

  /** What the contract says of a round, `isRead`, counts more than what the page made of it. */
  ended(round: number, net: bigint, isRead = false) {
    const last = this.last?.round ?? 0;
    if (round > last || (isRead && round === last)) localStorage.setItem(this.mine(LAST), JSON.stringify([round, String(net)]));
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
  async ball(round: number, address = this.app) {
    const { value } = await ball.view({ ...this.at, address, args: { round: BigInt(round) } });
    return value ? { stage: value.stage, number: value.stage === LANDED ? Number(value.number) : undefined } : undefined;
  }

  /** What is on each spot of a round, also once its ball has landed: from everyone, from this player, and from the computers
   * among the others. While nobody knows who those are, they count as people. */
  async bets(round: number, computers: ContractAddress[]): Promise<Laid> {
    const [{ pots, players }, mine, ...theirs] = await Promise.all([
      laid.view({ ...this.at, args: { round: BigInt(round) } }).then(({ value }) => value),
      this.betsOf(round), ...computers.map((one) => this.betsOf(round, one)),
    ]);
    const bots = theirs.filter(total).length;
    const people = Number(players) - bots;
    const isAlone = people <= (total(mine) ? 1 : 0);
    return { all: pots, mine, computers: pots.map((_, spot) => total(theirs.map((bets) => bets[spot]!))), people: isAlone ? undefined : people, bots };
  }

  private async betsOf(round: number, player = this.address, address = this.app) {
    return (await betsOf.view({ ...this.at, address, args: { round: BigInt(round), player } })).value;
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
    await this.topUp();
    const { held, may } = this.known ?? (await this.funds());
    const isNew = held - this.going < LEAST && (await this.gift());
    if (may < MOST) {
      await this.noting(this.inTurn(() => this.flyby.approve(this.wallet, this.dollar, this.app, LEAVE)));
      if (this.known) this.known.may = LEAVE;
    }
    return isNew && may > 0n;
  }

  /** Has the faucet give dollars, but only once if the page is opened again or twice meanwhile. False if it was not needed. */
  private async gift() {
    const age = () => Math.abs(Date.now() - Number(localStorage.getItem(this.askedFor)));
    const come = async (until: () => boolean) => {
      for (;;) {
        const { held } = await this.funds();
        if (held - this.going >= LEAST) {
          localStorage.removeItem(this.askedFor);
          return true;
        }
        if (until()) return false;
        await new Promise((done) => setTimeout(done, 100));
      }
    };
    // Looks first even if nothing was asked for: another tab may have been, or an answer came to nobody.
    if (await come(() => age() >= ASKED_MS)) return false;
    // The faucet may answer without dollars when it has too few itself. Known limit: dollars that show late come up to three times.
    for (let tries = 0; tries < 3; tries++) {
      await this.ask();
      const end = Date.now() + 1000;
      if (await come(() => Date.now() > end)) return true;
    }
    localStorage.removeItem(this.askedFor);
    throw new NoGift("The faucet has no test dollars right now");
  }

  /** Asks the faucet for dollars, and for what calls are paid with. */
  private async ask() {
    localStorage.setItem(this.askedFor, String(Date.now()));
    try {
      await this.flyby.faucet(this.address, undefined, STORAGE);
    } catch (e) {
      if (!(e instanceof NotTaken)) throw e;
      localStorage.removeItem(this.askedFor);
      throw new NoGift("The faucet has no test dollars right now", { cause: e });
    }
  }

  private async topUp() {
    if (!this.isDry) return;
    await this.ask();
    this.isDry = false;
  }

  /** So that the account is topped up before its next call. */
  private async noting<T>(call: Promise<T>) {
    try {
      return await call;
    } catch (e) {
      this.isDry ||= isDry(e);
      throw e;
    }
  }

  /** Sends all dollars to the player's account on Stellar. */
  async cashOutDollars(paid?: () => void) {
    await this.topUp();
    this.known = undefined;
    return this.noting(this.cashOut(this.account, paid, this.dollar));
  }

  /** The deposit on its way, with the sum it is of: whoever finishes it has to ask for the same. */
  private get deposit() {
    const { hub, operator } = this.flyby.status;
    const place = `roulette-back-${hub}-${operator}-${toBase58(this.address)}-${this.account}`;
    const kept = () => localStorage.getItem(place)?.split(" ") ?? [];
    const deposit = {
      place,
      sum: BigInt(kept()[0] ?? 0),
      get: () => kept()[1],
      set: (xdr?: string) => (xdr ? localStorage.setItem(place, `${deposit.sum} ${xdr}`) : localStorage.removeItem(place)),
    };
    return deposit;
  }

  /** The dollars that were approved to come back, in any tab, and have not been seen on the session yet. */
  get comingBack() {
    return this.deposit.sum;
  }

  /** The dollars in the player's account on Stellar. */
  there() {
    return heldThere(this.flyby.status.network, this.account, this.token);
  }

  /** Brings all of those back, or without `prepare` only goes on with the ones on their way. Returns whether this tab saw them come. */
  bringBack(who: SignedIn, steps: Steps & { all?: (sum: bigint) => void } = {}, fill = refill) {
    const { deposit } = this;
    const { network } = this.flyby.status;
    return bringMore({
      flyby: this.flyby, me: this, who, token: this.token, deposit,
      sum: async (signer, isNew) => {
        // Another tab may have left one meanwhile.
        deposit.sum = this.comingBack || (await this.there().catch((e) => {
          console.warn("Could not read the account on Stellar:", e);
          throw new Told("Stellar didn't answer, so nothing was sent. Try again in a moment.");
        }));
        if (!deposit.sum) throw new Told("There are no test dollars in that account right now.");
        steps.all?.(deposit.sum);
        if (!isNew) return deposit.sum;
        await fund(this.flyby, this.address).catch((e) => console.warn("No new funds:", e));
        // Whoever has a passkey pays no fee.
        if (!("payer" in signer)) await fill(network, who.address, toDeposit(0n, (await openRpc(network).getAccountEntry(who.address)).numSubEntries));
        return deposit.sum;
      },
      again: "Press Bring back to try again.",
      seen: () => this.funds(),
    }, steps);
  }

  /** Done once the table took the chip. Of those that went out together, all are taken or none, and each fails with the same error. */
  async bet(round: number, spot: number, amount: bigint) {
    // Kept before it is sent, as winnings that nobody remembers are never collected.
    this.keep(this.app, [...new Set([...this.rounds(this.app), round])]);
    // So that a tap right after the last dollar gets new ones.
    this.going += amount;
    const chip = this.chips.put(round, spot, amount);
    try {
      await new Promise<void>((done, failed) => {
        this.waiting.push({ round, spot, amount, done, failed });
        void this.send();
      });
      if (this.known) this.known.held -= amount;
      this.chips.is(chip, "down");
    } catch (e) {
      if (isNothing(e)) this.chips.is(chip, "gone");
      throw e;
    } finally {
      this.going -= amount;
    }
  }

  /** Has the table give the last chip back. If it surely did not, the chip is still the last. */
  async undo(round: number) {
    const chip = this.chips.last(round);
    if (!chip) return;
    const { spot, amount } = chip;
    try {
      await this.topUp();
      await this.noting(this.call(takeBack.invocation(this.app, gas(), { round: BigInt(round), spot: BigInt(spot), amount }), takeBack));
    } catch (e) {
      // One that the table refuses while bets are open is not as this page knows it, and the next read tells.
      const isStill = e instanceof NotTaken || isShort(e) || (e as Error).message.includes("Closed");
      if (!isStill) this.chips.is(chip, "unsure");
      throw e;
    }
    this.chips.is(chip, "gone");
    if (this.known) this.known.held += amount;
  }

  /** One call after another, as two in one block would clash over the balance. What is tapped meanwhile shares the next. */
  private async send() {
    if (this.isSending) return;
    this.isSending = true;
    for (let first; (first = this.waiting[0]); ) {
      const { round } = first;
      const chips = this.waiting.filter((chip) => chip.round === round);
      this.waiting = this.waiting.filter((chip) => chip.round !== round);
      await this.put(round, chips).then(() => chips.forEach(({ done }) => done()), async (e) => {
        // A spot that is full must not turn the others away.
        if (chips.length === 1 || !(e instanceof Error && ["SpotFull", "TooMuch"].includes(e.message))) return chips.forEach(({ failed }) => failed(e));
        for (const chip of chips) await this.put(round, [chip]).then(chip.done, chip.failed);
      });
    }
    this.isSending = false;
  }

  private async put(round: number, chips: { spot: number; amount: bigint }[]) {
    const sums = new Map<number, bigint>();
    for (const { spot, amount } of chips) sums.set(spot, (sums.get(spot) ?? 0n) + amount);
    const bets = [...sums].map(([spot, amount]) => ({ spot: BigInt(spot), amount }));
    return this.noting(this.call(bet.invocation(this.app, gas(), { round: BigInt(round), bets }), bet));
  }

  /** The rounds up to `last` that are over and still have bets of this player, also on tables that this one replaced.
   * One whose ball is stuck is helped along. */
  async owed(last: number, now: number): Promise<Owed[]> {
    const mine = `-${toBase58(this.address)}`;
    const apps = Object.keys(localStorage).filter((key) => key.startsWith(ROUNDS) && key.endsWith(mine))
      .map((key) => engineAddress(key.slice(ROUNDS.length, -mine.length)));
    const all = apps.map((app) => this.owedBy(app, last, now).catch((e) => {
      if (toBase58(app) === toBase58(this.app)) throw e;
      // An earlier session's table is gone with it.
      return [];
    }));
    const seen = (await Promise.all(all)).flat();
    this.stuck = seen.filter(({ isOver }) => !isOver);
    return seen.filter(({ isOver }) => isOver);
  }

  private async owedBy(app: ContractAddress, last: number, now: number) {
    const seen = await Promise.all(this.rounds(app).filter((round) => round <= last).map(async (round) => {
      const [on, bets] = await Promise.all([this.ball(round, app), this.betsOf(round, this.address, app)]);
      const isVoid = on?.stage === VOID;
      if (on && !isVoid && on.stage !== LANDED) this.help(app, round, on.stage, now - closes(round));
      const isOver = isVoid || on?.stage === LANDED;
      const { staked, back, net } = broughtBy(bets, on?.number);
      return {
        app, round, isVoid, isOver, staked, net,
        // No bet of anyone came in, and none can any more. Our own clock may be ahead of the session's.
        isNone: !on && now - closes(round) > LOST_MS,
        spots: bets.flatMap((bet, spot) => (bet ? [spot] : [])),
        amount: isOver ? back : 0n,
      };
    }));
    this.forget(app, seen.filter(({ isOver, isNone, staked }) => isNone || (isOver && !staked)).map(({ round }) => round));
    return seen.filter(({ staked }) => staked);
  }

  private help(app: ContractAddress, round: number, stage: bigint, late: number) {
    const args = { round: BigInt(round) };
    const help = late > LOST_MS ? calls.void : late > LATE_MS && stage === WAITING ? spin : undefined;
    // Someone else may have been first.
    if (help) this.call(help.invocation(app, gas(), args), help).catch((e) => console.warn("Could not help the ball:", e));
  }

  /** Takes what a round's bets won. Those that lost go too, as the table pays for their storage until then. */
  async collect({ app, round, spots }: Pick<Owed, "app" | "round" | "spots">) {
    try {
      await this.noting(this.call(collect.invocation(app, gas(), { round: BigInt(round), spots: spots.map(BigInt) }), collect));
    } catch (e) {
      // Another tab was first.
      if (!(e instanceof Error) || e.message !== "NothingToCollect") throw e;
    }
    // A crash of the engine can undo its newest block, and nobody would ask again.
    lasting(this.flyby).then(() => this.forget(app, [round]), (e) => console.warn("The round stays on the list:", e));
  }

  private place = (app: ContractAddress) => this.mine(ROUNDS + toBase58(app), both);
  private rounds = (app: ContractAddress): number[] => JSON.parse(localStorage.getItem(this.place(app)) ?? "[]");

  private keep(app: ContractAddress, rounds: number[]) {
    if (rounds.length) localStorage.setItem(this.place(app), JSON.stringify(rounds));
    else localStorage.removeItem(this.place(app));
  }

  /** From the list as it is now: a bet may have joined it meanwhile. */
  private forget(app: ContractAddress, rounds: number[]) {
    if (rounds.length) this.keep(app, this.rounds(app).filter((round) => !rounds.includes(round)));
  }
}

/** Why the table did not take a bet of `back`, for people to read. */
export function whyNot(name: string, back: string) {
  const isBack = `Your ${back} is back`;
  if (name.includes("Closed")) return `Bets closed first. ${isBack}.`;
  if (name.includes("SpotFull")) return `The others have bet all that the bank covers there. ${isBack}: try another spot.`;
  if (name.includes("TooMuch")) return `That is over the most for one spot. ${isBack}.`;
  if (name.includes("BankTooSmall")) return `The bank is too small to open a round right now. ${isBack}: try again in a round or two.`;
  if (name.includes("WrongTable")) return `The table isn't open right now. ${isBack}.`;
  return `That bet wasn't taken. ${isBack}.`;
}
