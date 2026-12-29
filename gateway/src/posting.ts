// Tells the hub what players have won and lost, a transaction at a time, as the same account pays cash-outs.

import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { engineAddress } from "@flyby/sdk";
import { type Change, idOf, type OnHub, type OpenBooks } from "./results.ts";
import { OVERDRAWN, refusedWith, type ResultCalls } from "./stellar.ts";
import { groups } from "./tail.ts";

/** How often. What players won since is lost to them if the operator goes silent. */
const EVERY_MS = 300_000;
const AFTER_FAILURE_MS = 30_000;
/** New accounts in one round that nobody waits for. Each costs about 0.02 XLM, and anyone can make them. */
const MOST_NEW = 300;
/** Entries that Stellar looks up at once. */
const LOOKED_UP = 200;

export class Posting {
  readonly #books: OpenBooks;
  readonly #calls: ResultCalls;
  readonly #everyMs: number;
  readonly #now: () => number;
  /** The last block whose events have been read. All that is paid out was asked for by then. */
  readonly #block: () => bigint;
  readonly #stateAfter: (block: bigint) => Promise<Uint8Array>;
  #nextAt = 0;
  #round?: { mostNew: number; hasPosted: boolean; isAsked: boolean };
  #isKnown = false;
  /** The hub has paid someone more than they had, so what it has is read again. */
  #isOff = false;
  #state: { posted?: number; closeFrom?: number; closed?: boolean; failing?: number } = {};

  constructor(books: OpenBooks, calls: ResultCalls, block: () => bigint, stateAfter: (block: bigint) => Promise<Uint8Array>, everyMs = EVERY_MS, now = () => Date.now()) {
    this.#now = now;
    this.#books = books;
    this.#calls = calls;
    this.#block = block;
    this.#stateAfter = stateAfter;
    this.#everyMs = everyMs;
  }

  /** Reads on in what the session did, so that little is left when a round begins. */
  async count() {
    await this.#books.count(this.#block());
  }

  /** Posts one transaction if a round is due or under way. Returns whether it did. */
  async step(signal: AbortSignal) {
    if (this.#state.closed || this.#now() < this.#nextAt) return false;
    try {
      const block = await this.#counted();
      if (!this.#round) {
        const { close_from } = await this.#look();
        if (this.#state.closed) return false;
        this.#round = { mostNew: MOST_NEW, hasPosted: false, isAsked: close_from != null };
      }
      const round = this.#round;
      const changes = await this.#books.next(undefined, round.mostNew);
      if (!changes.length && (round.hasPosted || !round.isAsked)) {
        this.#round = undefined;
        this.#nextAt = this.#now() + this.#everyMs;
        this.#state.failing = undefined;
        return false;
      }
      await this.#post(changes, block, signal);
      round.mostNew -= changes.filter((c) => c.isNew).length;
      round.hasPosted = true;
      return true;
    } catch (e) {
      this.#round = undefined;
      this.#nextAt = this.#now() + AFTER_FAILURE_MS;
      this.#state.failing ??= this.#now();
      throw e;
    }
  }

  /** Posts until all that this one won or lost is on the hub. The others who wait go along where there is room. */
  async include(one: { token: string; player: Uint8Array }, waiting: { token: string; player: Uint8Array }[], signal: AbortSignal) {
    const id = (w: { token: string; player: Uint8Array }) => idOf({ token: w.token, player: toBase58(w.player as ContractAddress) });
    const [mine, ids] = [id(one), new Set([one, ...waiting].map(id))];
    const block = await this.#counted();
    if (!this.#isKnown) await this.#look();
    while (await this.#books.gains(mine)) {
      const changes = await this.#books.next(ids, 0);
      if (!changes.length) throw new Error("Nobody's losses cover it");
      await this.#post(changes, block, signal);
    }
  }

  health() {
    const { posted, closeFrom, closed, failing } = this.#state;
    const ago = (at: number) => Math.round((this.#now() - at) / 1000);
    return { ...(posted !== undefined && { seconds: ago(posted) }), ...(failing !== undefined && { failing: ago(failing) }), ...(closeFrom !== undefined && { closeFrom }), ...(closed && { closed }) };
  }

  async #counted() {
    const wanted = this.#block();
    const block = await this.#books.count(wanted);
    if (block < wanted) throw new Error(`Results are counted up to block ${block} of ${wanted}`);
    return block;
  }

  /** Learns what the hub says now, and all of it if anything was posted that we don't know of. */
  async #look() {
    const standing = await this.#calls.standing();
    this.#state = { ...this.#state, closeFrom: standing.close_from ?? undefined, closed: standing.closed };
    const number = await this.#books.number();
    if (standing.number < number) throw new Error("Stellar's server is behind");
    if (standing.number !== number || this.#isOff) {
      const all = await this.#books.everyone();
      const said: OnHub[] = [];
      for (const some of groups(all, LOOKED_UP)) {
        const found = await this.#calls.accounts(some.map(({ token, player }) => ({ token, player: engineAddress(player) })));
        some.forEach((one, i) => said.push({ ...one, ...(found[i] && { result: found[i].result, least: found[i].paid - found[i].deposited }) }));
      }
      await this.#books.told(standing.number, said, true);
      this.#isOff = false;
    }
    this.#isKnown = true;
    return standing;
  }

  async #post(changes: Change[], block: bigint, signal: AbortSignal) {
    const number = await this.#books.number() + 1n;
    const tokens = [...Map.groupBy(changes, (c) => c.token)].map(([token, some]) => ({
      token,
      players: some.map(({ player, result }) => ({ player: Buffer.from(engineAddress(player)), result })),
    }));
    const state = await this.#stateAfter(block);
    try {
      await this.#calls.post({ number, tokens, block, state }, signal);
    } catch (e) {
      // It may have landed unseen.
      this.#isKnown = false;
      this.#isOff ||= refusedWith(e) === OVERDRAWN;
      throw e;
    }
    await this.#books.told(number, changes);
    this.#state = { posted: this.#now() };
  }
}
