import { load, save } from "../../saved.ts";

/** The budgets that a program found and that weren't over, in a file. A session keeps its blocks only for some time, so after a restart
 * the one with their first money may be gone. Without the file, or if it can't be read or written, the program goes on all the same. */
export class Open {
  #ids = new Set<bigint>();
  #file: string;
  #trouble: (e: unknown) => void;

  constructor(file: string, trouble: (e: unknown) => void) {
    [this.#file, this.#trouble] = [file, trouble];
    try {
      this.#ids = new Set(load<string[]>(file, () => []).map(BigInt));
    } catch (e) {
      trouble(new Error(`Can't read ${file}, so older budgets may not be found`, { cause: e }));
    }
  }

  get ids(): bigint[] {
    return [...this.#ids];
  }

  add(id: bigint) {
    if (!this.#ids.has(id)) this.#keep(this.#ids.add(id));
  }

  /** One that only ran dry stays: its owner can still add to it, also while the program is off. */
  done(id: bigint, why: string) {
    if (why !== "NotEnough" && this.#ids.delete(id)) this.#keep(this.#ids);
  }

  #keep(ids: Set<bigint>) {
    try {
      save(this.#file, [...ids].map(String));
    } catch (e) {
      this.#trouble(new Error(`Can't write ${this.#file}, so after a restart a budget may not be found`, { cause: e }));
    }
  }
}
