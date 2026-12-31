import { engineAddress, FaucetEmpty, type Flyby, gas, NotTaken, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Account, TIMES } from "../../account.ts";
import { type Arrival, SHORT } from "../../arrival.ts";
import { beganAt, past } from "../../past.ts";
import { STORAGE } from "../../storage.ts";
import { columnAt, COLUMNS, DOLLAR, dollarOf, inUnits, STAKES } from "./market.ts";
import { Tapline, tapline } from "./tapline.ts";
import { decodeTap, type Event, squaresOf } from "./taps.ts";

const LEAST = inUnits(Math.min(...STAKES));
const MOST = inUnits(Math.max(...STAKES));
/** What the faucet gives a new player. */
const START = 1000n * DOLLAR;
/** What the game may take at first. */
const LEAVE = TIMES * START;
/** After this long, what the faucet was asked for does not come any more. */
const ASKED_MS = 5000;
/** A tap that the session has not answered by then is given up: its call can't be run any later. */
const ANSWER_MS = 3000;

/** Plays in the session's test dollars, which the faucet gives. The XLM an `Account` has is from earlier visits, when
 * the game was played in that. */
export class Player extends Account {
  private dollar: ContractAddress;
  private askedFor: string;
  private tappedAt: string;
  /** As last read. */
  private known?: { held: bigint; may: bigint };
  private readying?: Promise<boolean>;
  constructor(flyby: Flyby, app: ContractAddress) {
    super(flyby, app, { name: "tapline", start: 0n, spends: [] });
    const { engine } = dollarOf(flyby);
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
      this.flyby.balance(this.dollar, this.address, this.since), this.allowed(this.dollar, START),
    ]);
    return (this.known = { held, may });
  }

  /** Sees to it that this player can tap: with dollars, and with the game allowed to take them. True if they had
   * run out of dollars and got new ones. Those who ask meanwhile share the answer. */
  ready() {
    return (this.readying ??= this.prepare().finally(() => (this.readying = undefined)));
  }

  /** For the sign-in: the test dollars that everybody starts with, or gets anew once too few are left for a tap.
   * Whoever has some on their way from Stellar is not new. */
  override arrival(beside: HTMLElement, isComing = () => false, failed: (e: unknown) => void = () => {}): Arrival {
    // A phone, as in "style.css". There the squares are all below the dialog, and a tap waits for the dollars by itself.
    const isAside = globalThis.matchMedia?.("(max-width: 639px), (max-height: 480px)").matches;
    return {
      beside,
      isAside,
      amount: 1000,
      text: (amount) => `$${amount.toLocaleString("en")}`,
      isHere: async () => isComing() || (await this.funds()).held >= LEAST,
      bring: async (at) => {
        at(0, SHORT);
        await this.ready().catch((e) => {
          // The dialog says why by itself.
          if (isAside) failed(e);
          throw e;
        });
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

  override payOut(...how: Parameters<Account["payOut"]>) {
    this.known = undefined;
    return super.payOut(...how);
  }

  /** This player's latest open squares, and the taps and settlements they come from. `isWhole` says that no tap of theirs is
   * missing: others can have made so many since that the look back ends before. The session may have let go of taps for columns before `from`.
   * The other board is another `app`, where they play with the same key. */
  async history(app = this.app) {
    const { TapEvent, LandEvent, SettleEvent } = tapline.v0_1;
    const { client } = this.flyby;
    let isWhole = true, oldest = undefined as bigint | undefined;
    const read = (kind: typeof TapEvent | typeof LandEvent | typeof SettleEvent, enough: (oldest: Event, newest: Event) => boolean) =>
      past<Event>(
        client,
        [kind.filter({ addresses: [app], topics: { player: this.address } })],
        (e, block) => decodeTap(e, block) ?? undefined,
        (seen) => enough(seen.at(-1)!, seen[0]!),
        20,
        () => void (isWhole = false),
        undefined,
        (block) => { oldest = block; },
      );
    // Two minutes back from the newest one, which may be for a column well ahead.
    const since = (newest: Event) => newest.fields.column - 24n;
    const taps = await read(TapEvent, ({ fields }, newest) => fields.column < since(newest) - BigInt(COLUMNS));
    const recent = taps.filter(({ fields }) => fields.column >= since(taps[0]!)).reverse();
    // Read after the taps, so one settled meanwhile counts as settled.
    const isBefore = ({ block }: Event) => block < recent[0]!.block;
    const settled = recent.length ? await read(SettleEvent, isBefore) : [];
    const landed = recent.length ? await read(LandEvent, isBefore) : [];
    // Taps go so many columns ahead.
    const from = oldest === undefined ? 0 : columnAt(await beganAt(client, oldest)) + 1 + COLUMNS;
    return { squares: squaresOf([...recent, ...landed.reverse(), ...settled]), taps: recent, settlements: settled, isWhole, from };
  }

  /** Both are the keeper's to do, and anyone may. This has the contract decide a tap. */
  land(column: number, row: number) {
    const { land } = Tapline.v0_1;
    const taps = [{ column: BigInt(column), row: BigInt(row), player: this.address }];
    return this.inTurn(async () => void (await run(this.wallet, land.invocation(this.app, gas(), { taps }), land)));
  }

  /** And this has it pay one, or give its stake back. */
  settle(column: number, row: number) {
    const { settle } = Tapline.v0_1;
    const args = { column: BigInt(column), row: BigInt(row), player: this.address };
    return this.inTurn(async () => void (await run(this.wallet, settle.invocation(this.app, gas(), args), settle)));
  }

  tap(column: number, row: number, stake: bigint, least: bigint) {
    const args = { column: BigInt(column), row: BigInt(row), stake, least };
    const { tap } = Tapline.v0_1;
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, tap.invocation(this.app, gas(), args), tap, ANSWER_MS);
      this.changed(receipt.blockHeight);
    });
  }
}
