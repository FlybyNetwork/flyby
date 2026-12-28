// What Stellar has of the table, read from Stellar itself and not from the session.

import { type Flyby, readOptions } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/roulette/index.js";
import { type Commit, newestCommit, type Server } from "../../commits.ts";
import { hex as toHex } from "./proof.ts";

export interface Kept {
  /** The ledger they were seen in. */
  ledger: number;
  /** Newest first, and none before the first ball. */
  numbers: number[];
  round?: number;
  /** The SHA-256 of the request and the proof behind that round. */
  digest?: string;
  /** The newest commit of the table, if there was one lately. */
  commit?: Commit;
}

export async function readKept({ status }: Pick<Flyby, "status">, home: string, table: Pick<Home, "last"> = new Home({ ...readOptions(status.network), contractId: home }), server?: Server): Promise<Kept> {
  const read = await table.last();
  const last = read.result.unwrap();
  const ledger = (read.simulation as { latestLedger: number }).latestLedger;
  // Without it the numbers are still worth showing.
  const commit = await newestCommit(status, home, ledger, server).catch((e) => void console.warn("Could not find the commit:", e));
  return { ledger, numbers: last ? [...last.numbers] : [], round: last ? Number(last.round) : undefined, digest: last ? toHex(new Uint8Array(last.digest)) : undefined, commit };
}
