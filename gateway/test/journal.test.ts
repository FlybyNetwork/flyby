import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { calldata, contractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { connect, gas, openWallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { askAll, type Block, Journal } from "../src/journal.ts";
import { runAgain } from "../src/member.ts";
import { startNode } from "../src/node.ts";

// The engine takes 1000 requests at once, and answers with 10 MB at most.
for (const [what, count, bytes] of [["more calls", 1100, 0], ["longer calls", 30, 400_000]] as const)
  test(`a block with ${what} than fit one request can be read and run again`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "flyby-journal-"));
    const key = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
    const operator = toBase58(key.publicKey.ed25519);
    for (const name of ["first", "second"]) mkdirSync(join(root, name));
    const first = await startNode({ dir: join(root, "first"), operator, port: 9670 });
    const second = await startNode({ dir: join(root, "second"), operator, port: 9672 });
    const journal = new Journal(join(root, "journal.db"), first.url);
    const kept = new DatabaseSync(join(root, "journal.db"));
    t.after(async () => {
      kept.close();
      journal.close();
      await Promise.all([first.stop(), second.stop()]);
      rmSync(root, { recursive: true, force: true });
    });

    const client = await connect(first.url, { fetch: journal.fetch });
    const from = Number((await client.getChainTip()).blockHeight);
    const wallet = openWallet(client, key);
    // They fail, there being no such contract, which is all the same for this.
    const nowhere = contractAddress(new Uint8Array(32).fill(9));
    for (let i = 0; i < count; i++) {
      const push = FlybyFeed.v0_1.push.invocation(nowhere, gas(), { price: BigInt(i) });
      const invocation = bytes ? { ...push, calldata: calldata(new Uint8Array(bytes).fill(i)) } : push;
      wallet.execute({ invocation, gasLimit: gas(), expiryBlocks: 100n }).catch(() => {});
    }
    const rows = kept.prepare("SELECT count(*) AS n FROM signature");
    for (let i = 0; i < 600 && (rows.get() as { n: number }).n < count; i++) await sleep(50);
    await sleep(500);
    const now = BigInt(Date.now()) * 1_000_000n;
    const make = (after: bigint) => ["dev_produceBlock", { blockTimepoint: String(now + after) }] as [string, object];
    for (const { error } of await askAll(first.url, [make(1n), make(2n), make(3n)])) assert.equal(error, undefined);
    // It is told once the block after it is there too.
    let blocks: Block[] = [];
    for (let i = 0; i < 600 && !blocks.length; i++) {
      await sleep(50);
      blocks = await journal.blocks(from + 1, 1);
    }
    assert.equal(blocks[0]!.calls.length, count);
    await runAgain(await connect(second.url), second.url, blocks);

    // Better no answer than a call without its signature, for which a member would blame the operator.
    kept.exec("DELETE FROM signature WHERE call = (SELECT call FROM signature LIMIT 1)");
    await assert.rejects(journal.blocks(from + 1, 1), /The signature of \w+ is lost/);
  });
