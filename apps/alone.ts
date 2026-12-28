/** Lets one window at a time go on, as another one with the same key would play for the same player. */
export class Alone {
  #name: string;
  /** What `hold` came to, or will. None once it was let go of, also while the browser had yet to answer. */
  #has?: Promise<boolean>;
  #release?: () => void;
  #freed: Promise<unknown> = Promise.resolve();

  constructor(name: string) {
    this.#name = name;
  }

  /** Whether it is this one, which then has it until `free`. */
  async hold() {
    if (!navigator.locks) return true;
    return (this.#has ??= this.#ask());
  }

  #ask() {
    const has: Promise<boolean> = new Promise((may) => {
      // The browser takes a moment to free what this page let go of.
      this.#freed = this.#freed.then(() => navigator.locks.request(this.#name, { ifAvailable: true }, (lock) => {
        const isWanted = this.#has === has;
        may(isWanted && !!lock);
        if (!isWanted) return;
        if (lock) return new Promise<void>((done) => (this.#release = done));
        this.#has = undefined;
      }));
    });
    return has;
  }

  free() {
    this.#has = undefined;
    this.#release?.();
    this.#release = undefined;
  }
}
