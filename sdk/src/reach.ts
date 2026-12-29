/** The pause after the first question without an answer, the longest one, and what counts as gone for a while. */
const FIRST_MS = 10;
const MOST_MS = 1000;
const LONG_MS = 100;

/** Whether a session answers, for all on a page that ask it by themselves. While it doesn't, their questions wait and go out one at a time, ever
 * more seldom, down to about one a second. If that one gets no answer the others have failed with it, and any answer lets all of them go at once. */
export class Reach {
  /** Until the next question may go. None while the session answers. */
  #pause = 0;
  #next = 0;
  #timer?: ReturnType<typeof setTimeout>;
  readonly #waiting = new Set<{ go: () => void; fail: (e: unknown) => void }>();
  readonly #resting = new Set<() => void>();

  constructor() {
    globalThis.addEventListener?.("online", () => this.hurry());
  }

  /** Lets the next question go at once: somebody waits for it, or the network is back. */
  hurry() {
    this.#next = 0;
    this.#plan();
  }

  /** Asks at once, and learns from it. One that the asker called off says nothing. */
  async ask(question: () => Promise<Response>, signal?: AbortSignal | null) {
    try {
      const answer = await question();
      // What stands before a gateway answers for one that is gone.
      if (answer.status >= 500) this.#lost(new Error(`status ${answer.status}`));
      else this.#heard();
      return answer;
    } catch (e) {
      if (!signal?.aborted || signal.reason?.name === "TimeoutError") this.#lost(e);
      throw e;
    }
  }

  /** Waits until a question may go out. Fails if the session turned out to be still away. */
  async turn(signal?: AbortSignal | null) {
    if (!this.#pause || signal?.aborted) return;
    let end = () => {};
    await new Promise<void>((go, fail) => {
      const one = { go, fail };
      end = () => (this.#waiting.delete(one), go());
      signal?.addEventListener("abort", end);
      this.#waiting.add(one);
      this.#plan();
    }).finally(() => signal?.removeEventListener("abort", end));
  }

  /** A pause between two looks, which ends once a session answers that was gone for a while. */
  rest(ms: number) {
    return new Promise<void>((done) => {
      const end = () => (clearTimeout(timer), this.#resting.delete(end), done());
      const timer = setTimeout(end, ms);
      this.#resting.add(end);
    });
  }

  #heard() {
    const wasGone = this.#pause > LONG_MS;
    this.#pause = 0;
    for (const { go } of this.#take()) go();
    if (wasGone) for (const end of [...this.#resting]) end();
  }

  #lost(cause: unknown) {
    if (!this.#pause) [this.#pause, this.#next] = [FIRST_MS, performance.now() + FIRST_MS];
    // Never as it is: a call that waits would take it for its own being called off.
    const e = new Error("The session is out of reach", { cause });
    for (const { fail } of this.#take()) fail(e);
  }

  #take() {
    const all = [...this.#waiting];
    this.#waiting.clear();
    return all;
  }

  #plan() {
    clearTimeout(this.#timer);
    if (!this.#waiting.size) return;
    const wait = this.#next - performance.now();
    if (wait > 0) this.#timer = setTimeout(() => this.#sendOne(), wait);
    else this.#sendOne();
  }

  #sendOne() {
    const [first] = this.#waiting;
    if (!first) return;
    this.#pause = Math.min(MOST_MS, 2 * this.#pause);
    // Pages lose a session together, and must not all ask it at the same moment.
    this.#next = performance.now() + this.#pause * (0.5 + Math.random());
    this.#waiting.delete(first);
    first.go();
    this.#plan();
  }
}

const reaches = new Map<string, Reach>();
/** The same for all that this page or program opens there. */
export function reachOf(url: string) {
  const known = reaches.get(url) ?? new Reach();
  reaches.set(url, known);
  return known;
}
