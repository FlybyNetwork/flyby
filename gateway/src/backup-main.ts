// Copies the folder of a session that is stopped, and brings it back from such a copy.
// Usage: npm run backup -- save <copy> [--network testnet|local] [--dir data/testnet] [--rpc https://…]
//        npm run backup -- restore <copy> [--network testnet|local] [--dir data/testnet] [--rpc https://…]

import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { NETWORKS, openRpc } from "@flyby/sdk";
import { ledgerOf, restoreCopy, saveCopy } from "./backup.ts";
import { checkOptions, takesOnly } from "./options.ts";
import { load } from "./text.ts";

const { values, positionals: [what, given], tokens } = parseArgs({
  allowPositionals: true,
  tokens: true,
  options: { network: { type: "string", default: "testnet" }, dir: { type: "string" }, rpc: { type: "string" } },
});

async function main() {
  checkOptions(tokens);
  takesOnly(tokens, 2, ["network", "dir", "rpc"]);
  const { network } = values;
  if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
  if (!["save", "restore"].includes(what!) || !given) throw new Error("Write npm run backup -- save <copy>, or restore <copy>");
  /** npm starts this in the gateway's folder, and a file is named from where the operator is. */
  const named = (path: string) => resolve(process.env.INIT_CWD ?? ".", path);
  const [copy, dir] = [named(given), values.dir ? named(values.dir) : join("data", network)];
  const ledger = ledgerOf(openRpc({ ...NETWORKS[network], ...(values.rpc && { rpcUrl: values.rpc }) }));
  if (what === "save") {
    const { files, unknown } = await saveCopy(dir, copy, ledger);
    const copied = `Copied ${files} files to ${copy}. Whoever has them can sign as you`;
    if (unknown) throw new Error(`${copied}. But Stellar didn't confirm that this folder is the newest, so restore may refuse the copy later: ${unknown}. Save another one to a new folder before you rely on it. --rpc names another server`);
    return `${copied}. The copy is good until the session sends Stellar anything more, so make a new one each time it stops`;
  }
  const at = await restoreCopy(copy, dir, ledger);
  const { council } = load(join(dir, "session.json")) as { council?: { members: object[] } };
  const members = council?.members.length ? ". If the session ran after that, its council's members have blocks that this folder doesn't, and sign nothing until each has a new key: https://flyby.network/docs/operator/#new-keys" : "";
  return `${dir} is back as it was at ${new Date(at).toISOString()}. What users did in the session after that is gone, though nothing of it had reached Stellar. Never start the other folder again, should it turn up${members}`;
}

main().then(console.log, (e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
