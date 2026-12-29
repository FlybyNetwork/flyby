// The line that a member keeps open to its session's gateway, which answers with what it has to ask. So a member needs
// no address, and its home router can stay shut.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type Keypair, StrKey } from "@stellar/stellar-sdk";
import { type CouncilReport, isCouncilReport } from "@flyby/sdk";
import { askedBy, hashOf, MEMBER, MOST_BODY, said, whatIsAsked } from "./council.ts";
import { load, save } from "./text.ts";
import { within } from "./within.ts";

/** How long a member's call is held while there is nothing to ask. Its block is as old as that at most. */
const HOLD_MS = 500;
/** One that was not heard for this long is away. */
const AWAY_MS = 10_000;
const MOST_SAID = 20_000;
const MOST_TOLD = 2_000_000;

interface Question { header: string; body: string }
interface Answer { hash: string; signature?: string; error?: string }
/** `said` is the member's `Report` with its place on the line, and `by` its key's name under that. */
export interface Call { said: string; by: string; have: string[]; answers: Answer[] }
/** More than a session ever asks at once. */
const MOST_ASKED = 20;
/** What the page of a session shows of a member, for anyone to check with its key. */
interface Told { said: string; by: string; at: number }

/** Only a page and the alarm go by it, so a session starts without it, or with one that is damaged. */
function toldIn(file: string) {
  try {
    return (Object.entries(load(file)) as [string, Told][]).filter(([, { said }]) => isCouncilReport(JSON.parse(said)));
  } catch {
    return [];
  }
}

export type Line = ReturnType<typeof openLine>;

/** The gateway's end. What each member said last is kept in `file`, as one that is away can't say who it is. */
export function openLine(file?: string) {
  /** A call from before the gateway started again, or one sent again by somebody who read it, counts for nothing. */
  const start = randomUUID();
  const told = new Map<string, Told>(file ? toldIn(file) : []);
  const lines = new Map<string, { n: number; at: number; asked: Map<string, { question: Question; done: (answer: Answer) => void }>; wake: () => void }>();
  const of = (key: string) => {
    const line = lines.get(key) ?? { n: 0, at: -Infinity, asked: new Map(), wake: () => {} };
    lines.set(key, line);
    return line;
  };
  const isOn = (key: string) => performance.now() < of(key).at + AWAY_MS;
  const last = (key: string): CouncilReport | undefined => {
    const known = told.get(key);
    return known && JSON.parse(known.said);
  };
  return {
    isOn,
    last,
    /** What it says of itself now. */
    report: (key: string) => (isOn(key) ? last(key) : undefined),
    /** Answers a call of one of these `keys`, or nobody else's. */
    async take({ said, by, have, answers }: Call, keys: string[], signal: AbortSignal) {
      const good = [said, by].every((text) => typeof text === "string" && text.length <= MOST_SAID) && Array.isArray(have) && Array.isArray(answers);
      if (!good) return;
      let key: string | undefined;
      for (const one of keys) if (await whatIsAsked(by, StrKey.decodeEd25519PublicKey(one)) === hashOf(said)) key = one;
      if (!key) return;
      const report = JSON.parse(said);
      if (!isCouncilReport(report)) return;
      const line = of(key);
      const { start: its, n } = report as CouncilReport & { start?: string; n: number };
      if (its !== start || !(n > line.n)) return { start, n: line.n };
      line.n = n;
      line.at = performance.now();
      told.set(key, { said, by, at: Date.now() });
      for (const answer of answers) line.asked.get(answer?.hash)?.done(answer);
      const open = () => {
        let size = 0;
        return [...line.asked].filter(([hash]) => !have.includes(hash)).map(([, { question }]) => question)
          // A member reads only so much at once. The next call, which comes at once, gets the rest.
          .filter(({ body }) => (size += body.length) <= MOST_BODY || size === body.length);
      };
      // One call is held at a time: a newer one ends the wait of the one before.
      line.wake();
      if (!open().length) await within(signal, HOLD_MS, (over) => new Promise<void>((done) => {
        line.wake = done;
        over.addEventListener("abort", () => done(), { once: true });
      }));
      return { start, ask: open() };
    },
    /** Its answer, whenever that comes, until `signal`. */
    ask(key: string, header: string, body: string, signal: AbortSignal) {
      if (!isOn(key)) throw new Error("is away");
      const line = of(key);
      const hash = hashOf(body);
      return new Promise<Answer>((done, failed) => {
        const mine = { question: { header, body }, done: (answer: Answer) => (end(), done(answer)) };
        const stop = () => (end(), failed(signal.reason));
        const end = () => {
          signal.removeEventListener("abort", stop);
          if (line.asked.get(hash) === mine) line.asked.delete(hash);
        };
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop);
        line.asked.set(hash, mine);
        line.wake();
      });
    },
    /** For everybody: what each of these said last, and how many seconds ago the gateway heard it. */
    shown: (keys: string[]) => keys.map((key) => {
      const { said, by, at } = told.get(key) ?? {};
      return { key, said, by, on: isOn(key), ...(at && { ago: Math.max(0, Math.round((Date.now() - at) / 1000)) }) };
    }),
    keep: () => void (file && save(file, Object.fromEntries(told))),
  };
}

/** The member's end: says how it is, and brings what it is asked to `answer`, until `signal`. `tell` hears of the line itself. */
export async function keepLine(options: {
  session: string;
  signer: Keypair;
  report: () => CouncilReport;
  answer: (header: string, body: string) => Promise<string>;
  tell: (how: "on" | "unknown" | "away", why?: string) => void;
  signal: AbortSignal;
}) {
  const { session, signer, signal, tell } = options;
  let [start, n] = ["", 0];
  const doing = new Set<string>();
  let answers: Answer[] = [];
  let ready = new AbortController();
  signal.addEventListener("abort", () => ready.abort());
  const work = async ({ header, body }: Question) => {
    const hash = hashOf(body);
    if (doing.has(hash)) return;
    doing.add(hash);
    const answer = await options.answer(header, body).then((signature) => ({ signature }), (e) => ({ error: e instanceof Error ? e.message : String(e) }));
    doing.delete(hash);
    answers.push({ hash, ...answer });
    // The call that is held now is given up for one that brings this.
    ready.abort();
  };
  let failed = 0;
  /** One failed call is nothing to tell while the next may work. */
  const away = async (why: string) => {
    if (++failed === 5) tell("away", why);
    await sleep(1000, undefined, { signal }).catch(() => {});
  };
  for (let refused = 0; !signal.aborted; ) {
    const said_ = JSON.stringify({ ...options.report(), start, n: ++n });
    const bring = answers;
    const query = `?n=${n}`;
    const call: Call = { said: said_, by: askedBy(signer, said_), have: [...doing, ...bring.map(({ hash }) => hash)], answers: bring };
    const mine = ready = new AbortController();
    try {
      const { status, heard } = await within(mine.signal, 10_000, async (signal) => {
        const response = await fetch(new URL(`council${query}`, session), { method: "POST", headers: { "content-type": "application/json", [MEMBER]: askedBy(signer, query) }, body: JSON.stringify(call), signal });
        return { status: response.status, heard: response.ok ? await said(response, MOST_TOLD) as { start: string; n?: number; ask?: Question[] } : undefined };
      });
      if (!heard) {
        if (status !== 403) await away(`it answers ${status}`);
        else {
          tell("unknown");
          await sleep(5000, undefined, { signal });
        }
        continue;
      }
      failed = 0;
      if (Array.isArray(heard.ask)) {
        refused = 0;
        answers = answers.filter((one) => !bring.includes(one));
        tell("on");
        // Whatever a gateway sends, it must not end the member.
        for (const question of heard.ask.slice(0, MOST_ASKED)) {
          if (typeof question?.header === "string" && typeof question.body === "string") void work(question);
        }
      } else {
        // The first call after either side started again. More of them in a row mean that another one uses this key.
        [start, n] = [heard.start, Math.max(n, Number.isSafeInteger(heard.n) ? heard.n! : 0)];
        if (++refused > 1) await sleep(1000, undefined, { signal });
      }
    } catch (e) {
      if (signal.aborted) return;
      if (mine.signal.aborted) continue;
      await away(e instanceof Error ? String((e.cause as Error)?.message || e.message) : String(e));
    }
  }
}
