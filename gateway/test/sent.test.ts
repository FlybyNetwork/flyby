import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { type Client, standIn } from "@flyby/sdk";
import { flyby_engine, thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import { withPayers } from "../src/sent.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as never;

test("whoever paid is found for each of thousands of payouts, and an engine that is behind is asked again", async (t) => {
  t.after(() => mock.restoreAll());
  const { TransferEvent } = thruput_erc20_if.v0_1.events, { ExitEvent } = flyby_engine.v0_1;
  for (const [name, kind] of Object.entries({ TransferEvent, ExitEvent })) mock.method(kind, "decode", (e: any) => (e.name === name ? e : null));
  const token = { stellar: "USD", engine: address(200) };
  const to = Keypair.random().publicKey(), player = standIn(to);
  // Each makes two events, and one read stops after 5,000. Of the next block only the first half is out.
  const exits = Array.from({ length: 4000 }, (_, i) => ({ token: "USD", player, to, amount: 1n, total: BigInt(i + 1) }));
  const events = exits.flatMap(({ total }, i) => {
    const blockHeight = BigInt(1 + Math.floor(i / 100));
    const of = (name: string, topics: object, fields: object) => ({ blockHeight, event: { address: token.engine, name, topics, fields } });
    return [of("TransferEvent", { from: address(1 + (i % 7)), to: player }, { amount: 1n }), of("ExitEvent", { player }, { to: null, total, amount: 1n })];
  });
  let tip = 40n;
  const client = {
    async getEvents({ cursor, start, limit }: any) {
      const from = cursor ? Number(cursor) : events.findIndex((e) => e.blockHeight >= start.anchor.blockHeight);
      const some = from < 0 ? [] : events.slice(from, from + limit), next = from + some.length;
      return { events: some, latestIndexedBlockHeight: tip, nextCursor: some.length && next < events.length ? String(next) : null };
    },
  } as unknown as Client;
  const found = await withPayers(client, [token], exits, 1n, 40n);
  assert.deepEqual(found.map(({ payer }) => payer?.[0]), exits.map((_, i) => 1 + (i % 7)));
  tip = 0n;
  await assert.rejects(withPayers(client, [token], exits, 41n, 42n), /is at block 0/);
});
