// Notes the totals of each market once an hour, and warns if a pool lost more than a tenth in a day.

import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Flyby } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { type Board, type Count, DAY, FILE, HOUR, type Income, lossOf, trim } from "../src/income.ts";
import { Tapline } from "../src/tapline.ts";

/** Before markets that did not answer are asked again. */
const AGAIN_MS = 60_000;

interface Options {
  /** The notes. They go on after a restart. */
  file: string;
  markets: { name: Board; app: ContractAddress }[];
  /** The folders that the page is built from and served from. Both get the notes, at the start and each time. */
  pages: string[];
  report: (event: Record<string, unknown>) => void;
}
interface Saved extends Income {
  /** The loss of each board that was last warned of. */
  told: Partial<Record<Board, { at: number; lost: number }>>;
}

/** Resolves once the first note is made, or could not be. */
export async function startIncome({ client }: Pick<Flyby, "client">, { file, markets, pages, report }: Options, clock = Date.now) {
  let saved = load<Saved>(file, () => ({ notes: [], told: {} }));
  /** Also into a page that was built without them. */
  function publish() {
    for (const to of pages.filter(existsSync).map((folder) => join(folder, FILE))) {
      try {
        writeFileSync(`${to}.new`, JSON.stringify({ notes: saved.notes } satisfies Income));
        renameSync(`${to}.new`, to);
      } catch (e) {
        report({ kind: "retrying", job: "publish the notes", why: String(e) });
      }
    }
  }
  // Or a page would keep those of another session if this start gets no answer.
  publish();

  async function count({ name, app }: Options["markets"][number]): Promise<[Board, Count]> {
    const { value: { taps, staked, paid, held, owed, since } } = await Tapline.v0_1.totals.view({ client, address: app, args: undefined });
    return [name, { taps: String(taps), staked: String(staked), paid: String(paid), held: String(held), owed: String(owed), since: Number(since) * 1000 }];
  }

  /** Whether the next one is due at the full hour. */
  async function note() {
    const answers = await Promise.allSettled(markets.map(count));
    answers.forEach((answer, i) => answer.status === "rejected" && report({ kind: "retrying", job: "note the totals", market: markets[i]!.name, why: String(answer.reason) }));
    const counted = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
    if (!counted.length) return false;
    const at = clock(), isAgain = hourOf(saved.notes.at(-1)?.at) === hourOf(at);
    const notes = trim([...saved.notes, { at, boards: Object.fromEntries(counted) }]), told = { ...saved.told };
    const losses = counted.flatMap(([name]) => {
      const loss = lossOf(notes, name), last = told[name];
      if (!loss || (last && at - last.at < DAY - HOUR / 2 && loss.lost < 1.5 * last.lost)) return [];
      told[name] = { at, lost: loss.lost };
      return { name, ...loss };
    });
    const next = { notes, told };
    save(file, next);
    saved = next;
    for (const { name, since, lost, had } of losses)
      report({ kind: "warning", market: name, why: `The pool lost $${lost.toFixed(2)} of $${had.toFixed(2)} since ${new Date(since).toISOString().slice(0, 16).replace("T", " ")} UTC` });
    publish();
    // Once more for those that did not answer. After that they can wait.
    return counted.length === markets.length || isAgain;
  }

  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function next() {
    const isNoted = await note().catch((e) => void report({ kind: "retrying", job: "note the totals", why: String(e) }));
    if (!isClosed) timer = setTimeout(next, isNoted ? HOUR - (clock() % HOUR) : AGAIN_MS);
  }
  if (hourOf(clock()) > hourOf(saved.notes.at(-1)?.at)) await next();
  else timer = setTimeout(next, HOUR - (clock() % HOUR));

  return {
    stop: () => {
      isClosed = true;
      clearTimeout(timer);
    },
  };
}

const hourOf = (at = 0) => Math.floor(at / HOUR);
