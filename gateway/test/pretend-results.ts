import assert from "node:assert/strict";
import { toBase58 } from "@thruputchain/client";
import { type Books, idOf, type OpenBooks } from "../src/results.ts";
import { Refused, type ResultCalls, type Results } from "../src/stellar.ts";

/** The hub's own rules for results. */
export class PretendResults implements ResultCalls {
  number = 0n;
  closed = false;
  close_from: number | null = null;
  said = new Map<string, bigint>();
  posts: Results[] = [];
  /** What came from Stellar for each. Without it, more than they can lose. */
  deposited?: Map<string, bigint>;
  paid = new Map<string, bigint>();
  /** How many accounts it was asked about. */
  asked = 0;
  #has = (id: string) => ({ deposited: this.deposited ? this.deposited.get(id) ?? 0n : 10n ** 15n, paid: this.paid.get(id) ?? 0n });
  /** What the next post does besides. */
  fails: "unsent" | "unseen" | undefined;
  fee = 0n;
  /** Whether it takes none that say anything. */
  isBroken = false;
  standing = async () => ({ number: this.number, close_from: this.close_from, closed: this.closed, ledger: 1 });
  accounts = async (of: { token: string; player: Uint8Array }[]) => {
    assert(of.length <= 200);
    this.asked += of.length;
    return of.map(({ token, player }) => {
      const id = idOf({ token, player: toBase58(player as never) });
      const has = { ...this.#has(id), result: this.said.get(id) ?? 0n };
      return has.deposited || has.result ? has : undefined;
    });
  };
  post = async (results: Results) => {
    const fails = this.fails;
    this.fails = undefined;
    if (fails === "unsent") throw new Error("Stellar is busy");
    assert.equal(results.number, this.number + 1n);
    if (this.isBroken && results.tokens.length) throw new Error("Not these");
    for (const { token, players } of results.tokens) for (const { player, result } of players) {
      const { deposited, paid } = this.#has(idOf({ token, player: toBase58(player as never) }));
      if (deposited + result < paid) throw new Refused("Error(Contract, #34)");
    }
    const said = new Map(this.said);
    for (const { token, players } of results.tokens) for (const { player, result } of players) said.set(idOf({ token, player: toBase58(player as never) }), result);
    if ([...said.values()].reduce((a, b) => a + b, 0n) > 0n) throw new Refused("Error(Contract, #35)");
    this.said = said;
    this.number++;
    this.close_from = null;
    this.posts.push(results);
    if (fails === "unseen") throw new Error("No answer");
    return { hash: "hash", fee: this.fee, ledger: 7 };
  };
}

/** The count of results, without a thread of its own. */
export const asOpen = (books: Books, block: () => bigint) => ({
  count: async () => block(),
  next: async (...args: Parameters<Books["next"]>) => ({ ...books.next(...args), block: books.height }),
  find: async (id: string) => books.find(id),
  told: async (...args: Parameters<Books["told"]>) => books.told(...args),
  some: async (after?: Parameters<Books["results"]>[0]) => books.results(after, 200),
  sending: async (...args: Parameters<Books["sending"]>) => books.sending(...args),
  sent: async () => books.sent(),
  number: async () => books.number,
}) as unknown as OpenBooks;
