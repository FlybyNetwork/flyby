// What the programs that run our apps share: keys and progress in one private file, and funds.

import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { type Flyby, friendbot, lateBy, openRpc, sendOnce, type StellarNetwork, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";

export function load<T>(file: string, fresh: () => T): T {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const value = fresh();
  save(file, value);
  return value;
}

/** What an app's players store is paid for from its own tokens, which run out. */
export async function topUp({ client, faucet }: Pick<Flyby, "client" | "faucet">, app: ContractAddress, least = 100n * TOKEN) {
  const { rawBalance } = await client.getBalance({ address: app });
  if (rawBalance < least) await faucet(app);
}

export function save(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // Another process may be saving the same one.
  const next = `${file}.${process.pid}.new`;
  writeFileSync(next, JSON.stringify(value, null, 2), { mode: 0o600, flush: true });
  renameSync(next, file);
  // Or a power cut could still bring the old one back.
  const folder = openSync(dirname(file), "r");
  fsyncSync(folder);
  closeSync(folder);
}

/** Notes what an app is made from, or reports that what runs was made from something else.
 * It stays, as it may hold what players left there. */
export function sameCode(
  saved: { home?: string; app?: string; hash?: string },
  code: Uint8Array[],
  report: (event: Record<string, unknown>) => void,
) {
  const sum = createHash("sha256");
  for (const part of code) sum.update(part);
  const hash = sum.digest("hex");
  const running = saved.app ?? saved.home;
  if (!running) saved.hash = hash;
  else if (saved.hash && saved.hash !== hash) {
    report({ kind: "old contract", app: running, note: "The contracts have changed since, so this program may not work with them. To use the new ones, move its data folder away." });
  }
}

/** Friendbot gives one account 10,000 XLM, so more takes more accounts. */
export async function gather(net: StellarNetwork, owner: Keypair, wanted: bigint) {
  // An account keeps a few XLM for itself, and fees come on top.
  const { balance } = await openRpc(net).getAccountEntry(owner.publicKey());
  if (balance >= wanted + 10n * TOKEN) return;
  const others = Array.from({ length: Number(wanted / (10_000n * TOKEN)) }, () => Keypair.random());
  await Promise.all(others.map(async (other) => {
    await friendbot(net, other.publicKey());
    await sendOnce(net, async () => {
      const server = openRpc(net);
      const account = await server.getAccount(other.publicKey());
      const tx = new TransactionBuilder(account, { fee: "100000", networkPassphrase: net.passphrase })
        .addOperation(Operation.accountMerge({ destination: owner.publicKey() }))
        .setTimeout(60 + (await lateBy(server)))
        .build();
      tx.sign(other);
      return tx;
    }, { get: () => undefined, set: () => {} });
  }));
}
