import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Books, countTo, idOf } from "../src/results.ts";
import type { Token } from "../src/sent.ts";

/** What each of them won or lost of this token by now, as the results for Stellar have it from the session's own events. */
export async function counted(client: Client, token: Token, players: ContractAddress[]) {
  const dir = mkdtempSync(join(tmpdir(), "flyby-counted-"));
  const books = new Books(join(dir, "results.db"), [token]);
  try {
    const { blockHeight } = await client.getChainTip();
    assert.equal(await countTo(books, client, [token], blockHeight, 60_000), blockHeight);
    return players.map((player) => books.find(idOf({ token: token.stellar, player: toBase58(player) }))?.result ?? 0n);
  } finally {
    books.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
