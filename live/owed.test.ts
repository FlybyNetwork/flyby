import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { budget } from "../apps/budget/src/budget.ts";
import { address, session } from "../apps/pretend.ts";
import { stream } from "../apps/stream/src/stream.ts";

test("what a budget and a stream owe is counted in XLM, and a contract that can't be read keeps no other from being checked", async (t) => {
  const [old, budgets, streams] = [address(1), address(2), address(4)].map(toBase58);
  const { flyby } = session();
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { addresses: ContractAddress[] }[] }) => {
      if (toBase58(filters[0]!.addresses[0]!) === old) throw Object.assign(new Error("expected 3 topics, got 2"), { code: "contractDecodeFailed" });
      const isOurs = [budgets, streams].includes(toBase58(filters[0]!.addresses[0]!));
      return { events: isOurs ? [{ event: {}, blockHeight: 1n }] : [], nextCursor: null };
    },
    readViews: async ({ calls }: { calls: { request: { address: ContractAddress } }[] }) => ({ results: calls.map(({ request: { address } }) => ({ kind: "return", value: values[toBase58(address)] })) }),
  });
  // Both hold five XLM and no TESTUSD.
  const values: Record<string, unknown> = {
    [flyby.status.tokens[0]!.engine]: 50_000_000n, [flyby.status.tokens[1]!.engine]: 0n,
    [budgets!]: { over: false, left: 30_000_000n }, [streams!]: { over: false, left: 30_000_000n, owed: 10_000_000n },
  };
  t.mock.method(budget.v0_1.FundEvent, "decode", () => ({ topics: { budget: 1n }, fields: {} }));
  t.mock.method(stream.v0_1.FundEvent, "decode", () => ({ topics: { stream: 1n }, fields: {} }));
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  const { argv } = process;
  process.env.VITE_GATEWAY = "http://127.0.0.1:1";
  process.argv = ["node", "owed.ts", `budget=${old}`, `budget=${budgets}`, `stream=${streams}`];
  t.after(() => { process.argv = argv; });
  await assert.rejects(import("./owed.ts"), { message: "1 could not be read" });
  assert.match(said[0]!, /^UNREAD budget .* is from other code than this/);
  assert.match(said[1]!, /^ok budget .* holds 5\.0000000 XLM, owes 3\.0000000/);
  assert.match(said[3]!, /^ok stream .* holds 5\.0000000 XLM, owes 4\.0000000/);
});
