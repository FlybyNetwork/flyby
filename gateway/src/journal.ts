// Keeps the signature of every call, which the engine forgets, so that anyone can run
// the session's blocks again and see for themselves that each call was really made.

import { STATUS_CODES } from "node:http";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import {
  decodeDefaultWalletRequests, derivePubkeyAccountAddress, deserializeSignedTransaction, fromBase58, fromHex0x, hashTransaction, networkHash, pubkeyAccountPreimage,
  serializeTransaction, toBase58, transactionSignaturePreimage,
} from "@thruputchain/client";
import type { Row } from "./journal-writer.ts";
import { type Answer, post } from "./post.ts";
import { isSigned } from "./signature.ts";
import { isFailed, isTorn, whole } from "./whole.ts";
import { countFrom } from "./written.ts";
import { AuthClaimType, CryptographicScheme, type Invocation, sha256Hash } from "@thruputchain/protocol";

/** What the engine says of a block, and the calls in it, signed, as `0x…`. */
export interface Block {
  height: number;
  /** In nanoseconds. */
  time: string;
  txsHash: string;
  eventsHash: string;
  storageHash: string;
  calls: string[];
  /** Of a block too long for one answer: which call to ask for next. It comes alone. */
  more?: number;
}

/** Blocks in one answer, and about how large it may grow. */
export const MOST_BLOCKS = 100;
const MOST_CHARACTERS = 4_000_000;
/** Calls read at first, as each may be a megabyte. */
const FEW = 10;
/** Blocks and signatures dropped at once. */
const FORGOTTEN = 100;
const MORE = 40;

type Ask = [method: string, params: object];
type Found = { id: number; result?: any; error?: { message: string; data?: { kind?: string } } };

/** The engine takes 1000 requests at once, and some 10 MB. */
const MOST_ASKED = 500;
const MOST_ASKED_CHARACTERS = 2_000_000;

/** What was asked at once is more than it takes, or than it wants to answer. */
class TooMuch extends Error {}

/** Asks the engine all of it, in this order, and gives the answers in the same one. */
export async function askAll(node: string, calls: Ask[], timeoutMs?: number) {
  const answers: Found[] = [];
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
    const found = await answer.json() as Found[] | Found;
    if (!Array.isArray(found)) throw new TooMuch(`The engine takes none of it: ${found.error?.message}`);
    for (const one of found) answers[one.id] = one;
  }
  return answers;
}

const NO_ROOM = /is full|ENOSPC|EDQUOT/;
/** A file that took no signature for this long, and in so many goes, is taken for broken. */
const FAILS_MS = 60_000;
const FAILS = 10;

export class Journal {
  /** Calls given to the engine so far, from anyone. */
  sent = 0;
  /** Hears of each signed call before it is sent, and whether the operator's own programs send it. */
  heard?: (call: Signed, own: boolean) => void;
  readonly #db: DatabaseSync;
  readonly #node: string;
  readonly #writer: Worker;
  readonly #there: StatementSync;
  /** What comes while the disk is busy is written together, in the next go. */
  #waiting: Write[] = [];
  #writing: Write[] = [];
  #broken?: unknown;
  #isClosing = false;
  /** Since when each write failed, and not for want of room, and how many. */
  #failsSince?: number;
  #fails = 0;
  #network?: string;
  /** The newest block that it could give when somebody last asked for some. */
  newest = 0;
  /** How often it was written, as far as that is on the disk for certain. */
  written: number;

  /** `onBroken` hears of it once no signature can be kept any more, and so no call be sent, until the program starts again. `named` is what
   * the session's file has as `written`, which a journal that the operator made anew is far below. */
  constructor(file: string, node: string, onBroken?: (why: unknown) => void, named?: number) {
    this.#node = node;
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS signature (
        call BLOB NOT NULL, signature BLOB NOT NULL, PRIMARY KEY (call, signature)
      ) WITHOUT ROWID;
    `);
    this.written = countFrom(this.#db, named);
    this.#there = this.#db.prepare("SELECT 1 FROM signature WHERE call = ? AND signature = ?");
    this.#writer = new Worker(new URL("journal-writer.ts", import.meta.url), { workerData: file });
    // A call whose signature is not kept must not be sent, now or later.
    const gone = (e: unknown) => {
      if (!this.#broken && !this.#isClosing) onBroken?.(e);
      this.#broken ??= e;
      for (const { failed } of [...this.#writing.splice(0), ...this.#waiting.splice(0)]) failed(this.#broken);
    };
    this.#writer.on("message", (why: string) => {
      const error = why && new Error(`A signature could not be kept: ${why}`);
      if (!error) this.written++;
      for (const { done, failed } of this.#writing.splice(0)) error ? failed(error) : done();
      // A disk that is full can have room again, and a start would not make any.
      this.#failsSince = error && !NO_ROOM.test(why) ? this.#failsSince ?? performance.now() : undefined;
      this.#fails = this.#failsSince === undefined ? 0 : this.#fails + 1;
      if (this.#fails >= FAILS && performance.now() - this.#failsSince! >= FAILS_MS) return gone(error);
      this.#write();
    });
    this.#writer.on("error", gone);
    this.#writer.on("exit", () => gone(new Error("The journal is closed")));
    this.#writer.unref();
  }

  /** `fetch` for our own calls to the engine. Keeps a call's signature first, so that none can be in a
   * block without it. Never dropped: another copy of a call that was refused may have run.
   * Its answer has only what the client reads. A whole `Response` for each call fills the memory, and
   * everyone waits while it is cleared. */
  fetch: typeof fetch = async (url, request) => {
    const body = request?.body;
    if (typeof body !== "string") throw new Error("Only a request in text goes to the engine");
    const isCall = sends(body);
    if (isCall) {
      const signed = signedIn(body);
      if (!signed) throw new Error("A call whose signature cannot be read is not sent");
      await this.#keep(signed, true);
    }
    // A call is not sent again unasked: its wallet has to know that the first may have run.
    const ask = () => post(String(url), body, request!.signal ?? undefined, !isCall);
    const { status, text } = await (/"method":"simulate/.test(body) && !isCall ? whole(ask, (answer) => isTorn(answer.text), (answer) => isFailed(answer.text)) : ask());
    return { ok: status >= 200 && status < 300, status, statusText: STATUS_CODES[status] ?? "", json: async () => JSON.parse(text) } as Response;
  };

  /** Asks the engine for strangers. The council runs what is kept here, so a signature
   * the engine would not take must be neither kept nor passed on. */
  async askChecked(url: string, body: string, signal?: AbortSignal, heard?: (bytes: number) => void, own = false): Promise<Answer> {
    if (!sends(body)) return post(url, body, signal, true, undefined, heard);
    const signed = signedIn(body);
    // Not looked up first: a read of the file can wait for the disk, and everyone with it.
    if (!signed || !(await this.#isValid(signed))) {
      return { status: 200, text: JSON.stringify(refused(JSON.parse(body).id, "The call is not signed by the key of the account it is for")) };
    }
    await this.#keep(signed, own);
    // Asked again if its connection breaks: it is the same signed call, which runs once.
    return post(url, body, signal);
  }

  /** The cash-outs in a call, and its hash if the same call came before, as a client sends one again until it hears of it. */
  exits(params: unknown, ways: WaysOut) {
    const signed = signedIn(JSON.stringify({ method: "sendTransaction", params }));
    if (!signed) return { count: 0, isSigned: async () => false };
    return { count: signed.tx.contracts_to_deploy.length ? 0 : exitsIn(signed.tx.invocation, ways), before: this.#has(signed) ? toBase58(signed.hash) : undefined, isSigned: () => this.#isValid(signed) };
  }

  #keep(signed: Signed, own: boolean) {
    const { hash, signature } = signed;
    this.sent++;
    this.heard?.(signed, own);
    return this.#put({ hash, signature });
  }

  #put(row: Row) {
    return new Promise<void>((done, failed) => {
      if (this.#broken) return failed(this.#broken);
      this.#waiting.push({ row, done, failed });
      this.#write();
    });
  }

  #write() {
    if (this.#writing.length || !this.#waiting.length) return;
    this.#writing = this.#waiting;
    this.#waiting = [];
    this.#writer.postMessage(this.#writing.map(({ row }) => row));
  }

  #has({ hash, signature }: Signed) {
    return !!this.#there.get(hash, signature);
  }

  async #isValid({ tx, account, by, key }: Signed) {
    if (!same(tx.invocation.invoked_address, account)) return false;
    this.#network ??= (await this.#ask([["getNetworkInfo", {}]]))[0].networkHash as string;
    return isSigned(transactionSignaturePreimage(networkHash(sha256Hash(fromBase58(this.#network, 32))), tx), by, key);
  }

  /** The blocks from `from` on, the first from its call `call` on. Not the newest one, which a crash can still undo. */
  async blocks(from: number, count: number, call = 0, signal?: AbortSignal): Promise<Block[]> {
    const tip = Number((await this.#ask([["getChainTip", {}]]))[0].blockHeight);
    this.newest = Math.max(this.newest, tip - 1);
    const there = Math.max(0, Math.min(count, MOST_BLOCKS, tip - from));
    if (!there) return [];
    const heights = Array.from({ length: there + 1 }, (_, i) => String(from + i));
    const heads = await this.#ask(heights.map((blockHeight) => ["getBlockByHeight", { blockHeight }]));
    // One may be made while they are read, and be there after one that was not yet.
    const missing = heads.findIndex((head) => !head);
    const made = heads.slice(0, missing < 0 ? heads.length : missing).slice(0, -1);
    signal?.throwIfAborted();
    const lists = await this.#callsOf(made.map((head) => head.blockHeight));
    const blocks: Block[] = [];
    let size = 0;
    for (const [i, head] of made.entries()) {
      const calls: string[] = [];
      let next = i ? 0 : call;
      for (let some = FEW; next < lists[i]!.length && size <= MOST_CHARACTERS; some = size < MOST_CHARACTERS / 8 ? MORE : FEW) {
        signal?.throwIfAborted();
        const part = await this.#signed(lists[i]!.slice(next, next + some), head.blockHeight === "1");
        for (const call of part) {
          size += call.length;
          // One goes in any case, or its block could never be read.
          if (size > MOST_CHARACTERS && (blocks.length || calls.length)) break;
          calls.push(call);
          next++;
        }
      }
      const isWhole = next >= lists[i]!.length;
      if (blocks.length && !isWhole) break;
      const { blockHeight, blockTimepoint: time, txsHash, eventsHash, storageHash } = head;
      blocks.push({ height: Number(blockHeight), time, txsHash, eventsHash, storageHash, calls, ...(isWhole ? {} : { more: next }) });
      if (!isWhole) break;
    }
    return blocks;
  }

  /** Drops the signatures of the blocks from `from` up to and without `to`, which nobody is given any more. */
  async forget(from: number, to: number, signal?: AbortSignal) {
    for (let at = from; at < to; at += FORGOTTEN) {
      const heights = Array.from({ length: Math.min(FORGOTTEN, to - at) }, (_, i) => String(at + i));
      const calls = (await this.#callsOf(heights)).flat();
      for (let i = 0; i < calls.length || !i; i += FORGOTTEN) {
        await Promise.all(calls.slice(i, i + FORGOTTEN).map((call) => this.#put({ hash: fromBase58(call, 32) })));
        // Players' calls wait for the same disk and engine.
        await sleep(20, undefined, { signal });
      }
    }
  }

  async close() {
    this.#isClosing = true;
    await this.#writer.terminate();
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

/** By the method, as anything can be among what a question says. One of several is one too, which is then not sent, as nobody could keep its signature. */
function sends(body: unknown) {
  if (typeof body !== "string" || !body.includes('"sendTransaction"')) return false;
  const asked = JSON.parse(body);
  return (Array.isArray(asked) ? asked : [asked]).some((one) => one?.method === "sendTransaction");
}

type Signed = NonNullable<ReturnType<typeof signedIn>>;
type Write = { row: Row; done: () => void; failed: (why: unknown) => void };

const EXIT = FlybyToken.v0_1.exit.entrypoint;

/** The answer that tells a client for certain that its call was not taken. */
export const refused = (id: unknown, message: string) => ({
  jsonrpc: "2.0", id, error: { code: -32602, message, data: { kind: "invalidParams" } },
});

/** What players may still call while a session is full, by contract: each brings their money out. */
export type WaysOut = Map<string, Set<string>>;

/** The cash-outs of these tokens, and what the operator lists in `ways-out.json`: names of calls by contract, in base58. */
export function waysOut(tokens: string[], listed: Record<string, string[]>): WaysOut {
  const isCall = (name: unknown) => {
    try {
      return fromBase58(name as string, EXIT.length).length === EXIT.length;
    } catch {
      return false;
    }
  };
  if (!listed || !Object.values(listed).every((calls) => Array.isArray(calls) && calls.every(isCall))) {
    throw new Error("ways-out.json has a list of calls for each contract, by what `toBase58` makes of their entrypoints");
  }
  return new Map([...Object.entries(listed).map(([app, calls]) => [app, new Set(calls)] as const), ...tokens.map((token) => [token, new Set([toBase58(EXIT)])] as const)]);
}

/** How many of those this call to the engine makes, or none if it does anything else too. */
function exitsIn(root: Invocation, ways: WaysOut) {
  try {
    const { wrapper, requestedCalls: calls } = decodeDefaultWalletRequests(root)!;
    const isExit = (call: Invocation) => ways.get(toBase58(call.invoked_address))?.has(toBase58(call.entrypoint));
    return wrapper === "DefaultWallet.execute" && calls.every(isExit) ? calls.length : 0;
  } catch {
    return 0;
  }
}

const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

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
    if (!same(preimage.pubkey_hash, claim.pubkey_preimage.pubkey_hash)) return;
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
