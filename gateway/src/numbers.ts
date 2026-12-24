import { existsSync } from "node:fs";
import type { rpc, Transaction } from "@stellar/stellar-sdk";
import { load, save } from "./text.ts";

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

  static async open(file: string, stellar: rpc.Server, accounts: string[]) {
    const last: Record<string, bigint> = existsSync(file) ? load(file) : {};
    for (const account of accounts) {
      const used = BigInt((await stellar.getAccount(account)).sequenceNumber());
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
    if (number <= this.#last[tx.source]!) return;
    this.#last[tx.source] = number;
    save(this.#file, this.#last);
  }
}
