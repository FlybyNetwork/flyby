/** How long the way to the session's server and back takes, from the last few of the page's requests. */
export class Way {
  #took: number[] = [];

  /** A request goes out. Call what this returns once it was answered. */
  asked(from = performance.now()) {
    const before = this.#took;
    // Nothing is learned from one that was still out when the rest was forgotten.
    return (now = performance.now()) => void (this.#took === before && (this.#took = [...before.slice(-4), now - from]));
  }

  /** After a failure, or while nobody looks, the page may be in another network. */
  forget() {
    this.#took = [];
  }

  /** What to say beside a call that took `ms`. The first requests also open the line, so nothing until there were three. */
  text(ms: number) {
    const way = Math.round(Math.min(...this.#took));
    return this.#took.length < 3 || way >= Math.round(ms) ? "" : `The way to our server and back takes ${way} ms.`;
  }
}
