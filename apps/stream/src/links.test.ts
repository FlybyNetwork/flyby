import assert from "node:assert/strict";
import { test } from "node:test";
import { type Flyby, openHub } from "@flyby/sdk";
import { Keypair, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";
import { address } from "../../pretend.ts";
import { linksOf, type Server } from "./links.ts";

const [hub, home, token] = [5, 6, 7].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string, string];
const network = { passphrase: "Test", rpcUrl: "https://rpc.test" };
const status = { network, hub, operator: 1 } as Flyby["status"];
const [worker, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const app = address(1);
const LEDGER_MS = 5000, LAST = 200_000, NOW = 1_800_000_000_000;
const ledgerOf = (ms: number) => LAST - Math.floor((NOW - ms) / LEDGER_MS);

const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" }), i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const bytes = (value: Uint8Array) => nativeToScVal(value, { type: "bytes" }), account = (value: string) => nativeToScVal(value, { type: "address" });
const map = (fields: Record<string, xdr.ScVal>) => xdr.ScVal.scvMap(Object.keys(fields).sort().map((key) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: fields[key]! })));
interface Written { name: string; at: number; txHash: string; topics: xdr.ScVal[]; value: xdr.ScVal }
const operator = nativeToScVal(1, { type: "u32" });
const delegated = (arrival: bigint, at: number, txHash: string): Written =>
  ({ name: "Delegated", at, txHash, topics: [operator, account(home)], value: map({ arrival: u64(arrival), engine_app: bytes(app), key: bytes(new Uint8Array(1)), state: bytes(new Uint8Array(1)), data: bytes(new Uint8Array(1)) }) });
const cashedOut = (player: Uint8Array, to: string, total: bigint, at: number, txHash: string): Written =>
  ({ name: "CashedOut", at, txHash, topics: [operator, account(token)], value: map({ player: bytes(player), to: account(to), amount: i128(1n), total: i128(total) }) });
const committed = (delegation: bigint, released: boolean, at: number, txHash: string): Written =>
  ({ name: "Committed", at, txHash, topics: [operator, account(home)], value: map({ key: bytes(new Uint8Array(1)), delegation: u64(delegation), number: u64(1n), released: nativeToScVal(released) }) });

/** Stellar's server, which looks through `span` ledgers for each answer. */
function server(written: Written[], span = 10_000) {
  let calls = 0;
  const has = {
    getTransaction: async () => ({ latestLedger: LAST, oldestLedger: LAST - 120_960, latestLedgerCloseTime: NOW / 1000, oldestLedgerCloseTime: (NOW - 120_960 * LEDGER_MS) / 1000 }),
    getEvents: async ({ filters, startLedger, cursor }: { filters: { topics: string[][] }[]; startLedger?: number; cursor?: string }) => {
      calls++;
      const from = cursor ? Number(cursor) : startLedger!, to = Math.min(from + span, LAST);
      const [name] = filters[0]!.topics[0]!;
      const events = written.filter((one) => ledgerOf(one.at) >= from && ledgerOf(one.at) < to && name === symbolOf(one.name))
        .map((one) => ({ topic: [xdr.ScVal.fromXDR(name!, "base64"), ...one.topics], value: one.value, txHash: one.txHash }));
      return { events, cursor: String(to) };
    },
  };
  return { has: has as unknown as Server, calls: () => calls };
}
const symbolOf = (name: string) => openHub(network as never, hub).spec.eventTopicFilter(name, {})[0];

const ns = (ms: number) => BigInt(ms) * 1_000_000n;
const HOUR = 3_600_000;
/** It ran for an hour, and was over three hours ago. */
const [began, since] = [NOW - 4 * HOUR, NOW - 3 * HOUR];
const over = { id: 9n, to: worker, ends: ns(since), time: ns(HOUR), since: ns(since), over: true };

test("a stream's terms, payment and end are found among those of others", async () => {
  const { has } = server([
    delegated(8n, began - 60_000, "another's terms"), delegated(9n, began - 30_000, "terms"),
    cashedOut(address(2), worker, 90n, since + 5000, "another app's"), cashedOut(app, other, 90n, since + 5000, "another worker's"),
    cashedOut(app, worker, 49n, since + 5000, "an earlier payment"), cashedOut(app, worker, 50n, since + 10_000, "payment"), cashedOut(app, worker, 60n, since + 20_000, "a later one"),
    committed(8n, true, since + 5000, "another's end"), committed(9n, false, since + 5000, "a commit"), committed(9n, true, since + 10_000, "end"),
  ]);
  assert.deepEqual(await linksOf(status, { home, app }, over, 50n, has), { terms: "terms", payout: "payment", end: "end" });
  // While it runs, nobody asks for its end.
  assert.deepEqual(await linksOf(status, { home, app }, { ...over, over: false }, undefined, has), { terms: "terms" });
});

test("a payment before a pause is found, though the pay went on after it, and not another stream's later one", async () => {
  const { has } = server([cashedOut(app, worker, 50n, began + 60_000, "payment"), cashedOut(app, worker, 90n, since + 5000, "another stream's")]);
  assert.deepEqual(await linksOf(status, { home, app }, { ...over, over: false }, 50n, has), { payout: "payment" });
});

test("a payment in parts is the one that brought the last of it", async () => {
  const parts = [cashedOut(app, worker, 50n, since + 5000, "a part"), cashedOut(app, worker, 50n, since + 24 * 60_000, "the rest")];
  const { has } = server([...parts, cashedOut(app, worker, 90n, since + 50 * 60_000, "another stream's")], 200);
  assert.deepEqual(await linksOf(status, { home, app }, over, 50n, has), { payout: "the rest" });
});

test("one payment that brings two streams' pay at once counts for both", async () => {
  const { has } = server([cashedOut(app, worker, 60n, since + 5000, "both")]);
  assert.deepEqual(await linksOf(status, { home, app }, over, 50n, has), { payout: "both" });
});

test("a payment long after the last pay is found some pages on, and what Stellar forgot is left out", async () => {
  const late = server([cashedOut(app, worker, 50n, NOW - 60_000, "payment")], 700);
  assert.deepEqual(await linksOf(status, { home, app }, over, 50n, late.has), { payout: "payment" });
  const old = { ...over, ends: ns(NOW - 9 * 24 * HOUR), since: ns(NOW - 9 * 24 * HOUR), over: true };
  const none = server([]);
  assert.deepEqual(await linksOf(status, { home, app }, old, 50n, none.has), {});
  assert(none.calls() <= 24);
});
