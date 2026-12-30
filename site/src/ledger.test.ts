import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { NETWORKS } from "@flyby/sdk";
import { BACK, type Entry, readHub } from "./ledger.ts";

test("every event of one operator is taken once, over pages and a failed read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = Array.from({ length: 450 }, (_, i) => ({
    id: String(i).padStart(6, "0"),
    ledger: 1000 + i,
    ledgerClosedAt: "2026-12-23T00:00:00Z",
    txHash: String(i),
    topic: [nativeToScVal("committed", { type: "symbol" }), nativeToScVal(i % 5 ? 1 : 2, { type: "u32" })],
    value: nativeToScVal({}),
  }));
  const taken: Entry[] = [];
  let reads = 0;
  await new Promise<void>((done) => {
    const rpc = {
      getHealth: async () => ({ oldestLedger: 1, latestLedger: 1500 }),
      getEvents: ({ cursor }: { cursor?: string }) => {
        reads++;
        // The fourth read fails, so the next ones start over.
        if (reads === 4) return Promise.reject(new Error("down"));
        if (reads === 8) {
          done();
          return new Promise(() => {});
        }
        const from = cursor ? Number(cursor) : 0;
        const page = events.slice(from, from + 200);
        return Promise.resolve({ events: page, cursor: String(from + page.length), latestLedger: 1500 });
      },
    };
    const take = (entries: Entry[]) => taken.push(...entries);
    void readHub({ network: NETWORKS.local, hub: "C", operator: 1 }, take, rpc as never);
    const turn = () => {
      if (reads === 8) return;
      t.mock.timers.tick(2500);
      setImmediate(turn);
    };
    turn();
  });
  assert.equal(taken.length, 360);
  assert.equal(new Set(taken.map((e) => e.id)).size, 360);
});

test("the pages count what the explorer shows in ledgers, as an hour has more of them on a quicker network", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const page of ["explorer.ts", "../explorer/index.html", "../status/index.html", "../docs/local/index.html"]) assert.doesNotMatch(read(page), /last hour/i, page);
  for (const page of ["../explorer/index.html", "../status/index.html", "../docs/local/index.html"]) assert.match(read(page), new RegExp(`last ${BACK} ledgers`, "i"), page);
});
