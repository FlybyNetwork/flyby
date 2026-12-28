/** Lets one window at a time go on, as another one with the same key would play for the same player. */
export class Alone {
  #name: string;
  #release?: () => void;
  #freed?: Promise<unknown>;

  constructor(name: string) {
    this.#name = name;
  }

  /** Whether it is this one, which then has it until `free`. */
  async hold() {
    if (!navigator.locks || this.#release) return true;
    // The browser takes a moment to free what this page let go of.
    await this.#freed;
    return new Promise<boolean>((may) => (this.#freed = navigator.locks.request(this.#name, { ifAvailable: true }, (lock) => {
      may(Boolean(lock));
      return lock && new Promise<void>((done) => (this.#release = done));
    })));
  }

  free() {
    this.#release?.();
    this.#release = undefined;
  }
}
