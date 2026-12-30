// One record's trip through a session: Stellar, the fast engine, and back.
// Uses only what any app has: a gateway's address and the SDK.
// Usage: npm run example -- [gateway]

import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Address, Keypair, scValToNative } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import {
  clientOptions,
  deploy,
  engineAddress,
  gas,
  openFlyby,
  openHub,
  openRpc,
  randomSeed,
  run,
  toEngine,
  TOKEN,
  uploadCode,
} from "@flyby/sdk";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";

const flyby = await openFlyby(process.argv[2] ?? "http://127.0.0.1:8787");
const port = engineAddress(flyby.status.port);
const { network, hub: hubId, operator, tokens } = flyby.status;
const testnet = network.passphrase.startsWith("Test");
const rpc = openRpc(network);
const { sequence: startLedger } = await rpc.getLatestLedger();

const step = async <T>(what: string, work: () => Promise<T>) => {
  const start = performance.now();
  const value = await work();
  const took = performance.now() - start;
  console.log(`${what.padEnd(58)} ${took < 1000 ? `${took.toFixed(0)} ms` : `${(took / 1000).toFixed(1)} s`}`);
  return value;
};
const until = async (what: string, met: () => Promise<boolean>, seconds = 60) => {
  for (const end = Date.now() + seconds * 1000; !(await met()); await sleep(50)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
};

const user = Keypair.random();
const friend = Keypair.random();
const player = flyby.wallet(randomBytes(32));
const me = player.account.address;
await step("Faucet: a Stellar account and an engine account", async () => {
  await flyby.faucet(me, user.publicKey());
  await flyby.faucet(me, friend.publicKey());
});

console.log("\nDeploy the same app on both sides");
const onStellar = await step("  Stellar contract", async () => {
  const wasmHash = await uploadCode(network, user, readFileSync(new URL("../contracts/stellar/flyby_counter.wasm", import.meta.url)));
  const made = await StellarCounter.deploy(
    { hub: hubId, owner: user.publicKey() },
    { ...clientOptions(network, user), wasmHash },
  );
  const { contractId } = (await made.signAndSend()).result.options;
  // Not the client that `deploy` gives back: that one bids the least there is for a place in a ledger, and is left out of busy ones.
  return new StellarCounter({ ...clientOptions(network, user), contractId });
});
const appId = onStellar.options.contractId;
const code = readFileSync(new URL("../contracts/engine/flyby_counter.rv32a", import.meta.url));
const app = await step("  Engine contract", () =>
  deploy(player, code, 10n * TOKEN, (at) =>
    EngineCounter.v0_1.initialize.invocation(at, gas(), {
      config: {
        port,
        home: toEngine(appId),
        tasks: engineAddress(flyby.status.tasks),
        random: engineAddress(flyby.status.random),
      },
    }),
  ),
);
await step("  Point the first at the second", async () => {
  await (await onStellar.set_session({ operator, engine_app: app })).signAndSend();
});

const { count, increment, countEvery, roll, commit } = EngineCounter.v0_1;
const here = async (delegation: bigint) =>
  (await count.view({ client: flyby.client, address: app, args: { delegation } })).value;
const there = async () => (await onStellar.count({ user: user.publicKey() })).result.unwrap();
const hub = openHub(network, hubId, user);
const key = new Address(user.publicKey()).toScVal().toXdr();
const isAway = async () => Boolean((await hub.record({ app: appId, key })).result);

console.log("\nPlay on the engine");
const delegation = await step("  Hand the counter over", async () => {
  // A full session would send it straight back.
  await flyby.hasRoom();
  const tx = await onStellar.delegate({
    user: user.publicKey(),
    player: me,
  });
  const id = (await tx.signAndSend()).result.unwrap();
  const ask = { client: flyby.client, address: port, args: { delegation: id } };
  await until("the counter to arrive", async () =>
    Boolean((await FlybyPort.v0_1.delegation.view(ask)).value),
  );
  return id;
});
await step("  100 increments, one after the other", async () => {
  for (let i = 0; i < 100; i++) await run(player, increment.invocation(app, gas(), { delegation }));
});
await step("  20 more by a timer, one every 50 ms", async () => {
  await run(player, countEvery.invocation(app, gas(), { delegation, ms: 50n, times: 20n }));
  await until("the timer", async () => (await here(delegation)) >= 120n);
});
await step("  A roll of the die", async () => {
  await run(player, roll.invocation(app, gas(), { delegation, seed: randomSeed() }));
  await until("the die", async () => (await here(delegation)) > 120n);
});
const total = await here(delegation);

console.log("\nSettle on Stellar");
await step(`  Commit ${total} to Stellar`, async () => {
  await run(player, commit.invocation(app, gas(), { delegation }));
  const why = "the commit. If the session has a council, its members may have to catch up first";
  const slow = setTimeout(() => console.log(`  Still waiting for ${why}`), 20_000);
  await until(why, async () => (await there()) === total, 180).finally(() => clearTimeout(slow));
});
await step("  Hand the counter back", async () => {
  await (await onStellar.request_undelegation({ user: user.publicKey() })).signAndSend();
  await until("the hand-back", async () => !(await isAway()));
});
if ((await there()) !== total) throw new Error("The count changed on its way home");

console.log("\nTokens");
const token = tokens[0]!;
const xlm = engineAddress(token.engine);
await step("  Deposit 50 XLM", async () => {
  await flyby.deposit(user, token.stellar, me, 50n * TOKEN);
  await until("the credit", async () => (await flyby.balance(xlm, me)) === 50n * TOKEN);
});
await step("  Cash 20 XLM out to a friend", async () => {
  const { receipt } = await flyby.withdraw(player, xlm, friend.publicKey(), 20n * TOKEN);
  await flyby.paidOut(xlm, receipt);
});

console.log(`\nHub ${hubId}\nApp ${appId}\nPlayer ${toBase58(me)}\n`);
const events: Awaited<ReturnType<typeof rpc.getEvents>>["events"] = [];
const [filters, limit] = [[{ type: "contract" as const, contractIds: [hubId] }], 100];
for (let cursor: string | undefined, isLast = false; !isLast; ) {
  const page = await rpc.getEvents(cursor ? { filters, limit, cursor } : { filters, limit, startLedger });
  events.push(...page.events);
  cursor = page.cursor;
  isLast = page.events.length < limit;
}
const link = (tx: string) => (testnet ? `https://testnet.stellarindex.io/transactions/${tx}` : tx);
// A public session's hub serves other apps at the same time.
const isOurs = (e: (typeof events)[number]) =>
  e.topic.some((t) => scValToNative(t) === appId) || Buffer.from(me).equals(scValToNative(e.value).player ?? Buffer.alloc(0));
for (const e of events.filter(isOurs)) {
  console.log(`${String(scValToNative(e.topic[0]!)).padEnd(24)} ${link(e.txHash)}`);
}
