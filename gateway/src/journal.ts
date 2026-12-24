// Keeps the signature of every call, which the engine forgets, so that anyone can run
// the session's blocks again and see for themselves that each call was really made.

import { DatabaseSync } from "node:sqlite";
import { deserializeSignedTransaction, fromBase58, fromHex0x, hashTransaction, serializeTransaction, toBase58, toHex0x } from "@thruputchain/client";
import { verifySignTransactionResult } from "@thruputchain/client/provider";
import { AuthClaimType, CryptographicScheme } from "@thruputchain/protocol";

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

type Ask = [method: string, params: object];

export class Journal {
  readonly #db: DatabaseSync;
  readonly #node: string;
  #network?: string;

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

  /** `fetch` for our own calls. Keeps a call's signature first, so that none can be in a
   * block without it. Never dropped: another copy of a call that was refused may have run. */
  fetch: typeof fetch = async (url, request) => {
    const signed = signedIn(request?.body);
    if (signed) this.#keep(signed);
    return fetch(url, request);
  };

  /** `fetch` for calls of strangers. The council runs what is kept here, so a signature
   * the engine would not take must be neither kept nor passed on. */
  fetchChecked: typeof fetch = async (url, request) => {
    if (!sends(request?.body)) return fetch(url, request);
    const signed = signedIn(request?.body);
    if (!signed || !(this.#has(signed) || await this.#isValid(signed))) {
      const error = { code: -32602, message: "The call is not signed by the key of the account it is for" };
      return Response.json({ jsonrpc: "2.0", id: JSON.parse(request!.body as string).id, error });
    }
    this.#keep(signed);
    return fetch(url, request);
  };

  #keep({ hash, signature }: Signed) {
    this.#db.prepare("INSERT OR IGNORE INTO signature VALUES (?, ?)").run(hash, signature);
  }

  #has({ hash, signature }: Signed) {
    return !!this.#db.prepare("SELECT 1 FROM signature WHERE call = ? AND signature = ?").get(hash, signature);
  }

  async #isValid({ text, tx, hash, key, nonce }: Signed) {
    this.#network ??= (await this.#ask([["getNetworkInfo", {}]]))[0].networkHash as string;
    const account = { address: toBase58(tx.invocation.invoked_address), publicKey: key, nonce };
    try {
      await verifySignTransactionResult(
        { signedTransaction: text, hash: toBase58(hash) },
        toHex0x(serializeTransaction(tx)),
        account,
        this.#network,
      );
      return true;
    } catch {
      return false;
    }
  }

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

const sends = (body: unknown) => typeof body === "string" && body.includes('"sendTransaction"');

type Signed = NonNullable<ReturnType<typeof signedIn>>;

/** Of a request that sends a call: the call, and its signature, which follows it. */
function signedIn(body: unknown) {
  if (!sends(body)) return;
  try {
    const text = JSON.parse(body as string).params.signedTransaction;
    const signed = fromHex0x(text);
    const { tx, pubkey_claim_key: claimed } = deserializeSignedTransaction(signed);
    const claim = tx.auth_claim;
    if (claim.claim_type !== AuthClaimType.kPubkeySignature || claimed?.scheme !== CryptographicScheme.Ed25519) return;
    return {
      text,
      tx,
      hash: hashTransaction(tx),
      signature: signed.slice(serializeTransaction(tx).length),
      key: toBase58(claimed.ed25519),
      nonce: String(claim.pubkey_preimage.nonce),
    };
  } catch {
    return;
  }
}
