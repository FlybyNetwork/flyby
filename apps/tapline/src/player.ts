import { type ContractSigner, engineAddress, FaucetEmpty, type Flyby, gas, NotTaken, readOptions, run, sendSurely, type StellarSigner } from "@flyby/sdk";
import { Address, contract, scValToNative } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { type Arrival, SHORT } from "../../arrival.ts";
import { Told } from "../../money.ts";
import { past } from "../../past.ts";
import { STORAGE } from "../../storage.ts";
import { COLUMNS, DOLLAR, dollarOf, inUnits, STAKES } from "./market.ts";
import { Tapline, tapline } from "./tapline.ts";
import { decodeTap } from "./taps.ts";

const LEAST = inUnits(Math.min(...STAKES));
const MOST = inUnits(Math.max(...STAKES));
/** What the game may take before it has to be allowed again. */
const LEAVE = 100_000n * DOLLAR;
/** After this long, what the faucet was asked for does not come any more. */
const ASKED_MS = 5000;

class NotLanded extends Error {}

const sentBack = (place: string) => JSON.parse(localStorage.getItem(place) ?? "null") as { xdr: string; amount: string } | null;
const keep = (place: string, amount: string) => ({
  get: () => sentBack(place)?.xdr,
  set: (xdr?: string) => (xdr ? localStorage.setItem(place, JSON.stringify({ xdr, amount })) : localStorage.removeItem(place)),
});

/** Plays in the session's test dollars, which the faucet gives. The XLM an `Account` has is from earlier visits, when
 * the game was played in that. */
export class Player extends Account {
  private dollar: ContractAddress;
  private askedFor: string;
  private tappedAt: string;
  /** As last read. */
  private known?: { held: bigint; may: bigint };
  private readying?: Promise<boolean>;
  /** The dollar's contract on Stellar. */
  readonly token: string;

  constructor(flyby: Flyby, app: ContractAddress) {
    super(flyby, app, { name: "tapline", start: 0n, spends: [] });
    const { engine, stellar } = dollarOf(flyby);
    this.token = stellar;
    this.dollar = engineAddress(engine);
    this.askedFor = this.mine(`tapline-asked-${engine}`);
    this.tappedAt = this.mine("tapline-tapped");
  }

  /** Someone who has tapped needs no telling how, and may have bets. */
  get hasTapped() {
    return localStorage.getItem(this.tappedAt) !== null;
  }
  tapped() {
    localStorage.setItem(this.tappedAt, "yes");
  }

  /** The dollars this player holds, and those the game may take of them. */
  async funds() {
    const [held, may] = await Promise.all([
      this.flyby.balance(this.dollar, this.address, this.since), this.allowed(this.dollar),
    ]);
    return (this.known = { held, may });
  }

  /** Sees to it that this player can tap: with dollars, and with the game allowed to take them. True if they had
   * run out of dollars and got new ones. Those who ask meanwhile share the answer. */
  ready() {
    return (this.readying ??= this.prepare().finally(() => (this.readying = undefined)));
  }

  /** For the sign-in: the test dollars that everybody starts with, or gets anew once too few are left for a tap. */
  override arrival(beside: HTMLElement): Arrival {
    return {
      beside,
      amount: 1000,
      text: (amount) => `$${amount.toLocaleString("en")}`,
      isHere: async () => (await this.funds()).held >= LEAST,
      bring: async (at) => {
        at(0, SHORT);
        await this.ready();
        at(1, SHORT);
      },
    };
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
      this.known = { held, may: (may = LEAVE) };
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
    // The faucet may answer without dollars when it has too few itself. Known limit: dollars that show late come up to three times.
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
    throw new FaucetEmpty("The faucet has no test dollars right now");
  }

  /** Sends all dollars to the account that signed in. */
  cashOutDollars(paid?: () => void) {
    this.known = undefined;
    return this.cashOut(this.account, paid, this.dollar);
  }

  /** The dollars that the account which signed in has on Stellar. */
  async outside() {
    try {
      const { result } = await contract.AssembledTransaction.build<bigint>({
        ...readOptions(this.flyby.status.network), contractId: this.token, method: "balance",
        args: [new Address(this.account).toScVal()], parseResultXdr: scValToNative,
      });
      return result;
    } catch (e) {
      // An account that never approved the dollar has none.
      if (String(e).includes("Error(Contract, #13)")) return 0n;
      throw e;
    }
  }

  private get backAt() {
    const { hub, operator } = this.flyby.status;
    return `tapline-back-${hub}-${operator}-${this.account}-${toBase58(this.address)}`;
  }

  /** Whether dollars were sent back here and nobody heard yet what became of them. */
  get isComing() {
    return localStorage.getItem(this.backAt) !== null;
  }

  /** What became of dollars that were sent back here, if nobody heard it yet. Undefined if they surely did not land.
   * Signs nothing. */
  hear() {
    return this.alone((place) => this.earlier(place));
  }

  private async earlier(place: string) {
    const sent = sentBack(place);
    if (!sent) return;
    const signNone = async () => { throw new NotLanded(); };
    const hash = await sendSurely(this.flyby.status.network, signNone, keep(place, sent.amount)).catch((e) => {
      // Only what surely did not land may be sent again.
      if (!(e instanceof NotLanded || String(e).includes("refused the transaction"))) throw e;
      return undefined;
    });
    localStorage.removeItem(place);
    return hash === undefined ? undefined : { hash, sum: BigInt(sent.amount) };
  }

  /** Two tabs must not each have one signed. The place stays the same, also if another account signs in meanwhile. */
  private async alone<T>(work: (place: string) => Promise<T>) {
    const place = this.backAt;
    return navigator.locks ? await navigator.locks.request(place, () => work(place)) : await work(place);
  }

  /** Has that account send `amount` of them back here, which it has to sign. If one was signed before that this page never
   * heard the end of, and it landed, that one is the answer and nothing new is signed: `amount` may be from before it. */
  async bringBack(from: StellarSigner | ContractSigner, amount: bigint) {
    return this.alone(async (place) => {
      const landed = await this.earlier(place);
      if (landed) return { ...landed, isEarlier: true };
      // Another tab may have brought them back since the page read the sum.
      if ((await this.outside()) < amount) throw new Told("That account has fewer dollars by now, so nothing was sent.");
      const hash = await this.flyby.deposit(from, this.token, this.address, amount, keep(place, String(amount)));
      localStorage.removeItem(place);
      return { hash, sum: amount, isEarlier: false };
    });
  }

  /** And the XLM from when the game was played in that. */
  cashOutOld(paid?: () => void) {
    return this.cashOut(this.account, paid);
  }

  /** This player's latest taps, oldest first, and what became of them. `isWhole` says that no tap of theirs is
   * missing: others can have made so many since that the look back ends before. */
  async history() {
    const { TapEvent, SettleEvent } = tapline.v0_1;
    const { client } = this.flyby;
    type Seen = { event: NonNullable<ReturnType<typeof decodeTap>>; block: bigint };
    let isWhole = true;
    const read = (kind: typeof TapEvent | typeof SettleEvent, enough: (oldest: Seen, newest: Seen) => boolean) =>
      past<Seen>(
        client,
        [kind.filter({ addresses: [this.app], topics: { player: this.address } })],
        (e, block) => {
          const event = decodeTap(e);
          return event ? { event, block } : undefined;
        },
        (seen) => enough(seen.at(-1)!, seen[0]!),
        20,
        () => void (isWhole = false),
      );
    // Two minutes back from the newest one, which may be for a column well ahead.
    const since = (newest: Seen) => newest.event.fields.column - 24n;
    const taps = await read(TapEvent, ({ event }, newest) => event.fields.column < since(newest) - BigInt(COLUMNS));
    const recent = taps.filter(({ event }) => event.fields.column >= since(taps[0]!)).reverse();
    // Read after the taps, so one settled meanwhile counts as settled.
    const settlements = recent.length ? await read(SettleEvent, ({ block }) => block < recent[0]!.block) : [];
    const [taken, settled] = [recent, settlements].map((seen) => seen.map(({ event }) => event));
    return { taps: taken!, settlements: settled!, isWhole };
  }

  tap(column: number, row: number, stake: bigint, least: bigint) {
    const args = { column: BigInt(column), row: BigInt(row), stake, least };
    const { tap } = Tapline.v0_1;
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, tap.invocation(this.app, gas(), args), tap);
      this.changed(receipt.blockHeight);
    });
  }
}
