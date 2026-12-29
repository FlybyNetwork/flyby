import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { type Clock, realClock } from "./clock.ts";
import { VALID_SECONDS } from "./stellar.ts";
import { load, save } from "./text.ts";

/** The folder may be all that knows who the deposits belong to, so neither tells anyone to give it up. */
const PAID = "An account that only this session uses, for cash-outs or commits, was used from outside this folder, so another copy of the folder runs, or ran since. Stop this one and go on with that copy, as this one would pay again whatever that one paid. Delete neither: they say what each user has";
const USED = (number: bigint) =>
  `The account of this session's owner was used from outside this folder. If another copy of the folder runs, or ran since, stop this one and go on with that copy, as both would pay the same cash-outs. If not, someone sent a transaction with the owner's key. Only then, start this one once with --take-over ${number}. Keep the folder in any case: it says what each user has`;

const MISSING = (file: string) =>
  `${file} is missing, though the accounts that it is about have sent commits. If this folder was moved, bring that file along. If it never had one, another copy of the folder has gone on since. Then stop this one and go on with that copy, as this one would pay again whatever that one paid. Delete neither`;

/** Another copy of the folder is at work, or was. */
export class AnotherCopy extends Error {}

/** How long a server of Stellar's may be behind another. */
const LAG_MS = 15_000;

export interface Last {
  number: bigint;
  /** What was sent with it, as a try that was lost is made again. */
  hashes: string[];
  at: number;
  /** The one that Stellar was at before the first of them. Earlier versions kept only the computer's time. */
  ledger?: number;
}
type Server = Pick<rpc.Server, "getTransaction">;
interface Accounts extends Server {
  /** The numbers that Stellar has now from all of them, and the ledger it is at. */
  used(): Promise<Awaited<ReturnType<typeof askNumbers>>>;
}

/** Those that send commits have a file of their own: a version from before them writes the other one anew without them. */
export const numbersIn = (dir: string) => ({ own: join(dir, "numbers.json"), channels: join(dir, "numbers-commits.json") });

/** What a folder last sent from the accounts of the owner and the payer, and from those that send commits. */
export function lastIn(dir: string) {
  const read = (file: string): Record<string, Last> => {
    const saved: Record<string, Last | bigint> = existsSync(file) ? load(file) : {};
    return Object.fromEntries(Object.entries(saved).map(([account, last]) => [account, typeof last === "bigint" ? { number: last, hashes: [], at: 0 } : last]));
  };
  const { own, channels } = numbersIn(dir);
  return { own: read(own), channels: read(channels) };
}

/** Whether it was one of ours that used the number. Undefined if Stellar has forgotten, which it does after a day or more, or may have. */
export async function wasOurs({ hashes, ledger }: Last, server: Server) {
  let isForgotten = false;
  for (const hash of hashes) {
    const { status, oldestLedger } = await server.getTransaction(hash);
    if (status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return true;
    isForgotten ||= ledger === undefined || ledger < oldestLedger;
  }
  return isForgotten ? undefined : !hashes.length;
}

interface Owner {
  account: string;
  /** The number to go on from, though something else used the account: an operator who knows that no other copy runs gives it. */
  takeOver?: bigint;
}

/** The number of the last transaction Stellar has from each of these accounts, without those it does not have. No answer is an error. */
export const numbersOf = async (server: Pick<rpc.Server, "getLedgerEntries">, accounts: string[]) => (await askNumbers(server, accounts)).numbers;

/** The same, and the ledger that Stellar was at. */
export async function askNumbers(server: Pick<rpc.Server, "getLedgerEntries">, accounts: string[]) {
  const keys = accounts.map((account) => xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() })));
  const { entries, latestLedger } = await server.getLedgerEntries(...keys);
  const numbers = new Map(entries.flatMap(({ val }) =>
    val.type === "account" ? [[StrKey.encodeEd25519PublicKey(val.account.accountId.ed25519.value), BigInt(val.account.seqNum)] as const] : []));
  return { numbers, ledger: latestLedger };
}

/** Whether an account's number says that it has sent something. The upper half is the ledger that it was made in. */
export const hasSent = (number: bigint) => (number & 0xffff_ffffn) > 0n;

/** Throws if accounts that send commits were used, and the folder lacks the file with their numbers. */
export function checkChannels(dir: string, used: Iterable<bigint>) {
  const file = numbersIn(dir).channels;
  if (!existsSync(file) && [...used].some(hasSent)) throw new AnotherCopy(MISSING(file));
}

/** The number of the last transaction each of our accounts on Stellar may have sent, on disk
 * before it is sent. If Stellar knows a later one, this folder is an old copy: its engine
 * still holds tokens that were paid out since, and would pay them again. */
export class Numbers {
  readonly #dir: string;
  readonly #last: ReturnType<typeof lastIn>;
  /** Whether one of ours used the last number of each, so that all who send at once ask Stellar only once. */
  readonly #ours = new Map<string, { number: bigint; is: Promise<boolean> }>();
  readonly #server: Accounts;
  readonly #owner: Owner;
  readonly #clock: Pick<Clock, "now" | "time">;
  /** The accounts whose numbers say that another copy is at work. If `last` is ours after all, only a server was behind. */
  readonly #others = new Map<string, { why: AnotherCopy; last?: Last }>();

  private constructor(dir: string, last: ReturnType<typeof lastIn>, server: Accounts, owner: Owner, clock: Pick<Clock, "now" | "time">) {
    this.#dir = dir;
    this.#last = last;
    this.#server = server;
    this.#owner = owner;
    this.#clock = clock;
  }

  /** `own` and `channels` have the last number that Stellar has seen from each account that there is. Only the owner's can be taken over:
   * nobody else needs the keys of the others, so another copy may have paid. */
  static open(dir: string, own: Map<string, bigint>, channels: Map<string, bigint>, server: Accounts, owner: Owner, clock: Pick<Clock, "now" | "time"> = realClock) {
    const saved = lastIn(dir);
    // The set-up writes only the owner's. After that all are here before they send anything, so another copy used one that is not.
    const isSetUp = Object.keys(saved.own).length > 1;
    if (isSetUp) checkChannels(dir, channels.values());
    if (isSetUp && [...channels].some(([account, used]) => !(account in saved.channels) && hasSent(used))) throw new AnotherCopy(PAID);
    const fresh = (accounts: Map<string, bigint>) => Object.fromEntries([...accounts].map(([account, number]): [string, Last] => [account, { number, hashes: [], at: 0 }]));
    // Also those that are not in use this time.
    const last = { own: { ...fresh(own), ...saved.own }, channels: { ...fresh(channels), ...saved.channels } };
    const seen = own.get(owner.account)!;
    if (seen === owner.takeOver && seen >= last.own[owner.account]!.number) last.own[owner.account] = { number: seen, hashes: [], at: 0 };
    if ([...channels].some(([account, used]) => used > last.channels[account]!.number)) throw new AnotherCopy(PAID);
    const ahead = [...own].filter(([account, used]) => used > last.own[account]!.number);
    if (ahead.some(([account]) => account !== owner.account)) throw new AnotherCopy(PAID);
    if (ahead[0]) throw new AnotherCopy(USED(ahead[0][1]));
    // In this order, as the other one says that the set-up is over.
    save(numbersIn(dir).channels, last.channels);
    save(numbersIn(dir).own, last.own);
    return new Numbers(dir, last, server, owner, clock);
  }

  /** One more account that sends commits, with the last number that Stellar has seen from it. */
  add(account: string, used: bigint) {
    const last = this.#last.channels[account];
    if (last ? used > last.number : hasSent(used)) throw this.#stop(account, 0n);
    if (!last) this.#keep("channels", account, { number: used, hashes: [], at: 0 });
  }

  /** Known only once it is on disk, so that after a failed write the next try writes it. */
  #keep(which: "own" | "channels", account: string, next: Last) {
    save(numbersIn(this.#dir)[which], { ...this.#last[which], [account]: next });
    this.#last[which][account] = next;
  }

  #stop(account: string, used: bigint, last?: Last) {
    const why = new AnotherCopy(account === this.#owner.account ? USED(used) : PAID);
    const known = this.#others.get(account);
    if (!known || known.last) this.#others.set(account, { why, last });
    return why;
  }

  /** Waits until what was sent last from each of these has landed or no longer can, and returns the ledger of the last that did. Sent
   * again before that from another account, both would cost a fee. */
  async settled(accounts: string[], signal: AbortSignal) {
    const settle = async (account: string) => {
      const last = this.#last.own[account] ?? this.#last.channels[account];
      if (!last) return 0;
      const { hashes, at } = last;
      const over = at + VALID_SECONDS * 1000;
      // Stellar's own clock says when it is over, and ours only if Stellar says nothing.
      const end = this.#clock.now() + Math.min(over - this.#clock.time(), VALID_SECONDS * 1000) + 30_000;
      for (; !signal.aborted && this.#clock.now() < end; await sleep(500, undefined, { signal }).catch(() => {})) {
        const found = await Promise.all(hashes.map((hash) => this.#server.getTransaction(hash).catch(() => undefined)));
        for (const one of found) if (one && one.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return one.ledger;
        if (found.every((one) => one && one.latestLedgerCloseTime * 1000 > over)) break;
      }
      return 0;
    };
    return Math.max(0, ...(await Promise.all(accounts.map(settle))));
  }

  /** Nothing is sent once any account tells of another copy, as that may have paid what we are about to. Only the owner's says nothing of
   * payouts, as others may have its key. */
  async #check(account: string) {
    const { account: owner } = this.#owner;
    const isPayer = account !== owner && !(account in this.#last.channels);
    // The owner's last, as it says how to go on in spite of it.
    for (const one of [...[...this.#others.keys()].filter((one) => one !== owner), ...(isPayer ? [] : [owner])]) {
      const other = this.#others.get(one);
      if (!other) continue;
      if (!other.last || (await wasOurs(other.last, this.#server)) !== true) throw other.why;
      if (this.#others.get(one) === other) this.#others.delete(one);
    }
  }

  async sending(tx: Transaction) {
    // Another copy may have used any of them, and not the one that this goes out from. It has if an account is past our last number, or
    // at it and none of ours landed.
    const { numbers, ledger } = await this.#server.used();
    for (const [account, used] of numbers) {
      const last = this.#last.own[account] ?? this.#last.channels[account];
      if (!last) this.add(account, used);
      else if (used > last.number) this.#stop(account, used);
      else if (used === last.number && !this.#others.has(account) && !(await this.#isOurs(account, last))) this.#stop(account, used, last);
    }
    await this.#check(tx.source);
    const which = tx.source in this.#last.channels ? "channels" : "own";
    const number = BigInt(tx.sequence);
    const before = this.#last[which][tx.source]!;
    if (number < before.number) return;
    if (number > before.number + 1n) throw this.#stop(tx.source, number - 1n);
    if (number > before.number && !(await this.#isOurs(tx.source, before))) throw this.#stop(tx.source, number - 1n, before);
    // Another of ours may have taken the number meanwhile.
    const now = this.#last[which][tx.source]!;
    const same = now.number === number ? now.hashes : [];
    if (now.number > number) return;
    this.#keep(which, tx.source, { number, hashes: [...same, Buffer.from(tx.hash()).toString("hex")], at: this.#clock.time(), ledger: same.length ? now.ledger : ledger });
  }

  #isOurs(account: string, last: Last) {
    const known = this.#ours.get(account);
    if (known?.number === last.number) return known.is;
    const one = { number: last.number, is: this.#ask(last) };
    this.#ours.set(account, one);
    const forget = () => void (this.#ours.get(account) === one && this.#ours.delete(account));
    one.is.then((yes) => yes || forget(), forget);
    return one.is;
  }

  /** Whether nothing says that another copy used the number, at the same moment. */
  async #ask(last: Last) {
    for (const end = this.#clock.now() + LAG_MS; ; await sleep(1000)) {
      if ((await wasOurs(last, this.#server)) !== false) return true;
      if (this.#clock.now() > end) return false;
    }
  }
}
