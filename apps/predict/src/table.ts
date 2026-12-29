// This player's bets as the page shows them: from the press on, through the session's answer and its events.

import { type Bet, type Price, RUNS_MS } from "./bets.ts";

/** A bet as the session tells of it, with prices of 8 decimals and stakes of 7. `start` is zero until it has one. */
export interface Told { id: bigint; up: boolean; stake: bigint; start: bigint; since: bigint; ends: bigint }
export interface Settled { bet: Told; end: bigint; paid: bigint }

const factsOf = ({ id, up, stake, start, since, ends }: Told) => ({ id, up, stake: Number(stake) / 1e7, start: Number(start) / 1e8, waits: !start, at: Number(since), ends: Number(ends) });
/** The one of two that has a price to beat. */
const newer = (one: Told, other?: Told) => (other?.start ? other : one);

export class Table {
  bets: Bet[] = [];
  /** Those heard of while a press waits for its answer: one of them may be that press's. */
  #heard = new Map<bigint, Told>();
  /** Ends that came before the bet's own answer. */
  #early = new Map<bigint, Settled>();
  /** Those that this page is done with. What was read before that may still have them. */
  #over = new Set<bigint>();
  #clock;

  constructor(clock = () => performance.now()) {
    this.#clock = clock;
  }

  isOver = (id: bigint) => this.#over.has(id);
  #find = (id: bigint) => this.bets.find((bet) => bet.id === id);
  get #sending() {
    return this.bets.some(({ state, dropped }) => state === "sending" && !dropped);
  }

  /** A press, before the session has it. */
  send(up: boolean, stake: number, { price }: Price, now: number) {
    const bet: Bet = { up, stake, start: price, at: now, ends: now + RUNS_MS, state: "sending", seen: this.#clock() };
    this.bets.push(bet);
    return bet;
  }

  /** The session's answer to that press. Returns the bets that have ended by then. */
  taken(bet: Bet, told: Told) {
    // The page may have read or heard of it before, and of its price to beat.
    const shown = this.bets.find((one) => one !== bet && one.id === told.id);
    this.bets = this.bets.filter((one) => one !== shown);
    const { start, ...facts } = factsOf(newer(told, this.#heard.get(told.id)));
    this.#heard.delete(told.id);
    Object.assign(bet, facts, !facts.waits && { start }, shown && !shown.waits && { start: shown.start, waits: false }, { state: "open" });
    return this.#rest(told.id);
  }

  /** It was not taken, as far as is known. If it was, the session tells of it. Returns the bets that have ended by then. */
  drop(bet: Bet) {
    bet.dropped = this.#clock();
    return this.#rest();
  }

  /** Once no press waits, what was heard is no press's, or that of one without an answer. */
  #rest(answered?: bigint) {
    const early = [...this.#early.values()].filter(({ bet }) => !this.#sending || bet.id === answered);
    if (!this.#sending) {
      const heard = [...this.#heard.values()];
      this.#heard.clear();
      for (const told of heard) this.open(told);
    }
    for (const { bet } of early) {
      this.#early.delete(bet.id);
      this.open(bet);
    }
    return early.flatMap((one) => this.settle(one) ?? []);
  }

  /** The session has it: after a press here or in another tab, or before this page began. */
  open(told: Told) {
    const there = this.#find(told.id);
    if (there?.waits && told.start) Object.assign(there, { start: Number(told.start) / 1e8, waits: false });
    if (this.isOver(told.id) || there) return;
    if (this.#sending) this.#heard.set(told.id, newer(told, this.#heard.get(told.id)));
    else this.bets.push({ ...factsOf(told), state: "open", seen: this.#clock() });
  }

  /** It has ended. Returns it if this page showed it and had not heard of that yet. */
  settle(settled: Settled) {
    const { bet: { id, stake }, end, paid } = settled, bet = this.#find(id);
    if (!bet) {
      if (this.#sending) this.#early.set(id, settled);
      this.#heard.delete(id);
      return;
    }
    if (bet.ended) return;
    this.#over.add(id);
    return Object.assign(bet, { state: paid > stake ? "won" : paid ? "back" : "lost", end: end ? Number(end) / 1e8 : undefined, ended: this.#clock() } as const);
  }

  /** A bet that ended before this page began, to tell of it. */
  readAs({ bet, end, paid }: Settled): Bet {
    this.#over.add(bet.id);
    return { ...factsOf(bet), state: paid > bet.stake ? "won" : paid ? "back" : "lost", end: Number(end) / 1e8, seen: 0 };
  }

  /** The session started over and has no such bet any more. */
  undo(id: bigint) {
    this.#over.add(id);
    const bet = this.#find(id);
    if (bet) Object.assign(bet, { dropped: this.#clock(), why: "Undone" });
  }

  /** It has ended, and nobody can say how any more. Returns it if it was on the board. */
  forget(id: bigint) {
    const bet = this.#find(id);
    this.#over.add(id);
    this.bets = this.bets.filter((one) => one !== bet);
    return bet;
  }

  /** Those that the session should have ended by now. */
  overdue(now: number, ms: number) {
    return this.bets.filter(({ state, ends, dropped }) => state === "open" && !dropped && now > ends + ms);
  }

  get running() {
    return this.bets.filter(({ state, dropped }) => (state === "open" || state === "sending") && !dropped);
  }
}
