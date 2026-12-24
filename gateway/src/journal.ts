// Keeps the signature of every call, which the engine forgets, so that anyone can run
// the session's blocks again and see for themselves that each call was really made.

import { DatabaseSync } from "node:sqlite";
import { deserializeSignedTransaction, fromBase58, fromHex0x, hashTransaction, serializeTransaction } from "@thruputchain/client";

/** What the engine says of a block, and the calls in it, signed, as `0x…`. */
export interface Block {
  height: number;
  /** In nanoseconds. */
  time: string;
  txsHash: string;
  eventsHash: string;
  storageHash: string;
  calls: string[];
}

/** Blocks in one answer, and about how large it may grow. */
export const MOST_BLOCKS = 100;
const MOST_CHARACTERS = 4_000_000;

/** The engine will not run the call. Of others that failed it cannot be told. */
const REFUSED = /"admission":"(notAttempted|rejected)"/;

type Ask = [method: string, params: object];

export class Journal {
  readonly #db: DatabaseSync;
  readonly #node: string;

  constructor(file: string, node: string) {
    this.#node = node;
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS signature (
        call BLOB NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (call, signature)
      ) WITHOUT ROWID;
    `);
  }

  /** `fetch` for everything that sends calls to the engine. Keeps a call's signature first, so
   * that none can be in a block without it, and drops it if the engine refused the call. */
  fetch: typeof fetch = async (url, request) => {
    const row = signatureIn(request?.body);
    if (!row) return fetch(url, request);
    const { changes } = this.#db.prepare("INSERT OR IGNORE INTO signature VALUES (?, ?)").run(...row);
    const answer = await fetch(url, request);
    if (changes && REFUSED.test(await answer.clone().text())) {
      this.#db.prepare("DELETE FROM signature WHERE call = ? AND signature = ?").run(...row);
    }
    return answer;
  };

  /** The blocks from `from` on. Not the newest one, which a crash can still undo. */
  async blocks(from: number, count: number): Promise<Block[]> {
    const heights = Array.from({ length: Math.min(count, MOST_BLOCKS) + 1 }, (_, i) => String(from + i));
    const heads = await this.#ask(heights.map((blockHeight) => ["getBlockByHeight", { blockHeight }]));
    const made = heads.filter(Boolean).slice(0, -1);
    const lists = await this.#callsOf(made.map((head) => head.blockHeight));
    const blocks: Block[] = [];
    let size = 0;
    for (const [i, head] of made.entries()) {
      const calls = await this.#signed(lists[i]!);
      size += calls.reduce((sum, call) => sum + call.length, 0);
      if (blocks.length && size > MOST_CHARACTERS) break;
      const { blockHeight, blockTimepoint: time, txsHash, eventsHash, storageHash } = head;
      blocks.push({ height: Number(blockHeight), time, txsHash, eventsHash, storageHash, calls });
    }
    return blocks;
  }

  close() {
    this.#db.close();
  }

  async #callsOf(heights: string[]) {
    const calls: string[][] = heights.map(() => []);
    let pages = heights.map((blockHeight, i) => ({ i, params: { blockHeight, start: { order: "ascending" } } as object }));
    while (pages.length) {
      const found = await this.#ask(pages.map(({ params }) => ["getTransactionsByBlock", params]));
      pages = pages.flatMap(({ i }, at) => {
        const { transactions, nextCursor: cursor } = found[at];
        for (const { transactionHash } of transactions) calls[i]!.push(transactionHash);
        return cursor ? [{ i, params: { blockHeight: heights[i], cursor } }] : [];
      });
    }
    return calls;
  }

  async #signed(calls: string[]) {
    const inputs = await this.#ask(calls.map((transactionHash) => ["getTransactionInput", { transactionHash }]));
    const find = this.#db.prepare("SELECT signature FROM signature WHERE call = ?");
    return inputs.map(({ transactionXdr }, i) => {
      const signature = find.get(fromBase58(calls[i]!, 32))?.signature as Uint8Array | undefined;
      return signature ? transactionXdr + Buffer.from(signature).toString("hex") : transactionXdr;
    });
  }

  async #ask(calls: Ask[]): Promise<any[]> {
    if (!calls.length) return [];
    const body = calls.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }));
    const answer = await fetch(this.#node, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const results: any[] = [];
    for (const { id, result, error } of await answer.json() as any[]) {
      if (error) throw new Error(`The engine refused ${calls[id]?.[0]}: ${error.message}`);
      results[id] = result;
    }
    return results;
  }
}

/** Of a request that sends a call: the call's hash and its signature, which follows it. */
function signatureIn(body: unknown) {
  if (typeof body !== "string" || !body.includes('"sendTransaction"')) return;
  try {
    const { signedTransaction } = JSON.parse(body).params;
    const signed = fromHex0x(signedTransaction);
    const { tx } = deserializeSignedTransaction(signed);
    return [hashTransaction(tx), signed.slice(serializeTransaction(tx).length)] as const;
  } catch {
    // The engine will say what is wrong with it.
  }
}
