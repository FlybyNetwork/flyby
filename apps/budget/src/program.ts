import { blocksIn, type Flyby, gas, needsTokens, NoAnswer, oldestKept, refusal, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { fund } from "../../storage.ts";
import { Budgets, budget } from "./budget.ts";
import { since } from "./since.ts";

const { budget: read, pay } = Budgets.v0_1;
const { FundEvent } = budget.v0_1;

const MINUTE_MS = 60_000;
/** The longest that a budget lives, with the wait for its first money, as `LONGEST` in stellar/src/lib.rs says. */
export const LIFE_MS = 3 * 24 * 60 * MINUTE_MS;
/** So many budgets it looks at in one go. */
const LOOKS = 100;
/** Between two payments, however much the budget still allows. */
const PAUSE_MS = 50;
/** It tries again after this long at the latest, as its clock may be wrong, and looks as often for a new budget. */
const LONGEST_MS = 1000;

/** How many milliseconds `amount` takes to come back, counted as `pay` in contract/src/lib.rs does. */
const back = (amount: bigint, perMinute: bigint) => Number(amount * BigInt(MINUTE_MS)) / Number(perMinute);

/** A budget as it stands on the session. */
export async function look({ client }: Pick<Flyby, "client">, app: ContractAddress, id: bigint) {
  return (await read.view({ client, address: app, args: { id } })).value ?? undefined;
}

/** What the contract says of a budget from which nothing more can be bought. */
const DONE = ["NotEnough", "TooLate", "NotHere", "Stopped"];
/** How long until `at`. One further off than it ever waits is from before the clock was set back, and is due. */
const until = (at: number, now: number) => (at - now > LONGEST_MS ? 0 : Math.max(at - now, 0));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Tries again each second what doesn't get through, as long as `isOn` says. Throws what the contract refuses. */
export async function through<T>(work: () => Promise<T>, isOn = () => true) {
  while (isOn()) {
    try {
      return await work();
    } catch (e) {
      if (DONE.includes((e as Error).message) || refusal(e) || needsTokens(e)) throw e;
      console.warn("No answer, trying again:", e);
      await sleep(LONGEST_MS);
    }
  }
}

type Budget = NonNullable<Awaited<ReturnType<typeof look>>>;
type Part = Budget["programs"][number];
/** What a budget says of one of its programs. */
export const partOf = ({ programs }: Budget, agent: ContractAddress) => programs.find((one) => toBase58(one.agent) === toBase58(agent));

/** What it knows of a budget that it spends. */
interface Running {
  id: bigint;
  /** How long one payment takes to come back, and when all did, in milliseconds by the clock here. That starts as if all could be
   * spent, as the contract's clock may be another, and the contract says "TooFast" if not. */
  time: number;
  fullAt: number;
  /** When to try the next one. */
  next: number;
  /** The highest order that it was paid for, or that was tried. The contract takes only a higher one. */
  order: bigint;
  /** Whom it pays. */
  to: string;
}

/** What a program that spends all budgets it gets tells of. */
export interface Told {
  /** Once it can pay and has read what came before, which takes a while in a busy session. A short budget could end meanwhile. */
  ready(): void;
  found(id: bigint, budget: Budget, own: Part): void;
  /** Before a payment is sent, as its answer can be lost. */
  paying(id: bigint, order: bigint): void;
  /** What became of it: it was paid, in this block, it was not, or nobody knows. */
  sent(id: bigint, order: bigint, isPaid: boolean | undefined, block?: bigint): void;
  done(id: bigint, why: string): void;
  trouble(e: unknown): void;
}

/** A program that spends budgets. It holds only its own key, so it can run
 * anywhere: in Node with agent.ts as it does here in the page. */
export class Program {
  readonly address: ContractAddress;
  #flyby: Flyby;
  #app: ContractAddress;
  #wallet: ReturnType<Flyby["wallet"]>;

  constructor(flyby: Flyby, app: ContractAddress, key: Uint8Array) {
    this.#flyby = flyby;
    this.#app = app;
    this.#wallet = flyby.wallet(key);
    this.address = this.#wallet.account.address;
  }

  /** Gets it what its calls cost on the session, which is worth nothing elsewhere. */
  ready() {
    return fund(this.#flyby, this.address);
  }

  /** Pays for `order`, and gives the block. "TooFast" means wait, and those in `DONE` that this budget is. */
  async pay(id: bigint, amount: bigint, order: bigint) {
    const { receipt } = await run(this.#wallet, pay.invocation(this.#app, gas(), { id, amount, order }), pay);
    return receipt.blockHeight;
  }

  /** Pays `amount` again and again, as fast as the budget lets it, until `isOn` says no. A call that doesn't get through is
   * tried again. While `may` says no it waits. Throws what the contract refuses once the budget is done. */
  async spend(id: bigint, amount: bigint, { isOn = () => true, may = () => true, now = Date.now, told }: {
    isOn?: () => boolean; may?: () => boolean | Promise<boolean>; now?: () => number; told?: Pick<Told, "sent">;
  } = {}) {
    const budget = await through(() => look(this.#flyby, this.#app, id), isOn);
    const own = budget && partOf(budget, this.address);
    if (!own?.per_minute) throw new Error(own ? "Stopped" : "NotHere");
    const one = running(id, amount, own);
    while (isOn()) {
      // Each try asks, as the shop can close and answers can go missing while calls don't get through.
      await through(async () => {
        if (!(await may())) return sleep(PAUSE_MS);
        if (!isOn()) return;
        await this.#once(one, amount, now, told);
        await sleep(until(one.next, now()));
      }, isOn);
    }
  }

  /** Spends every budget that names this program, whoever opened it, as long as `isOn` says. They take turns, so one
   * whose payment gets no answer can hold up the others for 20 seconds. One is found by the money put into it, and waits while
   * `may` says no. With `shop`, those that pay anybody else are left alone, as anyone can open any number of them: it says who the shop is,
   * and until it knows, nothing is found. `known` are those that it found before it was started again. */
  async work(amount: bigint, told: Told, { isOn = () => true, may = () => true, now = Date.now, shop, known = [] }: {
    isOn?: () => boolean; may?: (id: bigint) => boolean; now?: () => number; shop?: () => string | undefined; known?: bigint[];
  } = {}) {
    const isElsewhere = (to: string) => !!shop && to !== shop();
    const funded = since(this.#flyby.client, [FundEvent.filter({ addresses: [this.#app], topics: { agent: this.address } })], (event) => FundEvent.decode(event)?.topics.budget, { blocks: blocksIn(BigInt(LIFE_MS / 10), this.#flyby.status.blockMs) });
    /** Those that got money and were not looked at yet. */
    const fresh = new Set(known);
    const all = new Map<bigint, Running>();
    /** Those that it doesn't spend now, as too little was left, until they get more or their end was told. */
    const dry = new Set(known);
    /** Where the next turn starts of those that it only looks at. */
    let turn = 0;
    let isReady = false;
    for (let [looked, readied] = [-Infinity, -Infinity]; isOn();) {
      if (!until(looked + LONGEST_MS, now())) {
        looked = now();
        try {
          // What its calls cost runs out after a long time.
          if (Math.abs(now() - readied) >= MINUTE_MS) {
            await this.ready();
            readied = now();
          }
        } catch (e) {
          told.trouble(e);
        }
        try {
          for (const id of await funded()) if (!all.has(id)) fresh.add(id);
          if (!isReady && readied > -Infinity) {
            isReady = true;
            told.ready();
          }
          const next = shop && shop() === undefined ? [] : [...fresh].slice(0, LOOKS);
          for (const [id, budget] of await Promise.all(next.map(async (id) => [id, await look(this.#flyby, this.#app, id)] as const))) {
            fresh.delete(id);
            const own = budget && partOf(budget, this.address);
            // The contract says whether its time is up, as the clock here may be wrong.
            if (!own || budget.over || budget.left < amount || own.per_minute < amount || isElsewhere(toBase58(own.to))) continue;
            all.set(id, running(id, amount, own));
            dry.delete(id);
            told.found(id, budget, own);
          }
          // One that waits is not paid from, so nothing else tells that it is over, or that its owner stopped this program.
          for (const { id, to } of all.values()) if (isElsewhere(to)) all.delete(id);
          const waiting = [...[...all.keys()].filter((id) => !may(id)), ...dry], some = waiting.slice(turn, turn + LOOKS);
          turn = turn + LOOKS < waiting.length ? turn + LOOKS : 0;
          await Promise.all(some.map(async (id) => {
            const budget = await look(this.#flyby, this.#app, id), runs = budget?.over === false;
            if (runs && partOf(budget, this.address)?.per_minute) return;
            // Once, as the answer to an earlier look can come late.
            if (all.delete(id) || dry.delete(id)) told.done(id, runs ? "Stopped" : "NotHere");
          }));
        } catch (e) {
          told.trouble(oldestKept(e) === undefined ? e : new Error("A budget that got its money before this session's oldest block can't be found any more. Open a new one if yours is missing"));
        }
      }
      for (const one of all.values()) {
        if (until(one.next, now()) || !may(one.id)) continue;
        try {
          await this.#once(one, amount, now, told);
        } catch (e) {
          const why = DONE.find((one) => one === (e as Error).message);
          if (why) {
            if (!all.delete(one.id)) continue;
            if (why === "NotEnough") dry.add(one.id);
            told.done(one.id, why);
          } else {
            one.next = now() + LONGEST_MS;
            told.trouble(e);
          }
        }
      }
      const next = [looked + LONGEST_MS, ...[...all.values()].map((one) => one.next)];
      await sleep(Math.max(Math.min(...next.map((at) => until(at, now()))), PAUSE_MS));
    }
  }

  /** Pays once, and notes when to try again. */
  async #once(one: Running, amount: bigint, now: () => number, told?: Pick<Told, "sent"> & Partial<Pick<Told, "paying">>) {
    const clock = BigInt(Date.now()), from = now();
    const order = one.order = clock > one.order ? clock : one.order + 1n;
    told?.paying?.(one.id, order);
    let isPaid = true;
    try {
      const block = await this.pay(one.id, amount, order);
      told?.sent(one.id, order, true, block);
      // No more than all of it can be on its way back, unless the clock was set back.
      one.fullAt = Math.min(Math.max(one.fullAt, from), from + MINUTE_MS) + one.time;
    } catch (e) {
      told?.sent(one.id, order, e instanceof NoAnswer ? undefined : false);
      if ((e as Error).message === "OrderPaid") {
        // Another program with this key paid for a higher one.
        const budget = await look(this.#flyby, this.#app, one.id);
        one.order = (budget && partOf(budget, this.address))?.order ?? one.order;
        one.next = now() + PAUSE_MS;
        return;
      }
      if ((e as Error).message !== "TooFast") throw e;
      isPaid = false;
      one.fullAt = from + MINUTE_MS;
    }
    const at = now();
    one.next = at + (isPaid ? Math.min(Math.max(one.fullAt + one.time - MINUTE_MS - at, PAUSE_MS), LONGEST_MS) : LONGEST_MS);
  }
}

const running = (id: bigint, amount: bigint, { per_minute, order, to }: Part): Running => ({ id, to: toBase58(to), time: back(amount, per_minute), fullAt: -Infinity, next: -Infinity, order });
