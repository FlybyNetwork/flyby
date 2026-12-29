// Bets on the session, by whoever signed in.

import { engineAddress, type Flyby, gas, needsTokens, NotTaken, run, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { DefaultWallet } from "@thruputchain/client/contracts";
import { Account } from "../../account.ts";
import { beganAt, past } from "../../past.ts";
import { fund } from "../../storage.ts";
import { Told as Late } from "../../money.ts";
import { due } from "./bet.ts";
import { Predict, predict } from "./predict.ts";
import { Predict as Rounds } from "./rounds.ts";
import type { Settled, Told } from "./table.ts";

const { bet, look, settle } = Predict.v0_1;
export const { BetEvent, SettleEvent } = predict.v0_1;
export const START = 100;
/** So many bets the contract lists at once, as in contract/src/lib.rs. */
const LISTED = 10;
/** A press that could not be sent for this long is not sent any more. */
const STALE_MS = 1500;
/** Where the rounds of earlier contracts that a player has stakes on are kept, by contract and player. */
const ROUNDS = "predict-rounds-";
/** Where the open bets that this browser knows of are kept, by contract and player, to tell later how they ended. */
const OPEN = "predict-open-";
/** And here when bets were sent that nobody has answered yet. */
const SENT = "predict-sent-";
/** And those that were told while there were any, so that none of them is taken for one. */
const TOLD = "predict-told-";
/** So long after it was sent a bet can still begin, as the session may have restarted, and so far a page's clock may be ahead. */
export const LANDS_MS = 15_000;
const AHEAD_MS = 500;
/** Whether a bet can be the one sent at that time: its number is when it began. */
export const isFrom = (at: number, id: bigint) => Number(id) >= at - AHEAD_MS && Number(id) < at + LANDS_MS;
/** None of two lists is lost, as nobody would collect what its rounds brought. */
const both = (one: string, other: string) => JSON.stringify([...new Set([...JSON.parse(one), ...JSON.parse(other)])]);

export class Player extends Account {
  constructor(flyby: Flyby, contracts: { app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "predict", start: BigInt(START) * TOKEN, spends: [token] });
    for (const key of Object.keys(localStorage)) if (key.startsWith(ROUNDS) && !key.slice(ROUNDS.length).includes("-")) this.mine(key, both);
  }

  #at = (address = this.app) => ({ client: this.flyby.client, address });

  /** Whether bets are taken, the most on each side, and this player's open ones. */
  async look() {
    const ask = async (after: bigint) => (await look.view({ ...this.#at(), args: { player: this.address, after } })).value;
    const first = await ask(0n), bets = [...first.bets];
    for (let page = first.bets; page.length >= LISTED;) bets.push(...page = (await ask(page.at(-1)!.id)).bets);
    return { ...first, bets };
  }

  /** Bets once, at the session's price of that moment. */
  async bet(up: boolean, amount: bigint): Promise<Told> {
    const pressed = performance.now();
    return this.#paid(() => this.inTurn(async () => {
      // Another call was in the way, and the price has gone on since the press.
      if (performance.now() - pressed > STALE_MS) throw new Late("The session took too long, so nothing was bet. Press again.");
      const { receipt } = await run(this.wallet, bet.invocation(this.app, gas(), { up, amount }), bet);
      this.changed(receipt.blockHeight);
      // An account made the call, so the answer is inside its own.
      return bet.decodeReturn(DefaultWallet.v0_1.execute.decodeReceipt(receipt).value[0]!);
    }));
  }

  /** Only a call that surely wasn't taken is sent once more, with new session tokens to pay for it. */
  async #paid<T>(send: () => Promise<T>) {
    try {
      return await send();
    } catch (e) {
      if (!needsTokens(e) || !(e instanceof NotTaken)) throw e;
      await fund(this.flyby, this.address);
      return send();
    }
  }

  /** Ends a bet that the session's timer has left open. */
  async settle(id: bigint) {
    await this.call(settle.invocation(this.app, gas(), { id }), settle);
  }

  isMine = (player: ContractAddress) => toBase58(player) === toBase58(this.address);

  #place = () => this.mine(OPEN + toBase58(this.app));
  /** The numbers of the open bets that this browser knew of last. */
  get open(): bigint[] {
    return JSON.parse(localStorage.getItem(this.#place()) ?? "[]").map(BigInt);
  }
  set open(ids) {
    if (ids.length) localStorage.setItem(this.#place(), JSON.stringify(ids.map(String)));
    else localStorage.removeItem(this.#place());
  }

  /** When bets were sent whose answer this browser has not had, in milliseconds on the session. */
  get sent(): number[] {
    return JSON.parse(localStorage.getItem(this.mine(SENT + toBase58(this.app))) ?? "[]");
  }
  set sent(times) {
    const place = this.mine(SENT + toBase58(this.app));
    if (times.length) localStorage.setItem(place, JSON.stringify(times));
    else for (const one of [SENT, TOLD]) localStorage.removeItem(this.mine(one + toBase58(this.app)));
  }

  /** What this browser told while it waited for the answer to another. */
  get told(): bigint[] {
    return JSON.parse(localStorage.getItem(this.mine(TOLD + toBase58(this.app))) ?? "[]").map(BigInt);
  }
  set told(ids) {
    localStorage.setItem(this.mine(TOLD + toBase58(this.app)), JSON.stringify(ids.map(String)));
  }

  /** How these bets ended, and those sent at these times, for a page that did not hear of it. `isWhole` is false if there was more to look through,
   * or if the session has let go of blocks from after one of them began. `unknown` is how many of those without an answer that hides. */
  async ended(ids: readonly bigint[], sent: readonly number[] = []) {
    let isWhole = true, oldest = undefined as bigint | undefined, hidden: readonly number[] = [];
    const { told } = this, isAsked = (id: bigint) => ids.includes(id) || (sent.some((at) => isFrom(at, id)) && !told.includes(id));
    const all = await past(this.flyby.client, [SettleEvent.filter({ addresses: [this.app], topics: { player: this.address } })],
      (e) => SettleEvent.decode(e)?.fields as Settled | undefined,
      // A bet can be settled long after newer ones, so an old one here doesn't mean that all newer ones were seen.
      (seen) => !sent.length && ids.every((id) => seen.some(({ bet }) => bet.id === id)), 20, () => { isWhole = false; }, undefined, (block) => { oldest = block; });
    if (oldest !== undefined) {
      const began = await beganAt(this.flyby.client, oldest);
      isWhole = ids.every((id) => Number(id) >= began);
      hidden = sent.filter((at) => at - AHEAD_MS < began);
    } else if (!isWhole) hidden = sent;
    const settled = all.filter(({ bet }) => isAsked(bet.id));
    return { settled, isWhole, unknown: hidden.filter((at) => !settled.some(({ bet }) => isFrom(at, bet.id))).length };
  }

  #rounds = (key: string): bigint[] => JSON.parse(localStorage.getItem(key) ?? "[]").map(BigInt);

  /** Collects what rounds of the contracts before this one still owe. Returns what came, what is known to stay there, and whether
   * a round still runs or something failed: then there may be more, and it is worth another look. */
  async collect() {
    const mine = `-${toBase58(this.address)}`;
    let [came, left, isWaiting, isFailed] = [0n, 0n, false, false];
    for (const key of Object.keys(localStorage).filter((key) => key.startsWith(ROUNDS) && key.endsWith(mine))) {
      const app = engineAddress(key.slice(ROUNDS.length, -mine.length));
      for (const round of this.#rounds(key)) {
        let amount = 0n;
        try {
          // Before the stakes, so that one in a round found over is among them. Without a market none can come any more.
          const open = (await Rounds.v0_1.market.view({ ...this.#at(app), args: undefined })).value?.open;
          const [closed, stake] = await Promise.all([
            Rounds.v0_1.result.view({ ...this.#at(app), args: { round } }), Rounds.v0_1.stakeOf.view({ ...this.#at(app), args: { round, player: this.address } }),
          ]);
          const [up, down] = stake.value;
          // One that isn't decided yet is looked at again later, and one that a page of that contract may be betting on.
          if (!closed.value && (up || down || (open !== undefined && round >= open))) {
            isWaiting = true;
            left += up + down;
            continue;
          }
          amount = closed.value ? due(closed.value, stake.value) : 0n;
          // A lost one is claimed too: that deletes it, and the contract pays for its storage until then.
          if (closed.value && (up || down)) await this.#paid(() => this.call(Rounds.v0_1.claim.invocation(app, gas(), { round }), Rounds.v0_1.claim));
          came += amount;
        } catch (e) {
          // An earlier session's contract is gone with it.
          if (await this.isGone(app, e)) continue;
          if (!(e instanceof Error) || e.message !== "NothingToClaim") {
            isFailed = true;
            console.warn("Could not collect:", e);
            left += amount;
            continue;
          }
        }
        // From the list as it is now, as another tab may have changed it.
        const rest = this.#rounds(key).filter((one) => one !== round);
        if (rest.length) localStorage.setItem(key, JSON.stringify(rest.map(String)));
        else localStorage.removeItem(key);
      }
    }
    return { came, left, isWaiting, isFailed };
  }
}
