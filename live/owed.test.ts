import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, session } from "../apps/pretend.ts";

test("a contract that can't be read doesn't keep the others from being checked, and the check still fails", async (t) => {
  const [old, other] = [address(1), address(2)].map(toBase58);
  const { flyby } = session();
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { addresses: ContractAddress[] }[] }) => {
      if (toBase58(filters[0]!.addresses[0]!) === old) throw Object.assign(new Error("expected 3 topics, got 2"), { code: "contractDecodeFailed" });
      return { events: [], nextCursor: null };
    },
    // It holds five XLM and owes nothing.
    readViews: async ({ calls }: { calls: object[] }) => ({ results: calls.map((_, i) => ({ kind: "return", value: i ? 0n : 50_000_000n })) }),
  });
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  const { argv } = process;
  process.env.VITE_GATEWAY = "http://127.0.0.1:1";
  process.argv = ["node", "owed.ts", `budget=${old}`, `stream=${other}`];
  t.after(() => { process.argv = argv; });
  await assert.rejects(import("./owed.ts"), { message: "1 could not be read" });
  assert.match(said[0]!, /^UNREAD budget .* is from other code than this/);
  assert.match(said[1]!, /^ok stream .* holds 5\.0000000 XLM, owes 0\.0000000/);
});
