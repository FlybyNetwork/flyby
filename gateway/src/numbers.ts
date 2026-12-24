import { existsSync } from "node:fs";
import type { Transaction } from "@stellar/stellar-sdk";
import { load, save } from "./text.ts";

const ELSEWHERE = "This session's accounts on Stellar are in use elsewhere: another copy of its folder is running. Stop one of them, or both would pay the same cash-outs";

/** The number of the last transaction each of our accounts on Stellar may have sent, on disk
 * before it is sent. If Stellar knows a later one, this folder is an old copy: its engine
 * still holds tokens that were paid out since, and would pay them again. */
export class Numbers {
  readonly #file: string;
  readonly #last: Record<string, bigint>;

  private constructor(file: string, last: Record<string, bigint>) {
    this.#file = file;
    this.#last = last;
  }

  /** `accounts` and the last number that Stellar has seen from each. */
  static open(file: string, accounts: Map<string, bigint>) {
    const last: Record<string, bigint> = existsSync(file) ? load(file) : {};
    for (const [account, used] of accounts) {
      last[account] ??= used;
      if (used > last[account]) {
        throw new Error(`Its accounts on Stellar were used since ${file} was written, so this folder is an older copy of the session. It would pay cash-outs again that were paid since. Use the newest folder, or start a new session`);
      }
    }
    save(file, last);
    return new Numbers(file, last);
  }

  sending(tx: Transaction) {
    const number = BigInt(tx.sequence);
    const last = this.#last[tx.source]!;
    if (number <= last) return;
    // Nothing is sent past this, as the other copy may have paid what we are about to.
    if (number > last + 1n) throw new Error(ELSEWHERE);
    // Known only once it is on disk, so that after a failed write the next try writes it.
    save(this.#file, { ...this.#last, [tx.source]: number });
    this.#last[tx.source] = number;
  }
}
