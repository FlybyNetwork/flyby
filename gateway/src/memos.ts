// Secrets that players put on Stellar as the session didn't take them: each is the memo of a payment to the operator.

import { createHash } from "node:crypto";
import { Address, Asset, nativeToScVal, type rpc, scValToNative } from "@stellar/stellar-sdk";
import { ledgerAfter } from "@flyby/sdk";
import { heardUpTo } from "./bridge.ts";

const AT_ONCE = 1000;
/** Reading begins a few ledgers after the oldest one a server has, as that one is soon forgotten. */
const SPARE = 10;
/** An operator can be handed to another account. Payments to the one before count too, as they may have been on their way. */
const OWNER_MS = 60_000;
/** Stellar's server takes so many in one filter. */
const MOST_OWNERS = 5;
/** What Stellar's server says, and `ledgerAfter`, of a time that it has forgotten. */
const isForgotten = (e: unknown) => /ledger range|between the oldest|no ledgers of that time/.test(String((e as { message?: string })?.message ?? e));

export class Memos {
  readonly #stellar;
  readonly #asset: string;
  readonly #owner: () => Promise<string>;
  #owners: string[];
  #asked = -Infinity;
  /** When a secret with this hash came to Stellar, each time. */
  readonly #found = new Map<string, { secret: Uint8Array; at: number[] }>();
  /** All between these two times was read, by Stellar's clock. */
  #from = Infinity;
  #upTo = 0;
  /** Stellar's server had forgotten what came before this time. */
  since = -Infinity;
  #cursor?: string;

  constructor(stellar: Pick<rpc.Server, "getEvents" | "getHealth" | "getLatestLedger" | "getLedgers">, passphrase: string, owner: () => Promise<string>, before: string[] = []) {
    this.#stellar = stellar;
    this.#asset = Asset.native().contractId(passphrase);
    this.#owner = owner;
    this.#owners = before;
  }

  /** Reads all that came between this time and now, or what Stellar's server still has of it: about a week. */
  async read(since: number, signal?: AbortSignal) {
    const now = performance.now();
    if (now - this.#asked > OWNER_MS) {
      const owner = await this.#owner();
      this.#asked = now;
      if (!this.#owners.includes(owner)) {
        this.#owners = [owner, ...this.#owners].slice(0, MOST_OWNERS);
        this.#from = Infinity;
      }
    }
    let isMore = true;
    const begin = async (sequence: number, from: number) => {
      this.#from = Infinity;
      this.#found.clear();
      isMore = await this.#page(sequence);
      this.#from = from;
    };
    try {
      if (since < this.#from || since > this.#upTo) await begin((await ledgerAfter(this.#stellar, since, undefined, signal)).sequence, since);
      while (isMore) isMore = await this.#page();
    } catch (e) {
      if (!isForgotten(e)) throw e;
      const startLedger = (await this.#stellar.getHealth()).oldestLedger + SPARE;
      const [first] = (await this.#stellar.getLedgers({ startLedger, pagination: { limit: 1 } })).ledgers;
      this.since = Number(first!.ledgerCloseTime) * 1000;
      await begin(startLedger, -Infinity);
      while (isMore) isMore = await this.#page();
    }
  }

  find = (hash: Uint8Array) => this.#found.get(Buffer.from(hash).toString("hex"));

  /** Whether there may be more. */
  async #page(startLedger?: number) {
    const how = startLedger === undefined ? { cursor: this.#cursor! } : { startLedger };
    const topics = this.#owners.map((owner) => [nativeToScVal("transfer", { type: "symbol" }).toXdr("base64"), "*", new Address(owner).toScVal().toXdr("base64"), "*"]);
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [this.#asset], topics }];
    const page = await this.#stellar.getEvents({ filters, limit: AT_ONCE, ...how });
    for (const { value, ledgerClosedAt } of page.events) {
      const memo = (scValToNative(value) as { to_muxed_id?: unknown } | undefined)?.to_muxed_id;
      if (!(memo instanceof Uint8Array) || memo.length !== 32) continue;
      const hash = createHash("sha256").update(memo).digest("hex");
      const one = this.#found.get(hash) ?? { secret: new Uint8Array(memo), at: [] };
      this.#found.set(hash, one);
      one.at.push(Date.parse(ledgerClosedAt));
    }
    this.#cursor = page.cursor;
    const isMore = heardUpTo(page.cursor) < page.latestLedger;
    if (!isMore) this.#upTo = Number(page.latestLedgerCloseTime) * 1000;
    return isMore;
  }
}
