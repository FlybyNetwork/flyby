// A round of Roulette on real chains: chips, a ball that no chip could move, and its number on Stellar.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer } from "@thruputchain/client";
import { clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/roulette/index.js";
import { besideKept, check, digestOf, hex } from "../../apps/roulette/src/proof.ts";
import { Roulette } from "../../apps/roulette/src/roulette.ts";
import { closes, DOLLAR, due, roundAt, total } from "../../apps/roulette/src/table.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { allOf, readEvents } from "../src/tail.ts";
import { whole } from "../src/whole.ts";
import { shows } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const BANK = 5000n * DOLLAR;
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9680, blockMs: 10, report: () => {}, onError: console.error });
});
after(async () => {
  await session?.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(100)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("a round lands where it had to before any chip, pays, and is on Stellar", async () => {
  const { client } = session;
  const dollar = session.tokens.find(({ symbol }) => symbol === "TESTUSD")!.engine;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_roulette") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const { initialize, table, bank, owed, ball, laid, bet, takeBack, betsOf, collect, fund: fill } = Roulette.v0_1;
  const app = await deploy(session.wallet, engineCode("roulette"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, random: session.random, token: dollar } }));
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  const at = { client, address: app };
  await until("the table", async () => (await whole(() => table.view({ ...at, args: undefined }))).value);

  const players = [0, 1].map(() => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
  const held = async (of: number) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: dollar, args: { addr: players[of]!.account.address } }))).value;
  for (const [i, least] of [BANK + 100n * DOLLAR, 100n * DOLLAR].entries()) {
    await fund(session.wallet, players[i]!.account.address, 20n * TOKEN);
    await until("dollars", async () => (await held(i)) >= least || (await session.giveDollars(players[i]!.account.address).catch(() => {}), false));
    await run(players[i]!, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: 10n * BANK }));
  }
  await run(players[0]!, fill.invocation(app, gas(), { amount: BANK }), fill);

  // Early in a round, so that both bets are in time.
  const round = await until("a round", async () => { const { round, into } = roundAt(Date.now()); return into > 500 && into < 6000 && round; });
  const put = [[{ spot: 37n, amount: 2n * DOLLAR }], [{ spot: 38n, amount: 3n * DOLLAR }, { spot: 17n, amount: DOLLAR }]];
  const had = await Promise.all([held(0), held(1)]);
  for (const [i, bets] of put.entries()) await run(players[i]!, bet.invocation(app, gas(), { round: BigInt(round), bets }), bet);
  // One more chip, which comes back.
  await run(players[1]!, bet.invocation(app, gas(), { round: BigInt(round), bets: [{ spot: 17n, amount: 2n * DOLLAR }] }), bet);
  await run(players[1]!, takeBack.invocation(app, gas(), { round: BigInt(round), spot: 17n, amount: 2n * DOLLAR }), takeBack);
  const lies = async () => (await whole(() => laid.view({ ...at, args: { round: BigInt(round) } }))).value;
  await shows(async () => { const { players, pots } = await lies(); return [players, total(pots), pots[17]]; }, [2n, 6n * DOLLAR, DOLLAR]);
  const before = await lies();
  const landed = await until("the ball", async () => { const { value } = await whole(() => ball.view({ ...at, args: { round: BigInt(round) } })); return value?.stage === 2n && value; }, 40);
  assert.ok(Date.now() >= closes(round));
  const number = Number(landed.number);

  let [won, staked] = [0n, 0n];
  for (const [i, player] of players.entries()) {
    const bets = (await whole(() => betsOf.view({ ...at, args: { round: BigInt(round), player: player.account.address } }))).value;
    await run(player, collect.invocation(app, gas(), { round: BigInt(round), spots: put[i]!.map(({ spot }) => spot) }), collect);
    await shows(() => held(i), had[i]! - total(bets) + due(bets, number));
    [won, staked] = [won + due(bets, number), staked + total(bets)];
  }
  assert.deepEqual(await lies(), before, "the page still shows it while the ball runs");
  assert.equal((await whole(() => bank.view({ ...at, args: undefined }))).value, BANK + staked - won);
  assert.equal(staked, 6n * DOLLAR);

  const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
  const [asked, answered] = await until("the proof's events", async () => {
    const { events } = await readEvents(client, allOf([session.random]), 1n);
    const [asked] = events.flatMap((e) => RandomRequestEvent.decode(e.event) ?? []);
    const [answered] = events.flatMap((e) => RandomEvent.decode(e.event) ?? []);
    return asked && answered && ([asked, answered] as const);
  });
  const key = (await whole(() => FlybyRandom.v0_1.key.view({ client, address: session.random }))).value;
  assert.equal(await check(round, number, app, asked, answered, key), "only");

  await until("the number on Stellar", async () => { const last = (await home.last()).result.unwrap(); return last && Number(last.round) === round && last.numbers[0] === number; });
  // As of that ball, when nobody had collected yet.
  const amounts = async () => { const { bank, owed } = (await home.last()).result.unwrap()!; return [bank, owed]; };
  assert.deepEqual(await amounts(), [BANK + staked - won, won]);
  assert.equal((await whole(() => owed.view({ ...at, args: undefined }))).value, 0n);
  // It can come home, with what is owed by then, and leave again.
  await (await home.close()).signAndSend();
  await until("the table back on Stellar", async () => (await whole(() => table.view({ ...at, args: undefined }))).value === null);
  await until("its amounts", async () => String(await amounts()) === String([BANK + staked - won, 0n]));
  // The hash made here of the session's events is the one that the table sent.
  const kept = (await home.last()).result.unwrap()!;
  const there = { round: Number(kept.round), digest: hex(new Uint8Array(kept.digest)) };
  assert.equal(besideKept({ round, digest: await digestOf(asked, answered), is: "only" }, there), "same");
});
