import assert from "node:assert/strict";
import { test } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { Player } from "./player.ts";
import { tapline } from "./tapline.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

const store = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
};
Object.assign(globalThis, { localStorage });

test("bets settled more than a page ago do not come back as open", async () => {
  // 120 taps, 20 to a column. All but the last three are settled, latest first.
  const made = (kind: "TapEvent" | "SettleEvent", rows: number[], from: number) =>
    rows.map((i, n) => {
      const { topics: wanted } = tapline.v0_1[kind].filter({ addresses: [address(1)], topics: { player: address(2) } });
      const data = new CxsWriter();
      data.writeUint64(BigInt(1000 + Math.floor(i / 20)));
      data.writeUint64(BigInt(i));
      data.writeInt128(10n);
      data.writeInt128(30n);
      const event = { topics: [wanted!.topic0![0]!, wanted!.topic1![0]!], data: data.finish() };
      return { event, blockHeight: BigInt(from + n) };
    }).reverse();
  const rows = Array.from({ length: 120 }, (_, i) => i);
  const logs = [made("TapEvent", rows, 100), made("SettleEvent", rows.slice(0, 117).reverse(), 230)];
  const names = logs.map(([first]) => toBase58(first!.event.topics[0] as ContractAddress));
  const flyby = {
    status: { hub: "hub", tokens: [{ engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(2) } }),
    client: {
      getEvents: async ({ filters, cursor }: { filters: { topics: { topic0: ContractAddress[] } }[]; cursor?: string }) => {
        const log = logs[names.indexOf(toBase58(filters[0]!.topics.topic0[0]!))]!;
        const from = Number(cursor ?? 0);
        return { events: log.slice(from, from + 50), nextCursor: from + 50 < log.length ? String(from + 50) : null };
      },
    },
  } as unknown as Flyby;

  const [taps, settlements] = await new Player(flyby, address(1)).history();
  const done = new Set(settlements!.map((e) => e.fields.row));
  assert.deepEqual(taps!.map((e) => e.fields.row).filter((row) => !done.has(row)), [117n, 118n, 119n]);
});

test("a balance read after a change is never from before it", async () => {
  const asked: (bigint | undefined)[] = [];
  const flyby = {
    status: { hub: "hub", tokens: [{ engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(2) } }),
    balance: async (_token: unknown, _player: unknown, since?: bigint) => (asked.push(since), 0n),
  } as unknown as Flyby;
  const player = new Player(flyby, address(1));
  player.changed(9n);
  player.changed(7n);
  await player.balance();
  assert.deepEqual(asked, [9n]);
});
