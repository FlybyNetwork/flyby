import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Address, Keypair, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { NETWORKS, openRpc } from "@flyby/sdk";

export const keysIn = (dir: string): { owner: string; engine: string } => JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));

/** What a session's own key has deposited of its first token for the faucet, by the events on Stellar from ledger `since`. */
export async function stocked({ hub, tokens }: { hub: string; tokens: { stellar: string }[] }, dir: string, since: number) {
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(keysIn(dir).owner, "hex")).publicKey();
  const topics = [[nativeToScVal("deposited", { type: "symbol" }).toXDR("base64"), "*", new Address(tokens[0]!.stellar).toScVal().toXDR("base64")]];
  const { events } = await openRpc(NETWORKS.local).getEvents({ startLedger: since, filters: [{ type: "contract", contractIds: [hub], topics }], limit: 10_000 });
  assert(events.length < 10_000);
  const own = events.map((e) => scValToNative(e.value) as { from: string; amount: bigint; arrival: bigint }).filter((d) => d.from === owner);
  return { amount: own.reduce((sum, d) => sum + d.amount, 0n), times: own.length, last: own.at(-1)?.arrival ?? 0n };
}
