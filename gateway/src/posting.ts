// Tells the hub every few minutes what everybody won or lost, so that players can leave without the operator.

import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { engineAddress } from "@flyby/sdk";
import { type Change, idOf, MOST, type OnHub, type OpenBooks } from "./results.ts";
import { Refused, refusedWith, type ResultCalls, UNBALANCED, WRONG_NUMBER } from "./stellar.ts";
import { groups } from "./tail.ts";

/** How often. What players won since is lost to them if the operator goes silent. */
const EVERY_MS = 300_000;
const AFTER_FAILURE_MS = 30_000;
/** New accounts in that time that nobody waits for. Each costs about 0.02 XLM, and anyone can make them. */
const MOST_NEW = 300;
/** What results may cost, in stroops. If they cost more, the next ones come later. */
const MOST_A_DAY = 5_000_000_000;
const DAY_MS = 86_400_000;
/** Entries that Stellar looks up at once. */
const LOOKED_UP = 200;

/** Not in two loops at once, but for `count` and `answer`. */
export class Posting {
  readonly #books: OpenBooks;
  readonly #calls: ResultCalls;
  readonly #everyMs: number;
  readonly #now: () => number;
  /** The last block whose events have been read. All that is paid out was asked for by then. */
  readonly #block: () => bigint;
  readonly #stateAfter: (block: bigint) => Promise<Uint8Array>;
  /** Where the session was when this began. Nothing on the hub is from a later block, and older results would replace newer ones. */
  #since?: bigint;
  #nextAt = 0;
  #answerAt = 0;
  /** While one is under way only cash-outs move the books on, or it would never end. What they bring can take the places of the `wins` that
   * were due when it began, so after `due` accounts it goes on for those, with at most `more` transactions. */
  #round?: { due?: number; wins?: Set<string>; more: number };
  #isKnown = false;
  /** The hub counts otherwise than we thought, so all of it is read again. */
  #isOff = false;
  /** The hub refused a post for its number, so what has that number is not ours. */
  #isTaken = false;
  /** The numbers of our own signs of life since the last look. */
  #answers: bigint[] = [];
  /** Whom the hub has paid more than they had, which takes a stolen key. It refuses their results, and with them everyone else's. */
  #overpaid = new Set<string>();
  /** Accounts in one transaction. Fewer after one that was refused, as that can be for its size or its price. */
  #most = MOST;
  #news: { left: number; from: number };
  /** By the results since the last round. */
  #cost = 0;
  #state: { posted?: number; closeFrom?: number; closed?: boolean; failing?: number; putOff?: number } = {};

  constructor(books: OpenBooks, calls: ResultCalls, block: () => bigint, stateAfter: (block: bigint) => Promise<Uint8Array>, everyMs = EVERY_MS, now = () => performance.now()) {
    this.#now = now;
    this.#news = { left: MOST_NEW, from: now() };
    this.#books = books;
    this.#calls = calls;
    this.#block = block;
    this.#stateAfter = stateAfter;
    this.#everyMs = everyMs;
  }

  /** Reads on in what the session did, so that little is left when a round begins. */
  async count(signal: AbortSignal) {
    while (!this.#round && !signal.aborted && (await this.#books.count(this.#block())) < this.#block());
  }

  /** Answers whoever asked for a sign of life, with nobody's results. It needs neither the books nor a round, so that nothing that is wrong
   * with those, or slow, closes an operator that is there. */
  async answer(signal: AbortSignal) {
    if (this.#state.closed || this.#now() < this.#answerAt) return;
    this.#answerAt = this.#now() + Math.min(AFTER_FAILURE_MS, this.#everyMs);
    const { number, close_from } = await this.#standing();
    if (close_from != null) {
      // Without the state: a member whose engine has another one signs this all the same.
      await this.#calls.post({ number: number + 1n, tokens: [], block: this.#block() }, signal);
      this.#answers.push(number + 1n);
      this.#state.closeFrom = undefined;
    }
    this.#answerAt = this.#now() + this.#everyMs;
  }

  /** Posts one transaction if a round is due or under way. Returns whether it did. */
  async step(signal: AbortSignal) {
    if (this.#state.closed || this.#now() < this.#nextAt) return false;
    try {
      if (!this.#round) {
        this.#since ??= this.#block();
        // Not up to the newest: somebody can fill a session faster than it is counted.
        const block = await this.#books.count(this.#block());
        if (block < this.#since) throw new Error(`Results are counted up to block ${block} of ${this.#since}`);
        this.#round = { more: 1 };
        await this.#look();
        if (this.#state.closed) return false;
      } else if (!this.#isKnown) await this.#look();
      const round = this.#round;
      if (this.#now() - this.#news.from >= this.#everyMs) this.#news = { left: MOST_NEW, from: this.#now() };
      const { changes, due, wins, block } = await this.#books.next({ mostNew: this.#news.left, without: this.#overpaid, most: this.#most });
      round.due ??= due;
      const missing = (round.wins ??= new Set(wins));
      const isLate = round.due <= 0;
      if (!changes.length || (isLate && !(round.more > 0 && wins.some((id) => missing.has(id))))) {
        this.#round = undefined;
        const rest = (this.#cost / MOST_A_DAY) * DAY_MS;
        this.#nextAt = this.#now() + Math.max(this.#everyMs, rest);
        this.#state.putOff = rest > this.#everyMs ? this.#nextAt : undefined;
        this.#cost = 0;
        this.#state.failing = undefined;
        return false;
      }
      await this.#post(changes, block, signal);
      round.due -= changes.length;
      round.more += isLate ? -1 : 1;
      this.#news.left -= changes.filter((c) => c.isNew).length;
      return true;
    } catch (e) {
      this.#round = undefined;
      this.#nextAt = this.#now() + AFTER_FAILURE_MS;
      this.#state.failing ??= this.#now();
      throw e;
    }
  }

  /** Posts until what this one has won by now is on the hub. Later winnings don't draw it out. The others who wait go along where there is room. */
  async include(one: { token: string; player: Uint8Array }, waiting: { token: string; player: Uint8Array }[], signal: AbortSignal) {
    const id = (w: { token: string; player: Uint8Array }) => idOf({ token: w.token, player: toBase58(w.player as ContractAddress) });
    const [mine, ids] = [id(one), new Set([one, ...waiting].map(id))];
    const wanted = this.#block();
    const block = await this.#books.count(wanted);
    if (block < wanted) throw new Error(`Results are counted up to block ${block} of ${wanted}`);
    if (!this.#isKnown) await this.#look();
    const won = (await this.#books.find(mine))?.result ?? 0n;
    for (;;) {
      const { result, said = 0n } = (await this.#books.find(mine)) ?? { result: 0n };
      if (said >= won || said >= result) return;
      const { changes, block } = await this.#books.next({ waiting: ids, mostNew: 0, without: this.#overpaid, most: this.#most });
      if (!changes.length) throw new Error("Nobody's losses cover it");
      await this.#post(changes, block, signal);
    }
  }

  health() {
    const { posted, closeFrom, closed, failing, putOff = 0 } = this.#state;
    const ago = (at: number) => Math.round((this.#now() - at) / 1000);
    return { ...(posted !== undefined && { seconds: ago(posted) }), ...(failing !== undefined && { failing: ago(failing) }), ...(putOff > this.#now() && { putOff: -ago(putOff) }), ...(closeFrom !== undefined && { closeFrom }), ...(closed && { closed }) };
  }

  async #standing() {
    const standing = await this.#calls.standing();
    this.#state = { ...this.#state, closeFrom: standing.close_from ?? undefined, closed: standing.closed };
    return standing;
  }

  /** Learns what the hub says now of those whom a lost answer was about, or of all if it says something that we don't know of. */
  async #look() {
    const standing = await this.#standing();
    const number = await this.#books.number();
    if (standing.number < number) throw new Error("Stellar's server is behind");
    const sent = await this.#books.sent();
    // One can be a post whose answer got lost. Any other is from whoever else has the key, or from before a file was lost.
    const unknown = Number(standing.number - number) - this.#answers.filter((n) => n > number && n <= standing.number).length;
    const isAll = this.#isOff || unknown > (sent.length && !this.#isTaken ? 1 : 0);
    const said: OnHub[] = [];
    const overpaid = new Set<string>();
    const ask = async (some: Change[]) => {
      const found = await this.#calls.accounts(some.map((c) => ({ ...c, player: engineAddress(c.player), isThere: !c.isNew })), standing.ledger);
      for (const [i, c] of some.entries()) {
        const account = found[i];
        said.push({ token: c.token, player: c.player, result: account?.result });
        if (account && account.deposited + c.result < account.paid) overpaid.add(idOf(c));
      }
    };
    if (isAll) {
      for (let some = await this.#books.some(); some.length; some = await this.#books.some(some.at(-1))) await ask(some);
    } else {
      const some = new Map(sent.map((c) => [idOf(c), c]));
      for (const id of this.#overpaid) {
        const one = await this.#books.find(id);
        if (one) some.set(id, one);
      }
      for (const part of groups([...some.values()], LOOKED_UP)) await ask(part);
    }
    if (said.length || standing.number !== number) await this.#books.told(standing.number, said, isAll);
    this.#overpaid = overpaid;
    this.#isOff = this.#isTaken = false;
    this.#answers = this.#answers.filter((n) => n > standing.number);
    this.#isKnown = true;
  }

  async #post(changes: Change[], block: bigint, signal: AbortSignal) {
    const number = await this.#books.number() + 1n;
    const tokens = [...Map.groupBy(changes, (c) => c.token)].map(([token, some]) => ({
      token,
      players: some.map(({ player, result }) => ({ player: Buffer.from(engineAddress(player)), result })),
    }));
    const state = await this.#stateAfter(block);
    await this.#books.sending(changes);
    try {
      const { fee } = await this.#calls.post({ number, tokens, block, state }, signal);
      this.#cost += Number(fee);
    } catch (e) {
      // It may have landed unseen.
      this.#isKnown = false;
      this.#isOff ||= refusedWith(e) === UNBALANCED;
      this.#isTaken ||= refusedWith(e) === WRONG_NUMBER;
      if (e instanceof Refused) {
        this.#cost += Number(e.fee);
        this.#most = Math.max(1, this.#most >> 1);
      }
      throw e;
    }
    await this.#books.told(number, changes);
    for (const c of changes) this.#round?.wins?.delete(idOf(c));
    this.#most = Math.min(MOST, this.#most * 2);
    this.#state = { posted: this.#now(), putOff: this.#state.putOff };
  }
}
