// Keeps the signature of every call, which the engine forgets, so that anyone can run
// the session's blocks again and see for themselves that each call was really made.

import { DatabaseSync } from "node:sqlite";
import {
  derivePubkeyAccountAddress, deserializeSignedTransaction, fromBase58, fromHex0x, hashTransaction, networkHash, pubkeyAccountPreimage,
  serializeTransaction, toBase58, transactionSignaturePreimage,
} from "@thruputchain/client";
import { isSigned } from "./signature.ts";
import { AuthClaimType, CryptographicScheme, sha256Hash } from "@thruputchain/protocol";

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
type Answer = { id: number; result?: any; error?: { message: string } };

/** The engine takes 1000 requests at once, and some 10 MB. */
const MOST_ASKED = 500;
const MOST_ASKED_CHARACTERS = 2_000_000;

/** What was asked at once is more than it takes, or than it wants to answer. */
class TooMuch extends Error {}

/** Asks the engine all of it, in this order, and gives the answers in the same one. */
export async function askAll(node: string, calls: Ask[], timeoutMs?: number) {
  const answers: Answer[] = [];
  const bodies = calls.map(([method, params], id) => JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  for (let from = 0, to; from < bodies.length; from = to) {
    let size = 0;
    for (to = from; to < bodies.length && to - from < MOST_ASKED; to++) {
      size += bodies[to]!.length;
      if (to > from && size > MOST_ASKED_CHARACTERS) break;
    }
    const answer = await fetch(node, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: `[${bodies.slice(from, to).join()}]`,
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    const found = await answer.json() as Answer[] | Answer;
    if (!Array.isArray(found)) throw new TooMuch(`The engine takes none of it: ${found.error?.message}`);
    for (const one of found) answers[one.id] = one;
  }
  return answers;
}

export class Journal {
  readonly #db: DatabaseSync;
  readonly #node: string;
  #network?: string;

  constructor(file: string, node: string) {
    this.#node = node;
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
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

  async #isValid({ tx, account, by, key }: Signed) {
    if (toBase58(tx.invocation.invoked_address) !== toBase58(account)) return false;
    this.#network ??= (await this.#ask([["getNetworkInfo", {}]]))[0].networkHash as string;
    return isSigned(transactionSignaturePreimage(networkHash(sha256Hash(fromBase58(this.#network, 32))), tx), by, key);
  }

  /** The blocks from `from` on. Not the newest one, which a crash can still undo. */
  async blocks(from: number, count: number): Promise<Block[]> {
    const tip = Number((await this.#ask([["getChainTip", {}]]))[0].blockHeight);
    const there = Math.max(0, Math.min(count, MOST_BLOCKS, tip - from));
    if (!there) return [];
    const heights = Array.from({ length: there + 1 }, (_, i) => String(from + i));
    const heads = await this.#ask(heights.map((blockHeight) => ["getBlockByHeight", { blockHeight }]));
    // One may be made while they are read, and be there after one that was not yet.
    const missing = heads.findIndex((head) => !head);
    const made = heads.slice(0, missing < 0 ? heads.length : missing).slice(0, -1);
    const lists = await this.#callsOf(made.map((head) => head.blockHeight));
    const blocks: Block[] = [];
    let size = 0;
    for (const [i, head] of made.entries()) {
      const calls = await this.#signed(lists[i]!, head.blockHeight === "1");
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

  async #signed(calls: string[], unsigned: boolean) {
    const inputs = await this.#ask(calls.map((transactionHash) => ["getTransactionInput", { transactionHash }]));
    const find = this.#db.prepare("SELECT signature FROM signature WHERE call = ?");
    return inputs.map(({ transactionXdr }, i) => {
      const signature = find.get(fromBase58(calls[i]!, 32))?.signature as Uint8Array | undefined;
      // Only the engine's first block has a call that nobody signed.
      if (!signature && !unsigned) throw new Error(`The signature of ${calls[i]} is lost`);
      return signature ? transactionXdr + Buffer.from(signature).toString("hex") : transactionXdr;
    });
  }

  async #ask(calls: Ask[]): Promise<any[]> {
    try {
      const answers = await askAll(this.#node, calls, 10_000);
      return answers.map(({ result, error }, i) => {
        if (error) throw new Error(`The engine refused ${calls[i]?.[0]}: ${error.message}`);
        return result;
      });
    } catch (e) {
      // Only the engine knows how long its answers are.
      if (!(e instanceof TooMuch) || calls.length < 2) throw e;
      const half = Math.ceil(calls.length / 2);
      return [...await this.#ask(calls.slice(0, half)), ...await this.#ask(calls.slice(half))];
    }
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
    const { tx, signatures, pubkey_claim_key: claimed } = deserializeSignedTransaction(signed);
    const [by, ...more] = signatures;
    const claim = tx.auth_claim;
    if (claim.claim_type !== AuthClaimType.kPubkeySignature || claimed?.scheme !== CryptographicScheme.Ed25519) return;
    if (by?.signature.scheme !== CryptographicScheme.Ed25519 || by.public_key_id !== 0n || more.length) return;
    const preimage = pubkeyAccountPreimage(claimed, claim.pubkey_preimage.nonce);
    if (toBase58(preimage.pubkey_hash) !== toBase58(claim.pubkey_preimage.pubkey_hash)) return;
    return {
      tx,
      account: derivePubkeyAccountAddress(preimage),
      by: by.signature.ed25519,
      hash: hashTransaction(tx),
      signature: signed.slice(serializeTransaction(tx).length),
      key: claimed.ed25519,
    };
  } catch {
    return;
  }
}
