// Secrets that players put on Stellar as the session didn't take them: each is the memo of a payment to the operator.

import { createHash } from "node:crypto";
import { Address, Asset, nativeToScVal, type rpc, scValToNative } from "@stellar/stellar-sdk";
import { ledgerAfter } from "@flyby/sdk";
import { heardUpTo } from "./bridge.ts";

const AT_ONCE = 1000;
/** Reading begins a few ledgers after the oldest one a server has, as that one is soon forgotten. */
const SPARE = 10;
/** What Stellar's server says, and `ledgerAfter`, of a time that it has forgotten. */
const isForgotten = (e: unknown) => /ledger range|between the oldest|no ledgers of that time/.test(String((e as { message?: string })?.message ?? e));

export class Memos {
  readonly #stellar;
  readonly #filters: rpc.Api.EventFilter[];
  /** When a secret with this hash came to Stellar, each time. */
  readonly #found = new Map<string, { secret: Uint8Array; at: number[] }>();
  /** All between these two times was read. */
  #from = Infinity;
  #upTo = 0;
  #cursor?: string;

  constructor(stellar: Pick<rpc.Server, "getEvents" | "getHealth" | "getLatestLedger" | "getLedgers">, passphrase: string, operator: string) {
    this.#stellar = stellar;
    const topics = [[nativeToScVal("transfer", { type: "symbol" }).toXdr("base64"), "*", new Address(operator).toScVal().toXdr("base64"), "*"]];
    this.#filters = [{ type: "contract", contractIds: [Asset.native().contractId(passphrase)], topics }];
  }

  /** Reads all that came between this time and now, or what Stellar's server still has of it: about a week. */
  async read(since: number) {
    const now = Date.now();
    let isMore = true;
    const begin = async (sequence: number, from: number) => {
      this.#from = Infinity;
      this.#found.clear();
      isMore = await this.#page(sequence);
      this.#from = from;
    };
    try {
      if (since < this.#from || since > this.#upTo) await begin((await ledgerAfter(this.#stellar, since)).sequence, since);
      while (isMore) isMore = await this.#page();
    } catch (e) {
      if (!isForgotten(e)) throw e;
      await begin((await this.#stellar.getHealth()).oldestLedger + SPARE, -Infinity);
      while (isMore) isMore = await this.#page();
    }
    this.#upTo = now;
  }

  find = (hash: Uint8Array) => this.#found.get(Buffer.from(hash).toString("hex"));

  /** Whether there may be more. */
  async #page(startLedger?: number) {
    const how = startLedger === undefined ? { cursor: this.#cursor! } : { startLedger };
    const page = await this.#stellar.getEvents({ filters: this.#filters, limit: AT_ONCE, ...how });
    for (const { value, ledgerClosedAt } of page.events) {
      const memo = (scValToNative(value) as { to_muxed_id?: unknown } | undefined)?.to_muxed_id;
      if (!(memo instanceof Uint8Array) || memo.length !== 32) continue;
      const hash = createHash("sha256").update(memo).digest("hex");
      const one = this.#found.get(hash) ?? { secret: new Uint8Array(memo), at: [] };
      this.#found.set(hash, one);
      one.at.push(Date.parse(ledgerClosedAt));
    }
    this.#cursor = page.cursor;
    return heardUpTo(page.cursor) < page.latestLedger;
  }
}
