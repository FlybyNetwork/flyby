/** How long a request takes to a session's server and back, so that a call's time can be told apart: the way there, and the session. */
export class Distance {
  readonly #took: number[] = [];

  /** One request went there and back in so many ms, without a call for the session. The first ones also open the line. */
  heard(ms: number) {
    this.#took.push(ms);
    if (this.#took.length > 10) this.#took.shift();
  }

  /** A request failed: what was measured before may be of another network. */
  lost() {
    this.#took.length = 0;
  }

  /** Asks for the session's status, three times at first. */
  async measure(url: string) {
    try {
      do {
        const from = performance.now();
        const answer = await fetch(`${url}/status`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
        if (!answer.ok) throw new Error(String(answer.status));
        this.heard(performance.now() - from);
      } while (this.#took.length < 3);
    } catch {
      this.lost();
    }
  }

  /** What a call of so many ms was made of. The quickest request counts as the way, so all that was slower than it is the session's. */
  split(ms: number) {
    const way = Math.round(Math.min(...this.#took)), all = Math.round(ms);
    return this.#took.length < 3 || way >= all ? undefined : `${way} ms to our server and back, ${all - way} ms on the session`;
  }
}
