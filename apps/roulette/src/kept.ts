// What Stellar has of the table, read from Stellar itself and not from the session.

import { type Flyby, openRpc, readOptions } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/roulette/index.js";
import { type FeeBumpTransaction, type Operation, type rpc, scValToNative, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { type Commit, lateCommits, newestCommit, type Server } from "../../commits.ts";
import { hex as toHex } from "./proof.ts";
import { closes, readTable } from "./table.ts";

export interface Kept {
  /** The ledger they were seen in. */
  ledger: number;
  /** Newest first, and none before the first ball. */
  numbers: number[];
  round?: number;
  /** The SHA-256 of the request and the proof behind that round. */
  digest?: string;
  /** Balls that landed so far, and what was bet on the last one and paid for it. */
  spins: bigint;
  staked: bigint;
  paid: bigint;
  /** What the bank had after that ball, and what players had won and not collected. */
  bank: bigint;
  owed: bigint;
  /** The newest commit of the table, if there was one lately. */
  commit?: Commit;
}

export async function readKept({ status }: Pick<Flyby, "status">, home: string, table: Pick<Home, "last"> = new Home({ ...readOptions(status.network), contractId: home }), server?: Server): Promise<Kept> {
  const read = await table.last();
  const last = read.result.unwrap();
  const ledger = (read.simulation as { latestLedger: number }).latestLedger;
  // Without it the numbers are still worth showing.
  const commit = await newestCommit(status, home, ledger, server).catch((e) => void console.warn("Could not find the commit:", e));
  return {
    ledger, numbers: last ? [...last.numbers] : [], round: last ? Number(last.round) : undefined, digest: last ? toHex(new Uint8Array(last.digest)) : undefined,
    spins: last?.spins ?? 0n, staked: last?.staked ?? 0n, paid: last?.paid ?? 0n, bank: last?.bank ?? 0n, owed: last?.owed ?? 0n, commit,
  };
}

/** A ledger's time is from when it was begun, so a commit can seem to be older than the round in it. */
const EARLY_MS = 10_000;

/** The commit with which a round got to Stellar, and the hash of the round in it, read from the transaction itself. `none` if a newer
 * round got there with it, and `old` if it is further back than this looks. Nothing if no commit has the round yet. */
export async function readOlder(
  { status }: Pick<Flyby, "status">, home: string, round: number,
  server: Server & Pick<rpc.Server, "getLatestLedger" | "getTransaction"> = openRpc(status.network),
): Promise<{ commit: Commit; round: number; digest: string } | "none" | "old" | undefined> {
  const commits = await lateCommits(status, home, (await server.getLatestLedger()).sequence, server);
  const first = commits.findIndex(({ at }) => at.getTime() > closes(round) - EARLY_MS);
  if (first < 0) return;
  for (const commit of commits.slice(first)) {
    const found = await server.getTransaction(commit.tx);
    if (found.status !== "SUCCESS") throw new Error(`Stellar does not know the commit ${commit.tx}`);
    const sent = TransactionBuilder.fromXdr(found.envelopeXdr.toXdr("base64"), status.network.passphrase) as Transaction | FeeBumpTransaction;
    const { func } = ("innerTransaction" in sent ? sent.innerTransaction : sent).operations[0] as Operation.InvokeHostFunction;
    if (func.type !== "hostFunctionTypeInvokeContract") continue;
    // As `commit` in stellar/hub/src/lib.rs takes them.
    const states = (scValToNative(func.invokeContract.args[2]!) as { state: Uint8Array }[]).map(({ state }) => readTable(new Uint8Array(state)));
    const its = states.find((there) => there.round === round);
    if (its) return { commit, round, digest: toHex(its.digest) };
    if (!states.some((there) => there.round > round)) continue;
    // One that is not older than the round leaves open what was before it.
    return first || commit !== commits[0] ? "none" : "old";
  }
}
