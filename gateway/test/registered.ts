import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** Answers as a Stellar server on which operator 1 was registered at a hub, and nothing else happened. */
export function registered(hub: string) {
  const spec = (name: string, value: xdr.ScVal) => [xdr.ScVal.scvSymbol(name), value] as const;
  const event = {
    type: "contract", ledger: 20, ledgerClosedAt: "2026-12-28T11:55:00Z", contractId: hub, id: "0000000085899350016-0000000000", txHash: "00".repeat(32),
    operationIndex: 0, transactionIndex: 1, inSuccessfulContractCall: true,
    topic: spec("operator_registered", nativeToScVal(1, { type: "u32" })).map((v) => v.toXDR("base64")),
    value: nativeToScVal({ owner: new Address(Keypair.random().publicKey()) }).toXDR("base64"),
  };
  const page = { events: [event], cursor: event.id, latestLedger: 30, oldestLedger: 1, latestLedgerCloseTime: "0", oldestLedgerCloseTime: "0", ledgerRetentionWindow: 30 };
  return (body: string) => {
    const { id, method } = JSON.parse(body);
    return { jsonrpc: "2.0", id, result: method === "getHealth" ? { status: "healthy", latestLedger: 30, oldestLedger: 1, ledgerRetentionWindow: 30 } : page };
  };
}
