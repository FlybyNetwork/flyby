import type { rpc } from "@stellar/stellar-sdk";

/** A ledger as Stellar's server tells of it, closed at this time by the validator whose key is all `by`. */
export const ledger = (sequence: number, closedMs: number, by = 9) => ({ sequence, closedMs, by, transactions: new Uint8Array(32).fill(sequence) as Uint8Array });

/** Stellar's server with these ledgers, the newest last. It counts how often it was asked for older ones. */
export function serverOf(ledgers: ReturnType<typeof ledger>[], asked = { times: 0 }) {
  const header = ({ sequence, closedMs, by, transactions }: ReturnType<typeof ledger>) => ({
    ledgerSeq: sequence,
    scpValue: {
      txSetHash: { value: transactions }, closeTime: BigInt(Math.floor(closedMs / 1000)),
      ext: { type: "stellarValueSignedMs", signedMsValue: { closeTimeMs: BigInt(closedMs), lcValueSignature: { nodeId: { ed25519: { value: new Uint8Array(32).fill(by) } }, signature: { value: new Uint8Array(64) } } } },
    },
  });
  return {
    getLatestLedger: async () => ({ headerXdr: header(ledgers.at(-1)!) }),
    getLedgers: async ({ startLedger, pagination }: { startLedger: number; pagination: { limit: number } }) => {
      asked.times++;
      const from = ledgers.findIndex(({ sequence }) => sequence === startLedger);
      if (from < 0) throw new Error("startLedger must be between the oldest ledger and the latest ledger");
      return { ledgers: ledgers.slice(from, from + pagination.limit).map((one) => ({ ledgerCloseTime: String(Math.floor(one.closedMs / 1000)), headerXdr: { header: header(one) } })) };
    },
  } as unknown as Pick<rpc.Server, "getLatestLedger" | "getLedgers">;
}
