// What Stellar has of the table, read from Stellar itself and not from the session.

import { type Flyby, openRpc, readOptions } from "@flyby/sdk";
import { Client as Home, type Table } from "@flyby/sdk/bindings/stellar/roulette/index.js";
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
  /** What the bank had after that ball, and what players had won and not collected. Records from before the table counted that have neither. */
  bank?: bigint;
  owed?: bigint;
  /** The newest commit of the table, if there was one lately. */
  commit?: Commit;
}

export async function readKept({ status }: Pick<Flyby, "status">, home: string, table: Pick<Home, "last"> = new Home({ ...readOptions(status.network), contractId: home }), server?: Server): Promise<Kept> {
  const read = await table.last();
  // By name, as the bindings can't read an older record, which has fewer fields.
  const last = scValToNative(read.simulationData.result.retval) as (Omit<Table, "bank" | "owed"> & Partial<Table>) | null;
  const ledger = (read.simulation as { latestLedger: number }).latestLedger;
  const { spins, staked, paid, bank, owed }: Partial<Table> & Pick<Table, "spins" | "staked" | "paid"> = last ?? { spins: 0n, staked: 0n, paid: 0n };
  // Without it the numbers are still worth showing.
  const commit = await newestCommit(status, home, ledger, server).catch((e) => void console.warn("Could not find the commit:", e));
  return {
    ledger, numbers: last ? [...last.numbers] : [], round: last ? Number(last.round) : undefined, digest: last ? toHex(new Uint8Array(last.digest)) : undefined,
    spins, staked, paid, bank, owed, commit,
  };
}

/** A ledger's time is from when it was begun, so a commit can seem to be older than the round in it. */
const EARLY_MS = 10_000;
/** A round that ended longer ago than this may be older than the commits that this looks through. */
const LONG_MS = 10 * 60_000;

/** The commit with which a round got to Stellar, and the hash of the round in it, read from the transaction itself. `none` if a newer
 * round got there with it, and `old` if it is further back than this looks. Nothing if it ended lately and no commit has it yet. */
export async function readOlder(
  { status }: Pick<Flyby, "status">, home: string, round: number,
  server: Server & Pick<rpc.Server, "getLatestLedger" | "getTransaction"> = openRpc(status.network),
): Promise<{ commit: Commit; round: number; digest: string } | "none" | "old" | undefined> {
  const { sequence, closeTime } = await server.getLatestLedger();
  const commits = await lateCommits(status, home, sequence, server);
  const isLong = (Number(closeTime) * 1000 || Date.now()) - closes(round) > LONG_MS;
  const isLater = ({ at }: Commit) => at.getTime() > closes(round) - EARLY_MS;
  for (const commit of commits.filter(isLater)) {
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
    // Before the first one there may have been others, unless the round is too young for that.
    return commit === commits[0] && isLong ? "old" : "none";
  }
  return isLong ? "old" : undefined;
}
