// Notes the totals of each market once an hour, and warns if a pool lost more than its odds make likely.

import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { type Board, type Count, FILE, HOUR, type Income, isNewDay, losses, type Note, ONCE_IN, riskOf, trim, untilHour } from "../src/income.ts";
import { COLUMN, tapKey } from "../src/market.ts";
import { Tapline, tapline } from "../src/tapline.ts";

/** Before markets of which none answered are asked again. */
const AGAIN_MS = 60_000;
/** No tap is open for longer, unless its settling is held up. */
const OPEN_MS = 60_000;
/** The stream gives a sign of life at least once a second. */
const SILENT_MS = 10_000;

interface Options {
  /** The notes. They go on after a restart. */
  file: string;
  markets: { name: Board; app: ContractAddress }[];
  /** The folders that the page is built from and served from. Both get the notes, at the start and each time. */
  pages: string[];
  report: (event: Record<string, unknown>) => void;
}
interface Tap { column: bigint; stake: bigint; payout: bigint; isSettled?: boolean }

/** Resolves once the first note is made, or could not be. */
export async function startIncome(flyby: Pick<Flyby, "client" | "follow">, { file, markets, pages, report }: Options, clock = Date.now) {
  const apps = Object.fromEntries(markets.map(({ name, app }) => [name, toBase58(app)]));
  let saved = load<Income>(file, () => ({ apps, notes: [] }));
  // Another market starts again at nothing. What was noted of the one before stays beside it.
  if (markets.some(({ name }) => saved.apps[name] && saved.apps[name] !== apps[name])) {
    save(`${file}.${saved.notes.at(-1)?.at ?? 0}.ended`, saved);
    saved = { apps, notes: [] };
  }
  saved.apps = { ...saved.apps, ...apps };
  /** Also into a page that was built without them. */
  function publish() {
    for (const to of pages.filter(existsSync).map((folder) => join(folder, FILE))) {
      try {
        writeFileSync(`${to}.new`, JSON.stringify(saved));
        renameSync(`${to}.new`, to);
      } catch (e) {
        report({ kind: "retrying", job: "publish the notes", why: String(e) });
      }
    }
  }
  // Or the page would keep those of another market if this start gets no answer.
  publish();

  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = markets.map(({ name, app }) => {
    const its = { name, app, taps: new Map<string, Tap>(), connected: Infinity, sign: 0 };
    const unfollow = flyby.follow({
      contracts: [app],
      connected: () => void (its.connected = clock()),
      heard: () => (its.sign = clock()),
      take: (events) => {
        for (const { topics, data } of events) {
          const tap = tapline.v0_1.TapEvent.decode({ topics, data });
          // The last one of a player and a square is what counts there.
          if (tap) its.taps.set(tapKey({ ...tap.fields, player: tap.topics.player }), tap.fields);
          const end = tapline.v0_1.SettleEvent.decode({ topics, data });
          const ended = end && its.taps.get(tapKey({ ...end.fields, player: end.topics.player }));
          if (ended) ended.isSettled = true;
        }
      },
    });
    return { its, unfollow };
  });

  async function count({ its }: (typeof heard)[number]) {
    // One that a crash undid is never settled.
    for (const [key, { column, isSettled }] of its.taps) if (!isSettled && Number(column) * COLUMN * 1000 < clock() - 2 * HOUR) its.taps.delete(key);
    const settled = [...its.taps].filter(([, tap]) => tap.isSettled);
    const { value } = await Tapline.v0_1.totals.view({ client: flyby.client, address: its.app, args: undefined });
    const { taps, staked, paid, held, owed, since } = value;
    // A tap that was open at the note before has to be heard too, as it was settled after that.
    const before = saved.notes.findLast(({ boards }) => boards[its.name])?.at ?? 0;
    const whole = its.connected <= before - OPEN_MS && its.sign > clock() - SILENT_MS;
    const one: Count = { ...strings({ taps, staked, paid, held, owed }), since: Number(since) * 1000, risk: riskOf(its.taps.values(), whole) };
    return { its, one, settled };
  }

  async function note() {
    const answers = await Promise.allSettled(heard.map(count));
    const counted = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
    answers.forEach((answer, i) => answer.status === "rejected" && report({ kind: "retrying", job: "note the totals", market: markets[i]!.name, why: String(answer.reason) }));
    if (!counted.length) return false;
    const next: Note = { at: clock(), boards: Object.fromEntries(counted.map(({ its, one }) => [its.name, one])) };
    const before = saved.notes, notes = [...before, next];
    save(file, { ...saved, notes: trim(notes) });
    // Only now, as a note that could not be saved is made again.
    saved.notes = trim(notes);
    for (const { its, settled } of counted) for (const [key, tap] of settled) if (its.taps.get(key) === tap) its.taps.delete(key);
    for (const { its: { name } } of counted) {
      const isTold = !isNewDay(notes) && losses(before, name).some(({ since }) => since === "day");
      for (const { since, hours, lost, staked, limit, whole } of losses(notes, name)) {
        // One bad hour stays in the day's loss for a day. A loss that goes on is told once a day.
        if (since === "day" && isTold) continue;
        const rarely = `fair odds cost it over $${limit.toFixed(2)} once in ${ONCE_IN.toLocaleString("en-US")} times at most`;
        report({ kind: "warning", market: name, why: `The pool lost $${lost.toFixed(2)} in ${hours.toFixed(1)} hours, on $${staked.toFixed(2)} of stakes: ${whole ? rarely : "it may be chance, as not every tap of that time was heard here"}` });
      }
    }
    publish();
    return true;
  }

  async function next() {
    const isNoted = await note().catch((e) => void report({ kind: "retrying", job: "note the totals", why: String(e) }));
    if (!isClosed) timer = setTimeout(next, isNoted ? untilHour(clock()) : AGAIN_MS);
  }
  if (Math.floor(clock() / HOUR) > Math.floor((saved.notes.at(-1)?.at ?? 0) / HOUR)) await next();
  else timer = setTimeout(next, untilHour(clock()));

  return {
    stop: () => {
      isClosed = true;
      clearTimeout(timer);
      for (const { unfollow } of heard) unfollow();
    },
  };
}

const strings = <K extends string>(sums: Record<K, bigint>) => Object.fromEntries(Object.entries<bigint>(sums).map(([name, sum]) => [name, String(sum)])) as Record<K, string>;
