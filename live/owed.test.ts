import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { budget } from "../apps/budget/src/budget.ts";
import { address, session } from "../apps/pretend.ts";
import { roulette, Roulette } from "../apps/roulette/src/roulette.ts";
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

test("what Roulette says that it owes players has to be what its rounds that are over come to", async (t) => {
  const { flyby } = session();
  const app = toBase58(address(1));
  // A win of 36 dollars, a void round with 2, and a bet of 5 on a ball that runs.
  const bets = ([[1n, 17, 1n], [2n, 3, 2n], [3n, 4, 5n]] as const).map(([round, spot, stake]) => ({ round, mine: Array.from({ length: 49 }, (_, i) => (i === spot ? stake * 10_000_000n : 0n)) }));
  const balls = [{ stage: 2n, number: 17n }, { stage: 3n, number: 0n }, { stage: 1n, number: 0n }];
  const { ball, bank, betsOf, owed } = Roulette.v0_1;
  const of = (view: { viewRequest(o: never): object }) => view.viewRequest({ address: address(1), args: { round: 1n, player: address(2) } } as never) as { method: object };
  /** Nothing is as a table from before it counted that. */
  let says: bigint | undefined;
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { addresses: ContractAddress[] }[] }) =>
      ({ events: toBase58(filters[0]!.addresses[0]!) === app ? bets.map(({ round }) => ({ event: round, blockHeight: 1n })) : [], nextCursor: null }),
    readViews: async ({ calls }: { calls: { request: { address: ContractAddress; calldata: Uint8Array }; method: object }[] }) => ({ results: calls.map(({ request, method }) => {
      const its = bets.findIndex(({ round }) => String(request.calldata) === String((ball.viewRequest({ address: address(1), args: { round } })).request.calldata)
        || String(request.calldata) === String(betsOf.viewRequest({ address: address(1), args: { round, player: address(2) } }).request.calldata));
      const value = method === of(ball).method ? balls[its] : method === of(betsOf).method ? bets[its]!.mine : method === of(bank).method ? 1000n * 10_000_000n
        : method === of(owed).method ? says ?? 0n : toBase58(request.address) === flyby.status.tokens[1]!.engine ? 1043n * 10_000_000n : 0n;
      if (method === of(owed).method && says === undefined) return { kind: "abort", exception: { kind: "unknown", selector: 1n, data: [] } };
      return { kind: "return", value };
    }) }),
  });
  t.mock.method(roulette.v0_1.BetEvent, "decode", (round: unknown) => ({ topics: { round, player: address(2) }, fields: {} }));
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  t.mock.method(process, "exit", () => undefined as never);
  const { argv } = process;
  process.env.VITE_GATEWAY = "http://127.0.0.1:1";
  process.argv = ["node", "owed.ts", `roulette=${app}`];
  t.after(() => { process.argv = argv; });
  await import(`./owed.ts?${says}`);
  assert.match(said[0]!, /^ok roulette .* holds 1,043\.0000000 TESTUSD, owes 1,043\.0000000$/);
  said.length = 0;
  says = 38n * 10_000_000n;
  await import(`./owed.ts?${says}`);
  assert.match(said[0]!, /^ok roulette .* holds 1,043\.0000000 TESTUSD, owes 1,043\.0000000$/);
  assert.equal(said.at(-1), "Every contract holds what it owes");
  says = 2n * 10_000_000n;
  await assert.rejects(import(`./owed.ts?${says}`), { message: "1 count wrongly what they owe" });
  assert.match(said.find((line) => line.startsWith("OFF"))!, /^OFF roulette .* says that it owes 2\.0000000, and what is open comes to 38\.0000000$/);
});
