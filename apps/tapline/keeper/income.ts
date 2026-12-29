// Notes the totals of each market once an hour, for the page.

import { copyFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Flyby } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { type Board, BOARDS, type Count, FILE, HOUR, type Income, readNotes, trim } from "../src/income.ts";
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

/** Where the notes of a data folder are: beside it, as it is moved away when the contracts change, and the notes go on then. */
export const fileFor = (dir: string, port: string | number) => join(resolve(dir), "..", `income-${basename(resolve(dir))}-${port}.json`);

/** Resolves once the first note is made, or could not be. */
export async function startIncome({ client }: Pick<Flyby, "client">, { file, markets, pages, report }: Options, clock = Date.now) {
  const attempt = <T>(job: string, what: () => T) => {
    try {
      return what();
    } catch (e) {
      report({ kind: "warning", why: `Could not ${job}: ${String(e)}` });
    }
  };
  const raw = attempt("read the notes, so they start again", () => load<Partial<Income> | null>(file, () => ({ notes: [] })));
  const read = raw !== undefined ? attempt("read the notes, so they start again", () => readNotes(raw ?? {})) : undefined;
  // What can be counted goes on.
  if (!read || JSON.stringify(read) !== JSON.stringify(raw?.notes)) attempt("put the old notes aside", () => {
    if (!existsSync(file)) return;
    const aside = `${file}.${clock()}.broken`;
    copyFileSync(file, aside);
    save(file, { notes: read ?? [] });
    report({ kind: "warning", why: `Some notes can't be counted. The file as it was is ${aside}` });
  });
  let notes = read ?? [];
  const boards = BOARDS.filter((board) => markets.some(({ name }) => name === board) || notes.some((note) => note.boards[board]));
  /** Also into a page that was built without them. */
  function publish() {
    for (const to of pages.filter(existsSync).map((folder) => join(folder, FILE))) attempt("publish the notes", () => {
      writeFileSync(`${to}.new`, JSON.stringify({ boards, notes } satisfies Income));
      renameSync(`${to}.new`, to);
    });
  }
  // Or a page would keep those of another session if this start gets no answer.
  publish();

  async function count({ name, app }: Options["markets"][number]): Promise<[Board, Count]> {
    const { value: { taps, staked, paid, held, owed, since } } = await Tapline.v0_1.totals.view({ client, address: app, args: undefined });
    return [name, { taps: String(taps), staked: String(staked), paid: String(paid), held: String(held), owed: String(owed), since: Number(since) * 1000 }];
  }

  /** Whether this hour needs no more: it has a note of every market, or two. After that those that did not answer can wait. */
  function isNoted() {
    const its = notes.filter(({ at }) => hourOf(at) >= hourOf(clock()));
    return its.length > 1 || markets.every(({ name }) => its[0]?.boards[name]);
  }

  async function note() {
    const answers = await Promise.allSettled(markets.map(count));
    answers.forEach((answer, i) => answer.status === "rejected" && report({ kind: "retrying", job: "note the totals", market: markets[i]!.name, why: String(answer.reason) }));
    const counted = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
    if (!counted.length) return;
    notes = trim({ boards, notes: [...notes, { at: clock(), boards: Object.fromEntries(counted) }] });
    // If it can't now, the next one saves this one too.
    attempt("save the notes", () => save(file, { boards, notes } satisfies Income));
    publish();
  }

  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function next() {
    await note().catch((e) => report({ kind: "retrying", job: "note the totals", why: String(e) }));
    if (!isClosed) timer = setTimeout(next, isNoted() ? HOUR - (clock() % HOUR) : AGAIN_MS);
  }
  if (!isNoted()) await next();
  else timer = setTimeout(next, HOUR - (clock() % HOUR));

  return {
    stop: () => {
      isClosed = true;
      clearTimeout(timer);
    },
  };
}

const hourOf = (at: number) => Math.floor(at / HOUR);
