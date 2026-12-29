// Notes the totals of each market once an hour, and warns if a pool lost more than a tenth in a day.

import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Flyby } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { type Board, type Count, FILE, HOUR, type Income, lossOf, type Note, trim } from "../src/income.ts";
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
/** Resolves once the first note is made, or could not be. */
export async function startIncome({ client }: Pick<Flyby, "client">, { file, markets, pages, report }: Options, clock = Date.now) {
  const attempt = <T>(job: string, what: () => T) => {
    try {
      return what();
    } catch (e) {
      report({ kind: "warning", why: `Could not ${job}: ${String(e)}` });
    }
  };
  const read = attempt("read the notes, so they start again", () => {
    const its = load<Partial<Income>>(file, () => ({ notes: [] })).notes;
    if (!Array.isArray(its)) throw new Error("no notes in it");
    return its;
  });
  if (!read) attempt("put the old notes aside", () => existsSync(file) && renameSync(file, `${file}.broken`));
  let notes: Note[] = read ?? [];
  /** Also into a page that was built without them. */
  function publish() {
    for (const to of pages.filter(existsSync).map((folder) => join(folder, FILE))) attempt("publish the notes", () => {
      writeFileSync(`${to}.new`, JSON.stringify({ notes } satisfies Income));
      renameSync(`${to}.new`, to);
    });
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
    const at = clock(), isAgain = hourOf(notes.at(-1)?.at) === hourOf(at);
    const boards: Note["boards"] = Object.fromEntries(counted), next = trim([...notes, { at, boards }]);
    const losses = counted.flatMap(([name, count]) => {
      const loss = lossOf(next, name);
      if (loss) count.isTold = true;
      return loss ? { name, ...loss } : [];
    });
    notes = next;
    for (const { name, since, lost, holds } of losses)
      report({ kind: "warning", market: name, why: `The pool lost $${lost.toFixed(2)} since ${new Date(since).toISOString().slice(0, 16).replace("T", " ")} UTC, and holds $${holds.toFixed(2)} now` });
    // If it can't now, the next one saves this one too.
    attempt("save the notes", () => save(file, { notes } satisfies Income));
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
  if (hourOf(clock()) > hourOf(notes.at(-1)?.at)) await next();
  else timer = setTimeout(next, HOUR - (clock() % HOUR));

  return {
    stop: () => {
      isClosed = true;
      clearTimeout(timer);
    },
  };
}

const hourOf = (at = 0) => Math.floor(at / HOUR);
