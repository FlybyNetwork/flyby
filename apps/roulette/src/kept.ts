// What Stellar has of the table, read from Stellar itself and not from the session.

import { type Flyby, openHub, openRpc, readOptions } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/roulette/index.js";
import type { rpc } from "@stellar/stellar-sdk";
import { hex as toHex } from "./proof.ts";

/** Ledgers to look for the newest commit in: about a quarter of an hour. */
const BACK = 180;

export interface Kept {
  /** The ledger they were seen in. */
  ledger: number;
  /** Newest first, and none before the first ball. */
  numbers: number[];
  round?: number;
  /** The SHA-256 of the request and the proof behind that round. */
  digest?: string;
  /** The newest commit of the table, if there was one lately. */
  commit?: { tx: string; ledger: number; at: Date };
}

type Server = Pick<rpc.Server, "getEvents">;

export async function readKept({ status }: Pick<Flyby, "status">, home: string, table: Pick<Home, "last"> = new Home({ ...readOptions(status.network), contractId: home }), server: Server = openRpc(status.network)): Promise<Kept> {
  const read = await table.last();
  const last = read.result.unwrap();
  const ledger = (read.simulation as { latestLedger: number }).latestLedger;
  // Without it the numbers are still worth showing.
  const commit = await newest(server, status, home, ledger).catch((e) => void console.warn("Could not find the commit:", e));
  return { ledger, numbers: last ? [...last.numbers] : [], round: last ? Number(last.round) : undefined, digest: last ? toHex(new Uint8Array(last.digest)) : undefined, commit };
}

async function newest(server: Server, { network, hub, operator }: Flyby["status"], home: string, ledger: number) {
  const topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: home })];
  const { events } = await server.getEvents({ filters: [{ type: "contract", contractIds: [hub], topics }], startLedger: ledger - BACK, limit: 200 });
  const last = events.at(-1);
  return last && { tx: last.txHash, ledger: last.ledger, at: new Date(last.ledgerClosedAt) };
}
