// Notes the totals of each market once an hour, for the page.

import { existsSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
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

/** Where the notes of a session are: beside the data folder, as that is moved away when the contracts change, and the notes go on then.
 * Another session has another port, and a file of its own. */
export const fileFor = (dir: string, port: string) => join(resolve(dir), "..", `income-${basename(resolve(dir))}-${port}.json`);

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
  /** Not over a file that is still the only one there is. */
  let canSave = true;
  // What can be counted goes on.
  if (existsSync(file) && (!read || JSON.stringify(read) !== JSON.stringify(raw?.notes))) {
    const aside = `${file}.${clock()}.broken`;
    canSave = !!attempt("put the old notes aside, so no new ones are saved until the next start", () => (renameSync(file, aside), true));
    if (canSave) {
      report({ kind: "warning", why: `Some notes can't be counted. The file as it was is ${aside}` });
      attempt("save the notes", () => save(file, { notes: read ?? [] }));
    }
  }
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
    return [name, { taps: String(taps), staked: String(staked), paid: String(paid), held: String(held), owed: String(owed), since: Number(since) * 1000, app: toBase58(app) }];
  }

  /** Whether this hour needs no more: it has a note of every market. One that did not answer twice can wait, but not one that took another's place. */
  function isNoted() {
    const its = notes.filter(({ at }) => hourOf(at) >= hourOf(clock()));
    return markets.every(({ name, app }) => {
      const last = its.findLast(({ boards }) => boards[name])?.boards[name];
      return last ? last.app === toBase58(app) : its.length > 1;
    });
  }

  async function note() {
    const answers = await Promise.allSettled(markets.map(count));
    answers.forEach((answer, i) => answer.status === "rejected" && report({ kind: "retrying", job: "note the totals", market: markets[i]!.name, why: String(answer.reason) }));
    const counted = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
    if (!counted.length) return;
    notes = trim({ boards, notes: [...notes, { at: clock(), boards: Object.fromEntries(counted) }] });
    // If it can't now, the next one saves this one too.
    if (canSave) attempt("save the notes", () => save(file, { boards, notes } satisfies Income));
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
