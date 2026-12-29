// Copies the folder of a session that is stopped, and brings it back from such a copy.
// Usage: npm run backup -- save <copy> [--network testnet|local] [--dir data/testnet]
//        npm run backup -- restore <copy> [--network testnet|local] [--dir data/testnet]

import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { NETWORKS, openRpc } from "@flyby/sdk";
import { restoreCopy, saveCopy } from "./backup.ts";

const { values, positionals: [what, given] } = parseArgs({
  allowPositionals: true,
  options: { network: { type: "string", default: "testnet" }, dir: { type: "string" } },
});

async function main() {
  const { network } = values;
  if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
  if (!["save", "restore"].includes(what!) || !given) throw new Error("Write npm run backup -- save <copy>, or restore <copy>");
  /** npm starts this in the gateway's folder, and a file is named from where the operator is. */
  const named = (path: string) => resolve(process.env.INIT_CWD ?? ".", path);
  const [copy, dir] = [named(given), values.dir ? named(values.dir) : join("data", network)];
  if (what === "save") {
    const files = await saveCopy(dir, copy);
    return `Copied ${files} files to ${copy}. Whoever has them can sign as you. The copy is good until the session sends Stellar anything more, so make a new one each time it stops`;
  }
  const server = openRpc(NETWORKS[network]);
  const at = await restoreCopy(copy, dir, async (account) => BigInt((await server.getAccount(account)).sequenceNumber()));
  return `${dir} is back as it was at ${new Date(at).toISOString()}. What users did in the session after that is gone, though nothing of it had reached Stellar. Never start the other folder again, should it turn up`;
}

main().then(console.log, (e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
