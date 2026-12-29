// Notes the totals of each market once an hour, and warns if a pool lost more than its odds make likely.

import type { Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { type Board, columnEnds, type Count, HOUR, type Income, losses, type Note, ONCE_IN, riskOf, trim, untilHour } from "../src/income.ts";
import { tapKey } from "../src/market.ts";
import { Tapline, tapline } from "../src/tapline.ts";

/** Before a market that did not answer is asked again. */
const AGAIN_MS = 60_000;
/** A tap is settled well within this after its column. */
const LATE_MS = 60_000;

interface Options {
  /** The notes. They go on after a restart. */
  file: string;
  markets: { name: Board; app: ContractAddress }[];
  /** Told of the notes each time, for the page. */
  publish: (income: Income) => void;
  report: (event: Record<string, unknown>) => void;
}

/** Resolves once the first note is made, or could not be. */
export async function startIncome(flyby: Pick<Flyby, "client" | "follow">, { file, markets, publish, report }: Options, clock = Date.now) {
  const apps = Object.fromEntries(markets.map(({ name, app }) => [name, toBase58(app)]));
  let saved = load<Income>(file, () => ({ apps, notes: [] }));
  // Another market starts again at nothing. What was noted of the one before stays beside it.
  if (markets.some(({ name }) => saved.apps[name] && saved.apps[name] !== apps[name])) {
    save(`${file}.${saved.notes.at(-1)?.at ?? 0}.ended`, saved);
    saved = { apps, notes: [] };
  }
  saved.apps = { ...saved.apps, ...apps };

  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = markets.map(({ name, app }) => {
    // Nothing is known of the taps since the last note before this start.
    const its = { name, app, taps: new Map<string, { column: bigint; stake: bigint; payout: bigint }>(), whole: !saved.notes.length };
    let streams = 0;
    const unfollow = flyby.follow({
      contracts: [app],
      connected: () => {
        if (streams++) its.whole = false;
      },
      take: (events) => {
        for (const { topics, data } of events) {
          const tap = tapline.v0_1.TapEvent.decode({ topics, data });
          // The last one of a player and a square is what counts there.
          if (tap) its.taps.set(tapKey({ ...tap.fields, player: tap.topics.player }), tap.fields);
        }
      },
    });
    return { its, unfollow };
  });

  async function note() {
    const boards = Object.fromEntries(await Promise.all(heard.map(async ({ its }) => {
      const { value } = await Tapline.v0_1.totals.view({ client: flyby.client, address: its.app, args: undefined });
      const { taps, staked, paid, back, held, owed, since } = { back: 0n, ...value };
      const count: Count = { ...strings({ taps, staked, paid, back, held, owed }), since: Number(since) * 1000, risk: riskOf(its.taps.values(), its.whole) };
      return [its.name, count] as const;
    })));
    const at = clock();
    // A tap that may not be settled yet counts for the next note too.
    for (const { its } of heard) Object.assign(its, { taps: new Map([...its.taps].filter(([, { column }]) => columnEnds(column) > at - LATE_MS)), whole: true });
    // A market that this start could not open keeps what it had.
    const one: Note = { at, boards: { ...saved.notes.at(-1)?.boards, ...boards } };
    const before = saved.notes;
    saved.notes = trim([...before, one]);
    save(file, saved);
    for (const { name } of markets) {
      const isTold = losses(before, name).some(({ since }) => since === "day");
      for (const { since, hours, lost, staked, limit, whole } of losses([...before, one], name)) {
        // One bad hour stays in the day's loss for a day.
        if (since === "day" && isTold) continue;
        const rarely = `fair odds cost it over $${limit.toFixed(2)} once in ${ONCE_IN.toLocaleString("en-US")} times at most`;
        report({ kind: "warning", market: name, why: `The pool lost $${lost.toFixed(2)} in ${hours.toFixed(1)} hours, on $${staked.toFixed(2)} of stakes: ${rarely}${whole ? "" : ", but not every tap of that time was heard here, so it may be chance"}` });
      }
    }
    publish(saved);
  }

  async function next() {
    let wait = AGAIN_MS;
    try {
      await note();
      wait = untilHour(clock());
    } catch (e) {
      report({ kind: "retrying", job: "note the totals", why: String(e) });
    }
    if (!isClosed) timer = setTimeout(next, wait);
  }
  const last = saved.notes.at(-1)?.at ?? 0;
  if (Math.floor(clock() / HOUR) > Math.floor(last / HOUR)) await next();
  else {
    publish(saved);
    timer = setTimeout(next, untilHour(clock()));
  }

  return {
    stop: () => {
      isClosed = true;
      clearTimeout(timer);
      for (const { unfollow } of heard) unfollow();
    },
  };
}

const strings = <K extends string>(sums: Record<K, bigint>) => Object.fromEntries(Object.entries<bigint>(sums).map(([name, sum]) => [name, String(sum)])) as Record<K, string>;
