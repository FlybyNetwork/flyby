// Who calls the session: the operator's own programs, their bots, and everybody else, by a list that the operator publishes.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ContractAddress, decodeDefaultWalletRequests, fromBase58, toBase58 } from "@thruputchain/client";
import type { Invocation } from "@thruputchain/protocol";

/** Engine accounts in base58. */
export type Accounts = { ours: string[]; bots: string[] };
export type Group = keyof Accounts | "others";

interface Sum {
  calls: number;
  accounts: number;
  newest: { account: string; at: number; tx: string; contracts: string[] }[];
}

/** What `GET /calls` answers. */
export type Told = Record<Group, Sum> & { since: number; at: number };

export interface Call {
  account: ContractAddress;
  hash: Uint8Array;
  tx: { invocation: Invocation };
}

const SLOT_MS = 300_000;
const SLOTS = 12;
/** Accounts counted apart in five minutes, as anyone can make any number of them. */
const MOST = 20_000;
/** The newest calls kept of each group. */
const NEWEST = 25;
/** A client sends a call again until it hears of it, and that counts once. */
const AGAIN_MS = 60_000;
/** Contracts named of one call. */
const NAMED = 8;

/** A call of which the engine hasn't told yet that it's in a block. */
interface Sent {
  account: string;
  /** Not the call itself, as many that never run can be a megabyte each. */
  contracts: string[];
}

/** Base58 takes far longer, which each call would wait for. */
const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const textOf = (hex: string) => toBase58(Buffer.from(hex, "hex"));

/** Accounts and hashes are kept in hexadecimal. */
export class Callers {
  #told?: Told;
  #ours = new Set<string>();
  #bots = new Set<string>();
  readonly #since = Date.now();
  /** Accounts of programs on the operator's own machine, and when each last called. */
  readonly #own = new Map<string, number>();
  readonly #heard = new Map<string, { at: number; sent?: Sent }>();
  readonly #slots = new Map<number, Map<string, number>>();
  readonly #newest: Record<Group, { account: string; at: number; tx: string; contracts: string[] }[]> = { ours: [], bots: [], others: [] };

  /** Whether the engine tells which calls got into a block, so that only those count. Otherwise each counts as it's sent. */
  tells = () => false;

  /** Takes a call that was signed by its account. `own` says that a program on the operator's machine sent it. */
  heard({ account: address, hash, tx }: Call, own: boolean, now = Date.now()) {
    const account = hexOf(address), id = hexOf(hash);
    for (const [old, { at }] of this.#heard) {
      if (at > now - AGAIN_MS) break;
      this.#heard.delete(old);
    }
    if (this.#heard.has(id)) return;
    const sent = { account, contracts: calledIn(tx.invocation) }, waits = this.tells();
    this.#heard.set(id, { at: now, sent: waits ? sent : undefined });
    if (own) {
      this.#own.delete(account);
      this.#own.set(account, now);
    }
    if (!waits) this.#take(id, sent, now);
  }

  /** Counts those of these calls that came by here, by their hashes in base58. They are in a block now. `skipped` hears of what is no hash. */
  ran(hashes: string[], skipped: (error: unknown) => void, now = Date.now()) {
    for (const hash of hashes) {
      let id: string;
      try {
        id = hexOf(fromBase58(hash, 32));
      } catch (e) {
        skipped(e);
        continue;
      }
      const heard = this.#heard.get(id);
      if (!heard?.sent) continue;
      this.#take(id, heard.sent, now);
      heard.sent = undefined;
    }
  }

  #take(id: string, { account, contracts }: Sent, now: number) {
    const slot = Math.floor(now / SLOT_MS);
    if (!this.#slots.has(slot)) this.#forget(now);
    const counts = this.#slots.get(slot) ?? new Map<string, number>();
    this.#slots.set(slot, counts);
    const group = this.#groupOf(account);
    const key = group !== "others" || counts.has(account) || counts.size < MOST ? account : "";
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const newest = this.#newest[group];
    newest.unshift({ account, at: now, tx: id, contracts });
    newest.length = Math.min(newest.length, NEWEST);
  }

  /** Takes what the operator wrote down, in place of what it had before. */
  list({ ours, bots }: Accounts) {
    [this.#ours, this.#bots, this.#told] = [...[ours, bots].map((list) => new Set(list.map((account) => hexOf(fromBase58(account, 32))))) as [Set<string>, Set<string>], undefined];
  }

  /** The list, with the programs that called from the operator's own machine in the last hour. */
  accounts(now = Date.now()): Accounts {
    this.#forget(now);
    return { ours: [...new Set([...this.#ours, ...this.#own.keys()])].filter((account) => !this.#bots.has(account)).map(textOf), bots: [...this.#bots].map(textOf) };
  }

  /** The last hour's calls, by the list as it is now. Every page asks, so an answer lasts a second. */
  told(now = Date.now()): Told {
    if (!this.#told || Math.abs(now - this.#told.at) >= 1000) this.#told = this.#count(now);
    return this.#told;
  }

  #count(now: number): Told {
    this.#forget(now);
    const none = () => ({ calls: 0, accounts: new Set<string>() });
    const sums = { ours: none(), bots: none(), others: none() };
    for (const counts of this.#slots.values()) {
      for (const [account, calls] of counts) {
        const sum = sums[this.#groupOf(account)];
        sum.calls += calls;
        sum.accounts.add(account);
      }
    }
    const group = (name: Group) => ({
      calls: sums[name].calls,
      accounts: sums[name].accounts.size,
      newest: Object.values(this.#newest).flat().filter((call) => this.#groupOf(call.account) === name).sort((a, b) => b.at - a.at).slice(0, NEWEST)
        .map(({ account, at, tx, contracts }) => ({ account: textOf(account), at, tx: textOf(tx), contracts: contracts.map(textOf) })),
    });
    return { since: Math.max(this.#since, (Math.floor(now / SLOT_MS) - SLOTS + 1) * SLOT_MS), at: now, ours: group("ours"), bots: group("bots"), others: group("others") };
  }

  #groupOf(account: string): Group {
    return this.#bots.has(account) ? "bots" : this.#ours.has(account) || this.#own.has(account) ? "ours" : "others";
  }

  #forget(now: number) {
    const first = Math.floor(now / SLOT_MS) - SLOTS + 1;
    for (const slot of this.#slots.keys()) if (slot < first) this.#slots.delete(slot);
    for (const group of Object.values(this.#newest)) while (group.length && group.at(-1)!.at < first * SLOT_MS) group.pop();
    // Later than its last call is forgotten, or it would be taken for somebody else's.
    for (const [account, at] of this.#own) {
      if (at > now - (SLOTS + 1) * SLOT_MS) break;
      this.#own.delete(account);
    }
  }
}

/** The contracts that a call goes to, in hexadecimal, or none if it only deploys one. */
function calledIn(root: Invocation) {
  try {
    return [...new Set(decodeDefaultWalletRequests(root)!.requestedCalls.map((call) => hexOf(call.invoked_address)))].slice(0, NAMED);
  } catch {
    return [];
  }
}

/** Reads every list in the folder, each `{"ours": [...], "bots": [...]}`. Its programs write theirs there, and the operator the accounts of tests. */
export async function listedIn(folder: string): Promise<Accounts> {
  const files = await readdir(folder).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return [];
  });
  const all: Accounts = { ours: [], bots: [] };
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const said = JSON.parse(await readFile(join(folder, file), "utf8"));
    for (const group of ["ours", "bots"] as const) {
      const accounts: unknown = said?.[group] ?? [];
      if (!Array.isArray(accounts) || !accounts.every(isAccount)) throw new Error(`${file} needs lists of accounts of the session, in base58, called "ours" and "bots"`);
      all[group].push(...accounts);
    }
  }
  return all;
}

function isAccount(text: unknown) {
  try {
    return fromBase58(text as string, 32).length === 32;
  } catch {
    return false;
  }
}
