import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer } from "@thruputchain/client";
import { startNode } from "../src/node.ts";

for (const indexed of [false, true])
  test(`an engine killed between saving a block's events and its state runs again${indexed ? ", though it had indexed them" : ""}`, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-node-"));
  const first = join(root, "first");
  const killed = join(root, "killed");
  const operator = Ed25519Signer.fromSeed(Buffer.alloc(32, 7));
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  t.after(async () => {
    await node?.stop();
    rmSync(root, { recursive: true, force: true });
  });
  let stopped: Promise<string>;
  const start = async (dir: string) => {
    let onExit!: (log: string) => void;
    stopped = new Promise((done) => (onExit = done));
    node = await startNode({ dir, operator, port: 9650, blockMs: 50, onExit });
  };
  const records = (dir: string) =>
    readdirSync(join(dir, "chain/events/indexer-outbox")).filter((f) => f.startsWith("committed-")).sort();

  mkdirSync(first);
  await start(first);
  await sleep(1000);
  await node!.stop();
  execFileSync("cp", ["-Rp", first, killed]);
  await start(first);
  await sleep(1000);
  await node!.stop();

  // One block's events without its state, as the kill leaves them.
  const orphan = records(first)[records(killed).length]!;
  const events = "chain/events";
  cpSync(join(first, events, "indexer-outbox", orphan), join(killed, events, "indexer-outbox", orphan));
  for (const file of readdirSync(join(first, events)).filter((f) => f.endsWith(".events"))) {
    if (!existsSync(join(killed, events, file))) cpSync(join(first, events, file), join(killed, events, file));
  }

  const index = "chain/indexer";
  const identity = () => readFileSync(join(killed, index, "indexer-db/IDENTITY"), "utf8");
  const old = identity();

  await start(killed).then(() => stopped).catch(() => {});
  if (indexed) {
    rmSync(join(killed, "index-before"), { recursive: true });
    execFileSync("cp", ["-Rp", join(killed, index), join(killed, "index-before")]);
  }
  await start(killed);
  // Making the index again takes hours on a long history.
  assert.equal(identity() === old, !indexed);
  await sleep(1000);
  await node!.stop();
  await start(killed);
  const before = records(killed).length;
  await sleep(1000);
  assert(records(killed).length > before && existsSync(join(killed, `orphan-${orphan}`)));
});
