/** The pause after the first question without an answer, the longest one, and what counts as gone for a while. */
const FIRST_MS = 10;
const MOST_MS = 1000;
const LONG_MS = 100;
/** The gateway waits for the engine no longer than this either. */
export const ANSWER_MS = 10_000;

/** Whether a session answers, for the loops of a page. Every question goes out at once and tells here how it went. While the session doesn't
 * answer, the loops wait, and one question for all of them goes out ever more seldom, down to about once a second, or less while others are still out. */
export class Reach {
  /** How often the session came back after it was gone for a while. */
  returns = 0;
  /** Until it's asked again. None while the session answers. */
  #pause = 0;
  #next = 0;
  readonly #url: string;
  #timer?: ReturnType<typeof setTimeout>;
  readonly #waiting = new Set<() => void>();
  readonly #resting = new Set<() => void>();
  /** How many of its questions are out, and when the last one went. */
  #looks = 0;
  #looked = -Infinity;

  constructor(url: string) {
    this.#url = url;
    globalThis.addEventListener?.("online", () => {
      this.#next = 0;
      this.#looked = -Infinity;
      this.#plan();
    });
  }

  /** Asks at once, and learns from it. One that the asker called off says nothing. */
  async ask(question: () => Promise<Response>, signal?: AbortSignal | null) {
    try {
      const answer = await question();
      // A proxy says so of a gateway that is gone, and a gateway of its engine. Any other refusal is an answer.
      if (answer.status === 502 || answer.status === 504 || answer.status >= 520) this.lost();
      else this.#heard();
      return answer;
    } catch (e) {
      if (!signal?.aborted || signal.reason?.name === "TimeoutError") this.lost();
      throw e;
    }
  }

  /** Whether the last question had no answer. */
  get isGone() {
    return this.#pause > 0;
  }

  /** For a loop, before it asks. Takes no time while the session answers. Otherwise it waits up to a second for it, and then throws. */
  async turn(signal?: AbortSignal) {
    if (this.isGone) await this.#within(this.#waiting, MOST_MS, signal, () => this.#plan());
    if (this.isGone) throw new Error("The session doesn't answer");
  }

  /** A pause between two looks, which ends once a session answers that was gone for a while. */
  async rest(ms: number, signal?: AbortSignal) {
    await this.#within(this.#resting, ms, signal);
  }

  /** Waits among `these` until it is let go or called off, `ms` at most. */
  async #within(these: Set<() => void>, ms: number, signal?: AbortSignal, begin = () => {}) {
    if (signal?.aborted) return;
    let end = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((done) => {
      end = done;
      these.add(end);
      signal?.addEventListener("abort", end);
      timer = setTimeout(end, ms);
      begin();
    });
    clearTimeout(timer);
    these.delete(end);
    signal?.removeEventListener("abort", end);
  }

  #heard() {
    const wasGone = this.#pause > LONG_MS;
    this.#pause = 0;
    for (const go of this.#waiting) go();
    if (!wasGone) return;
    this.returns++;
    for (const end of this.#resting) end();
  }

  /** A question or a line had no answer for too long. */
  lost() {
    if (!this.#pause) [this.#pause, this.#next] = [FIRST_MS, performance.now() + FIRST_MS];
  }

  #plan() {
    clearTimeout(this.#timer);
    // A browser may open only six lines to a gateway, and a press needs one too. So three are out at most, each for as long as an answer may take.
    const wait = Math.max(this.#next, this.#looks ? this.#looked + ANSWER_MS / 3 : 0) - performance.now();
    if (!this.#waiting.size) return;
    if (wait > 0) this.#timer = setTimeout(() => this.#look(), wait);
    else this.#look();
  }

  #look() {
    if (!this.#waiting.size) return;
    this.#pause = Math.min(MOST_MS, 2 * this.#pause);
    // Pages lose a session together, and must not all ask it at the same moment.
    this.#next = performance.now() + this.#pause * (0.5 + Math.random());
    this.#looks++;
    this.#looked = performance.now();
    const signal = AbortSignal.timeout(ANSWER_MS);
    this.ask(() => fetch(`${this.#url}/status`, { signal }), signal).catch(() => {}).finally(() => {
      this.#looks--;
      this.#plan();
    });
    this.#plan();
  }
}

const reaches = new Map<string, Reach>();
/** The same for all that this page or program opens there. */
export function reachOf(url: string) {
  const known = reaches.get(url) ?? new Reach(url);
  reaches.set(url, known);
  return known;
}
