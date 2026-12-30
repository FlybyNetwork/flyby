// Notes the totals of each market once an hour, for the page.

import { copyFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { engineAddress, type Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { type Board, BOARDS, type Count, countsOf, DAY, FILE, HOUR, type Income, LATE, type Note, readNotes, TESTED, trim } from "../src/income.ts";
import { oddsOf, PAIRS, playedOn } from "../src/market.ts";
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
  const tested: Income["tested"] = {};
  /** Also into a page that was built without them. */
  function publish() {
    for (const to of pages.filter(existsSync).map((folder) => join(folder, FILE))) attempt("publish the notes", () => {
      writeFileSync(`${to}.new`, JSON.stringify({ boards, notes, tested } satisfies Income));
      renameSync(`${to}.new`, to);
    });
  }
  // Or a page would keep those of another session if this start gets no answer.
  publish();

  const running = markets.map(({ name, app }) => ({ name, app: toBase58(app) }));
  async function count({ name, app }: { name: Board; app: string }): Promise<[Board, Count]> {
    const { value: { taps, staked, paid, held, owed, since } } = await Tapline.v0_1.totals.view({ client, address: engineAddress(app), args: undefined });
    return [name, { taps: String(taps), staked: String(staked), paid: String(paid), held: String(held), owed: String(owed), since: Number(since) * 1000, app }];
  }

  /** A market keeps its odds, so each is asked until it says them. */
  const known = new Set<Board>();
  const askOdds = () => Promise.all(running.filter(({ name }) => !known.has(name)).map(async ({ name, app }) => {
    const { value } = await Tapline.v0_1.config.view({ client, address: engineAddress(app), args: undefined });
    known.add(name);
    const odds = oddsOf(name, playedOn(PAIRS[name], value));
    if (odds) tested[app] = TESTED[odds][name];
  })).catch((e) => report({ kind: "retrying", job: "read the odds", why: String(e) }));

  /** Each market in the notes, as it was last noted. */
  function noted(notes: Note[]) {
    const all = new Map<string, { name: Board; app: string; last: Count }>();
    for (const note of notes) for (const name of BOARDS) for (const last of countsOf(note, name)) all.set(last.app, { name, app: last.app, last });
    return all;
  }

  /** Whether this hour needs no more: it has a note of every market. One that did not answer twice can wait, but not one that took another's place,
   * and not while a note still stands for midnight. */
  function isNoted() {
    const its = notes.filter(({ at }) => hourOf(at) === hourOf(clock()));
    return running.every(({ name, app }) => {
      const last = its.findLast(({ boards }) => boards[name])?.boards[name];
      return last ? last.app === app : its.length > 1 && clock() % DAY + AGAIN_MS > LATE;
    });
  }

  async function ask(all: { name: Board; app: string }[]) {
    const answers = await Promise.allSettled(all.map(count));
    answers.forEach((answer, i) => answer.status === "rejected" && report({ kind: "retrying", job: "note the totals", market: all[i]!.name, why: String(answer.reason) }));
    return answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
  }

  /** The last one before a stop is only made if it has something new, and has every market, as the page shows the newest. */
  async function note(isLast = false) {
    const [counted, old] = await Promise.all([ask(running), ask([...noted(notes).values()].filter((one) => !running.some(({ app }) => app === one.app)))]);
    const now = clock();
    // Those from a clock that was ahead make way: this one has their sums, which would count again once their time comes.
    const right = notes.filter(({ at }) => at <= now), known = noted(right);
    const answered = new Set([...counted, ...old].map(([, { app }]) => app));
    // Only one of those may know a market that is gone.
    for (const { name, app, last } of noted(notes).values()) if (!answered.has(app)) old.push([name, last]);
    const isNew = ([, one]: [Board, Count]) => (["taps", "staked", "paid"] as const).some((part) => one[part] !== known.get(one.app)?.last[part]);
    if (isLast ? counted.length < running.length || ![...counted, ...old].some(isNew) : !counted.length) return;
    const before: Note["before"] = {};
    for (const [name, one] of old.filter(isNew)) (before[name] ??= []).push(one);
    if (canSave && right.length < notes.length) {
      const aside = `${file}.${now}.ahead`;
      report({ kind: "warning", why: `The clock was ahead, and ${notes.length - right.length} notes from then make way for a new one. The file as it was is ${aside}` });
      attempt("keep the notes as they were", () => copyFileSync(file, aside));
    }
    notes = trim({ boards, notes: [...right, { at: now, boards: Object.fromEntries(counted), ...(Object.keys(before).length && { before }) }] });
    // If it can't now, the next one saves this one too.
    if (canSave) attempt("save the notes", () => save(file, { boards, notes } satisfies Income));
    publish();
  }

  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pause = () => (isNoted() && known.size === running.length ? HOUR - (clock() % HOUR) : AGAIN_MS);
  async function next() {
    if (known.size < running.length) await askOdds();
    await note().catch((e) => report({ kind: "retrying", job: "note the totals", why: String(e) }));
    if (!isClosed) timer = setTimeout(next, pause());
  }
  await askOdds();
  publish();
  // The page shows the newest note, which is without a market that opened after it.
  if (!isNoted() || (await ask(running.filter(({ name, app }) => notes.at(-1)?.boards[name]?.app !== app))).length) await next();
  else timer = setTimeout(next, pause());

  return {
    stop: async () => {
      isClosed = true;
      clearTimeout(timer);
      await note(true);
    },
  };
}

const hourOf = (at: number) => Math.floor(at / HOUR);
