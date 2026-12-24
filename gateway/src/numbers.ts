import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { rpc, type Transaction } from "@stellar/stellar-sdk";
import { load, save } from "./text.ts";

const ELSEWHERE = "This session's accounts on Stellar are in use elsewhere: another copy of its folder is running. Stop one of them, or both would pay the same cash-outs";

/** How long a server of Stellar's may be behind another. */
const LAG_MS = 15_000;

interface Last {
  number: bigint;
  /** What was sent with it, as a try that was lost is made again. */
  hashes: string[];
  at: number;
}
type Server = Pick<rpc.Server, "getTransaction">;

/** The number of the last transaction each of our accounts on Stellar may have sent, on disk
 * before it is sent. If Stellar knows a later one, this folder is an old copy: its engine
 * still holds tokens that were paid out since, and would pay them again. */
export class Numbers {
  readonly #file: string;
  readonly #last: Record<string, Last>;
  readonly #server: Server;

  private constructor(file: string, last: Record<string, Last>, server: Server) {
    this.#file = file;
    this.#last = last;
    this.#server = server;
  }

  /** `accounts` and the last number that Stellar has seen from each. */
  static open(file: string, accounts: Map<string, bigint>, server: Server) {
    const saved: Record<string, Last | bigint> = existsSync(file) ? load(file) : {};
    const last: Record<string, Last> = {};
    for (const [account, used] of accounts) {
      const old = saved[account] ?? used;
      last[account] = typeof old === "bigint" ? { number: old, hashes: [], at: 0 } : old;
      if (used > last[account].number) {
        throw new Error(`Its accounts on Stellar were used since ${file} was written, so this folder is an older copy of the session. It would pay cash-outs again that were paid since. Use the newest folder, or start a new session`);
      }
    }
    save(file, last);
    return new Numbers(file, last, server);
  }

  async sending(tx: Transaction) {
    const number = BigInt(tx.sequence);
    const before = this.#last[tx.source]!;
    if (number < before.number) return;
    // Nothing is sent past this, as the other copy may have paid what we are about to.
    if (number > before.number + 1n) throw new Error(ELSEWHERE);
    if (number > before.number && !(await this.#isOurs(before))) {
      throw new Error(`Stellar does not know what we sent last, though its number was used. ${ELSEWHERE}`);
    }
    // Another of ours may have taken the number meanwhile.
    const now = this.#last[tx.source]!;
    const same = now.number === number ? now.hashes : [];
    if (now.number > number) return;
    const next = { number, hashes: [...same, Buffer.from(tx.hash()).toString("hex")], at: Date.now() };
    // Known only once it is on disk, so that after a failed write the next try writes it.
    save(this.#file, { ...this.#last, [tx.source]: next });
    this.#last[tx.source] = next;
  }

  /** Whether it was one of ours that used the number, and not another copy at the same moment. */
  async #isOurs({ hashes, at }: Last) {
    if (!hashes.length) return true;
    for (const end = Date.now() + LAG_MS; ; await sleep(1000)) {
      for (const hash of hashes) {
        const { status, oldestLedgerCloseTime } = await this.#server.getTransaction(hash);
        // Stellar forgets, after a day or more.
        if (status !== rpc.Api.GetTransactionStatus.NOT_FOUND || at / 1000 < Number(oldestLedgerCloseTime)) return true;
      }
      if (Date.now() > end) return false;
    }
  }
}
