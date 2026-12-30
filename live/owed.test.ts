import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { budget } from "../apps/budget/src/budget.ts";
import { address, session } from "../apps/pretend.ts";
import { Exchange } from "../apps/exchange/src/exchange.ts";
import { Outgrow } from "../apps/outgrow/src/outgrow.ts";
import { predict, Predict } from "../apps/predict/src/predict.ts";
import { rounds, Predict as Rounds } from "../apps/predict/src/rounds.ts";
import { roulette, Roulette } from "../apps/roulette/src/roulette.ts";
import { stream } from "../apps/stream/src/stream.ts";
import { tapline, Tapline } from "../apps/tapline/src/tapline.ts";

test("what a budget and a stream owe is counted in XLM, and a contract that can't be read keeps no other from being checked", async (t) => {
  const [old, budgets, streams] = [address(1), address(2), address(4)].map(toBase58);
  const { flyby } = session();
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { addresses: ContractAddress[] }[] }) => {
      if (toBase58(filters[0]!.addresses[0]!) === old) throw Object.assign(new Error("expected 3 topics, got 2"), { code: "contractDecodeFailed" });
      const isOurs = [budgets, streams].includes(toBase58(filters[0]!.addresses[0]!));
      return { events: isOurs ? [{ event: {}, blockHeight: 1n }] : [], nextCursor: null, latestIndexedBlockHeight: 10n ** 12n };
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

test("a contract whose first events are gone isn't said to hold all that it owes", async (t) => {
  const app = toBase58(address(2));
  const { TOKEN } = sdk;
  let xlm = 5n * TOKEN;
  const { flyby } = session();
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async () => ({ events: [], nextCursor: null, latestIndexedBlockHeight: 10n ** 12n, oldestIndexedBlockHeight: 900n }),
    readViews: async ({ calls }: { calls: { request: { address: ContractAddress } }[] }) => ({ results: calls.map(({ request }) => ({ kind: "return", value: toBase58(request.address) === flyby.status.tokens[0]!.engine ? xlm : 2000n * TOKEN })) }),
  });
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  t.mock.method(process, "exit", () => undefined as never);
  const { argv } = process;
  process.env.VITE_GATEWAY = "http://127.0.0.1:1";
  process.argv = ["node", "owed.ts", `budget=${app}`];
  t.after(() => { process.argv = argv; });
  await assert.rejects(import(`./owed.ts?${"old"}`), { message: "1 may owe more than the session can still tell" });
  assert.match(said.find((line) => line.startsWith("OLD"))!, /^OLD budget .* from before block 900,/);
  // One that holds only what the faucet gave it with its storage.
  xlm = 0n;
  said.length = 0;
  await import(`./owed.ts?${"empty"}`);
  assert.match(said.join("\n"), /\+ 2,000\.0000000 from the faucet\n.*before block 900 are gone, .*\nEvery contract holds what it owes$/s);
});

test("what Roulette says that it owes players has to be what its rounds that are over come to", async (t) => {
  const { flyby } = session();
  const app = toBase58(address(1));
  // A win of 36 dollars, a void round with 2, and a bet of 5 on a ball that runs.
  const bets = ([[1n, 17, 1n], [2n, 3, 2n], [3n, 4, 5n]] as const).map(([round, spot, stake]) => ({ round, mine: Array.from({ length: 49 }, (_, i) => (i === spot ? stake * 10_000_000n : 0n)) }));
  const balls = [{ stage: 2n, number: 17n }, { stage: 3n, number: 0n }, { stage: 1n, number: 0n }];
  const { ball, bank, betsOf, owed } = Roulette.v0_1;
  const of = (view: { viewRequest(o: never): object }) => view.viewRequest({ address: address(1), args: { round: 1n, player: address(2) } } as never) as { method: object };
  let isCut = false;
  /** Nothing is as a table from before it counted that. */
  let says: bigint | undefined;
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { addresses: ContractAddress[] }[] }) =>
      ({ ...(isCut && { oldestIndexedBlockHeight: 900n }), events: toBase58(filters[0]!.addresses[0]!) === app ? bets.map(({ round }) => ({ event: round, blockHeight: 1n })) : [], nextCursor: null, latestIndexedBlockHeight: 10n ** 12n }),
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
  // It also owes for rounds whose events are gone.
  isCut = true;
  said.length = 0;
  says = 50n * 10_000_000n;
  await assert.rejects(import(`./owed.ts?${says}`), { message: "1 may owe more than the session can still tell" });
  says = 3n * 10_000_000n;
  await assert.rejects(import(`./owed.ts?${says}`), { message: "1 count wrongly what they owe" });
});

test("what Up or down owes is twice every open bet, and what the contract before it owes are its stakes", async (t) => {
  const { flyby } = session();
  const [now, before] = [address(1), address(4)];
  // One bet ended, and one of five XLM is open. A bet's event comes twice, the second time with its start price. Before it, somebody won 14 XLM and somebody's round isn't over.
  const five = 5n * sdk.TOKEN, bets = [{ id: 11n, stake: 7n * sdk.TOKEN }, { id: 12n, stake: five }];
  const stakes = [{ round: 1n, player: address(5), mine: [7n * sdk.TOKEN, 0n] }, { round: 2n, player: address(6), mine: [0n, five] }];
  let has = 1010n * sdk.TOKEN, says = 2n * five;
  const { bank, look, owed } = Predict.v0_1, { stakeOf, result } = Rounds.v0_1;
  const to = (view: { viewRequest(o: never): object }, args?: object) => (view.viewRequest({ address: now, args } as never) as { method: object }).method;
  const [askBank, askOwed, askLook] = [to(bank), to(owed), to(look, { player: address(2), after: 0n })];
  const [askStake, askResult] = [to(stakeOf, { round: 1n, player: address(5) }), to(result, { round: 1n })];
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { addresses: ContractAddress[]; kind?: string }[] }) => ({
      events: (({ bet: [...bets, ...bets], settle: bets.slice(0, 1), stake: stakes } as Record<string, object[]>)[filters[0]!.kind ?? ""] ?? []).map((event) => ({ event, blockHeight: 1n })), nextCursor: null, latestIndexedBlockHeight: 10n ** 12n,
    }),
    readViews: async ({ calls }: { calls: { request: { address: ContractAddress; calldata: Uint8Array }; method: object }[] }) => ({ results: calls.map(({ request, method }) => {
      const isRound = (n: number) => String(request.calldata) === String(stakeOf.viewRequest({ address: before, args: stakes[n]! }).request.calldata)
        || String(request.calldata) === String(result.viewRequest({ address: before, args: stakes[n]! }).request.calldata);
      const holds = toBase58(request.address) !== flyby.status.tokens[0]!.engine ? 0n : has;
      const value = method === askBank ? 1000n * sdk.TOKEN : method === askOwed ? says : method === askLook ? { bets: bets.slice(1) }
        : method === askStake ? stakes[isRound(0) ? 0 : 1]!.mine
        : method === askResult ? (isRound(0) ? { outcome: 0n, up: 7n * sdk.TOKEN, down: 7n * sdk.TOKEN } : null) : holds;
      return { kind: "return", value };
    }) }),
  });
  for (const [event, kind] of [[predict.v0_1.BetEvent, "bet"], [predict.v0_1.SettleEvent, "settle"], [rounds.v0_1.StakeEvent, "stake"]] as const) {
    t.mock.method(event as typeof predict.v0_1.BetEvent, "filter", ((options: object) => ({ ...options, kind })) as never);
    t.mock.method(event as typeof predict.v0_1.BetEvent, "decode", ((one: object) => ({ topics: { player: address(2) }, fields: kind === "stake" ? one : { bet: one } })) as never);
  }
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  t.mock.method(process, "exit", () => undefined as never);
  const { argv } = process;
  process.env.VITE_GATEWAY = "http://127.0.0.1:1";
  t.after(() => { process.argv = argv; });
  const run = (what: string) => import(`./owed.ts?${what}`);
  process.argv = ["node", "owed.ts", `predict=${toBase58(now)}`];
  await run("predict");
  assert.match(said[0]!, /^ok predict .* holds 1,010\.0000000 XLM, owes 1,010\.0000000$/);
  says = five;
  await assert.rejects(run("half"), { message: "1 count wrongly what they owe" });
  said.length = 0;
  has = 19n * sdk.TOKEN;
  process.argv = ["node", "owed.ts", `rounds=${toBase58(before)}`];
  await run("rounds");
  assert.match(said[0]!, /^ok rounds .* holds 19\.0000000 XLM, owes 19\.0000000$/);
});

test("what Tapline owes is its pool, both sides of each open column, and all that its open squares and waiting taps may win", async (t) => {
  const { flyby } = session();
  const app = address(1), [ann, bob] = [address(5), address(6)];
  const taps = [
    { column: 7n, row: 1n, player: ann }, { column: 8n, row: 2n, player: ann }, { column: 8n, row: 2n, player: ann },
    { column: 8n, row: 3n, player: bob }, { column: 8n, row: 4n, player: bob },
  ];
  // Ann's first square is over. One of her two taps on the other came back, and Bob's last one as well.
  const ends = [{ ...taps[0]!, counted: true }, { ...taps[1]!, counted: false }, { ...taps[4]!, counted: false }];
  const events = { TapEvent: taps, SettleEvent: ends, OpenEvent: [{ column: 7n }, { column: 8n }], CloseEvent: [{ column: 7n }] };
  const dollar = 10_000_000n;
  const { free, room, tapOf } = Tapline.v0_1;
  const answers = [
    [free.viewRequest({ address: app, args: undefined }), 900n * dollar],
    [room.viewRequest({ address: app, args: { column: 8n, isAbove: false } }), 20n * dollar],
    [room.viewRequest({ address: app, args: { column: 8n, isAbove: true } }), 13n * dollar],
    [tapOf.viewRequest({ address: app, args: taps[1]! }), { payout: 5n * dollar, waits: [] }],
    [tapOf.viewRequest({ address: app, args: taps[3]! }), { payout: 3n * dollar, waits: [{ payout: 2n * dollar }, { payout: 4n * dollar }] }],
    [tapOf.viewRequest({ address: app, args: taps[4]! }), null],
  ] as const;
  let has = 947n * dollar;
  const strange: string[] = [];
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, {
    getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
    getEvents: async ({ filters }: { filters: { kind?: keyof typeof events }[] }) =>
      ({ events: (events[filters[0]!.kind!] ?? []).map((event) => ({ event, blockHeight: 1n })), nextCursor: null, latestIndexedBlockHeight: 10n ** 12n }),
    readViews: async ({ calls }: { calls: { request: { address: ContractAddress; calldata: Uint8Array }; method: object }[] }) => ({ results: calls.map(({ request, method }) => {
      if (toBase58(request.address) !== toBase58(app)) return { kind: "return", value: toBase58(request.address) === flyby.status.tokens[1]!.engine ? has : 0n };
      const known = answers.find(([ask]) => ask.method === method && String(ask.request.calldata) === String(request.calldata));
      if (!known) strange.push(String(request.calldata));
      return { kind: "return", value: known?.[1] ?? 0n };
    }) }),
  });
  for (const kind of Object.keys(events) as (keyof typeof events)[]) {
    t.mock.method(tapline.v0_1[kind], "filter", ((options: object) => ({ ...options, kind })) as never);
    t.mock.method(tapline.v0_1[kind], "decode", ((fields: object) => ({ topics: {}, fields })) as never);
  }
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  t.mock.method(process, "exit", () => undefined as never);
  const { argv } = process;
  process.env.VITE_GATEWAY = "http://127.0.0.1:1";
  process.argv = ["node", "owed.ts", `tapline=${toBase58(app)}`];
  t.after(() => { process.argv = argv; });
  const run = (what: string) => import(`./owed.ts?${what}`);
  await run("tapline");
  assert.match(said[0]!, /^ok tapline .* holds 947\.0000000 TESTUSD, owes 947\.0000000$/);
  assert.deepEqual(strange, [], "nothing of what is over is asked");
  said.length = 0;
  has -= 1n;
  await assert.rejects(run("short"));
  assert.match(said[0]!, /tapline .* owes 947\.0000000.* 0\.0000001 MISSING/);
});

test("without a file of Tapline's XLM board the others are checked all the same, and another file has to be there", async (t) => {
  const { flyby } = session();
  Object.assign(flyby.status, { account: toBase58(address(3)) });
  Object.assign(flyby.client, { getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }), getEvents: async () => ({ events: [], nextCursor: null, latestIndexedBlockHeight: 10n ** 12n }), readViews: async ({ calls }: { calls: { method: unknown }[] }) => ({ results: calls.map(({ method }) => ({ kind: "return", value: method === Outgrow.v0_1.books ? { arena: 0n, dots: 0n, waiting: 0n, owed: 0n } : 0n })) }) });
  t.mock.method(Exchange.v0_1.config, "view", async () => ({ value: { lot: 1n } }));
  t.mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
  const said: string[] = [];
  t.mock.method(console, "log", (...words: unknown[]) => void said.push(words.join(" ")));
  t.mock.method(process, "exit", () => undefined as never);
  let missing = "market-xlm";
  t.mock.method(globalThis, "fetch", async (url: string) => (url.endsWith(`tapline/${missing}.json`) ? new Response("", { status: 404 }) : Response.json({ app: toBase58(address(2)) })));
  const { argv } = process;
  process.argv = ["node", "owed.ts"];
  const apps = ["exchange", "auction", "predict", "budget", "stream", "roulette", "coinflip", "outgrow", "tapline"];
  for (const app of apps) process.env[`VITE_${app.toUpperCase()}`] = `http://127.0.0.1:1/${app}`;
  t.after(() => {
    process.argv = argv;
    for (const app of apps) delete process.env[`VITE_${app.toUpperCase()}`];
  });
  await import(`./owed.ts?${"xlm"}`);
  assert.equal(said[0], "no XLM board on this session");
  assert.equal(said.at(-1), "Every contract that was looked at holds what it owes. Tapline's XLM board wasn't looked at, as http://127.0.0.1:1/tapline has no file of it");
  missing = "market";
  await assert.rejects(import(`./owed.ts?${"btc"}`), /tapline\/market\.json/);
});
