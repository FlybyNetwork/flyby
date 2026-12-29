import assert from "node:assert/strict";
import { toBase58 } from "@thruputchain/client";
import { type Books, idOf, type OpenBooks } from "../src/results.ts";
import type { ResultCalls, Results } from "../src/stellar.ts";

/** The hub's own rules for results. */
export class PretendResults implements ResultCalls {
  number = 0n;
  closed = false;
  close_from: number | null = null;
  said = new Map<string, bigint>();
  posts: Results[] = [];
  /** What the next post does besides. */
  fails: "unsent" | "unseen" | undefined;
  standing = async () => ({ number: this.number, close_from: this.close_from, closed: this.closed });
  accounts = async (of: { token: string; player: Uint8Array }[]) => of.map(({ token, player }) => {
    const result = this.said.get(idOf({ token, player: toBase58(player as never) }));
    return result === undefined ? undefined : { deposited: 0n, paid: 0n, result };
  });
  post = async (results: Results) => {
    const fails = this.fails;
    this.fails = undefined;
    if (fails === "unsent") throw new Error("Stellar is busy");
    assert.equal(results.number, this.number + 1n);
    for (const { token, players } of results.tokens) for (const { player, result } of players) this.said.set(idOf({ token, player: toBase58(player as never) }), result);
    assert([...this.said.values()].reduce((a, b) => a + b, 0n) <= 0n, "Unbalanced");
    this.number++;
    this.close_from = null;
    this.posts.push(results);
    if (fails === "unseen") throw new Error("No answer");
    return "hash";
  };
}

/** The count of results, without a thread of its own. */
export const asOpen = (books: Books, block: () => bigint) => ({
  count: async () => block(),
  next: async (waiting?: Set<string>, mostNew?: number) => books.next(waiting, mostNew),
  gains: async (id: string) => books.gains(id),
  told: async (...args: Parameters<Books["told"]>) => books.told(...args),
  everyone: async () => books.results().map(({ token, player }) => ({ token, player })),
  number: async () => books.number,
}) as unknown as OpenBooks;
