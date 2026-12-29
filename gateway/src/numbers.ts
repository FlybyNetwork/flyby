import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { VALID_SECONDS } from "./stellar.ts";
import { load, save } from "./text.ts";

/** The folder may be all that knows who the deposits belong to, so neither tells anyone to give it up. */
const PAID = "An account that only this session uses, for cash-outs or commits, was used from outside this folder, so another copy of the folder runs, or ran since. Stop this one and go on with that copy, as this one would pay again whatever that one paid. Delete neither: they say what each user has";
const USED = (number: bigint) =>
  `The account of this session's owner was used from outside this folder. If another copy of the folder runs, or ran since, stop this one and go on with that copy, as both would pay the same cash-outs. If not, someone sent a transaction with the owner's key. Only then, start this one once with --take-over ${number}. Keep the folder in any case: it says what each user has`;

/** How long a server of Stellar's may be behind another. */
const LAG_MS = 15_000;

export interface Last {
  number: bigint;
  /** What was sent with it, as a try that was lost is made again. */
  hashes: string[];
  at: number;
}
type Server = Pick<rpc.Server, "getTransaction">;

/** Whether it was one of ours that used the number. Undefined if Stellar has forgotten, which it does after a day or more. */
export async function wasOurs({ hashes, at }: Last, server: Server) {
  let isForgotten = false;
  for (const hash of hashes) {
    const { status, oldestLedgerCloseTime } = await server.getTransaction(hash);
    if (status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return true;
    isForgotten ||= at / 1000 < Number(oldestLedgerCloseTime);
  }
  return isForgotten ? undefined : !hashes.length;
}

interface Owner {
  account: string;
  /** The number to go on from, though something else used the account: an operator who knows that no other copy runs gives it. */
  takeOver?: bigint;
}

/** The number of the last transaction Stellar has from each of these accounts, without those it does not have. No answer is an error. */
export async function numbersOf(server: Pick<rpc.Server, "getLedgerEntries">, accounts: string[]): Promise<Map<string, bigint>> {
  const keys = accounts.map((account) => xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() })));
  const { entries } = await server.getLedgerEntries(...keys);
  return new Map(entries.flatMap(({ val }) =>
    val.type === "account" ? [[StrKey.encodeEd25519PublicKey(val.account.accountId.ed25519.value), BigInt(val.account.seqNum)] as const] : []));
}

/** Whether an account's number says that it has sent something. The upper half is the ledger that it was made in. */
const hasSent = (number: bigint) => (number & 0xffff_ffffn) > 0n;

/** The number of the last transaction each of our accounts on Stellar may have sent, on disk
 * before it is sent. If Stellar knows a later one, this folder is an old copy: its engine
 * still holds tokens that were paid out since, and would pay them again. */
export class Numbers {
  readonly #file: string;
  readonly #last: Record<string, Last>;
  readonly #server: Server;
  readonly #owner: Owner;

  private constructor(file: string, last: Record<string, Last>, server: Server, owner: Owner) {
    this.#file = file;
    this.#last = last;
    this.#server = server;
    this.#owner = owner;
  }

  /** `accounts` and the last number that Stellar has seen from each. Only the owner's can be taken over: the other
   * one sends only cash-outs and the hub's rent, for which nobody else needs its key, so another copy may have paid. */
  static open(file: string, accounts: Map<string, bigint>, server: Server, owner: Owner) {
    const saved: Record<string, Last | bigint> = existsSync(file) ? load(file) : {};
    // The set-up writes only the owner's. After that all are here before they send anything, so another copy used one that is not.
    const isSetUp = Object.keys(saved).length > 1;
    if (isSetUp && [...accounts].some(([account, used]) => !(account in saved) && hasSent(used))) throw new Error(PAID);
    const last: Record<string, Last> = {};
    // Also those that are not in use this time.
    for (const [account, old] of Object.entries({ ...Object.fromEntries(accounts), ...saved })) {
      last[account] = typeof old === "bigint" ? { number: old, hashes: [], at: 0 } : old;
    }
    const seen = accounts.get(owner.account)!;
    if (seen === owner.takeOver && seen >= last[owner.account]!.number) last[owner.account] = { number: seen, hashes: [], at: 0 };
    const ahead = [...accounts].filter(([account, used]) => used > last[account]!.number);
    if (ahead.some(([account]) => account !== owner.account)) throw new Error(PAID);
    if (ahead[0]) throw new Error(USED(ahead[0][1]));
    save(file, last);
    return new Numbers(file, last, server, owner);
  }

  /** One more account, with the last number that Stellar has seen from it. */
  add(account: string, used: bigint) {
    const last = this.#last[account];
    if (last ? used > last.number : hasSent(used)) throw new Error(PAID);
    if (last) return;
    const next = { number: used, hashes: [], at: 0 };
    save(this.#file, { ...this.#last, [account]: next });
    this.#last[account] = next;
  }

  /** Waits until what was sent last from each of these has landed or no longer can, and returns the ledger of the last that did. Sent
   * again before that from another account, both would cost a fee. */
  async settled(accounts: string[], signal: AbortSignal) {
    const settle = async ({ hashes, at }: Last) => {
      const over = at + VALID_SECONDS * 1000;
      // Stellar's own clock says when it is over, and ours only if Stellar says nothing.
      for (; !signal.aborted && Date.now() < over + 30_000; await sleep(500, undefined, { signal }).catch(() => {})) {
        const found = await Promise.all(hashes.map((hash) => this.#server.getTransaction(hash).catch(() => undefined)));
        for (const one of found) if (one && one.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return one.ledger;
        if (found.every((one) => one && one.latestLedgerCloseTime * 1000 > over)) break;
      }
      return 0;
    };
    const sent = accounts.flatMap((account) => this.#last[account] ?? []);
    return Math.max(0, ...(await Promise.all(sent.map(settle))));
  }

  async sending(tx: Transaction) {
    const number = BigInt(tx.sequence);
    const before = this.#last[tx.source]!;
    if (number < before.number) return;
    // Nothing is sent past this, as the other copy may have paid what we are about to.
    if (number > before.number + 1n || (number > before.number && !(await this.#isOurs(before)))) {
      throw new Error(tx.source === this.#owner.account ? USED(number - 1n) : PAID);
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

  /** Whether nothing says that another copy used the number, at the same moment. */
  async #isOurs(last: Last) {
    for (const end = Date.now() + LAG_MS; ; await sleep(1000)) {
      if ((await wasOurs(last, this.#server)) !== false) return true;
      if (Date.now() > end) return false;
    }
  }
}
