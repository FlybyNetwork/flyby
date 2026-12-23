// What the programs that run our apps share: keys and progress in one private file, and funds.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { type Flyby, friendbot, openRpc, sendOnce, type StellarNetwork, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";

export function load<T>(file: string, fresh: () => T): T {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const value = fresh();
  save(file, value);
  return value;
}

/** Waits until no crash of the engine can undo what is done by now: only its newest
 * block can be lost, and what it calls the newest may be one behind. */
export async function lasting({ client }: Pick<Flyby, "client">) {
  const height = async () => (await client.getChainTip()).blockHeight;
  const safe = (await height()) + 2n;
  for (let i = 0; (await height()) < safe; i++) {
    if (i > 600) throw new Error("The engine makes no new blocks");
    await sleep(100);
  }
}

/** What an app's players store is paid for from its own tokens, which run out. */
export async function topUp({ client, faucet }: Pick<Flyby, "client" | "faucet">, app: ContractAddress) {
  const { rawBalance } = await client.getBalance({ address: app });
  if (rawBalance < 100n * TOKEN) await faucet(app);
}

export function save(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.new`, JSON.stringify(value, null, 2), { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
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
      const account = await openRpc(net).getAccount(other.publicKey());
      const tx = new TransactionBuilder(account, { fee: "100000", networkPassphrase: net.passphrase })
        .addOperation(Operation.accountMerge({ destination: owner.publicKey() }))
        .setTimeout(60)
        .build();
      tx.sign(other);
      return tx;
    }, { get: () => undefined, set: () => {} });
  }));
}
