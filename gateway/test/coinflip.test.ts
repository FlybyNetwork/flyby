// Coin flip on real chains: stakes against the bank and against a person, what they pay, and the count on Stellar.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { checkRandom, clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, randomSeed, run, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/coinflip/index.js";
import { Coinflip, coinflip } from "../../apps/coinflip/src/coinflip.ts";
import { hex, isHeads, link, seedOf } from "../../apps/coinflip/src/flipper.ts";
import { nextRequest, NO_SEED } from "../../apps/draws.ts";
import { past } from "../../apps/past.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { shows } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const [BANK, PURSE, STAKE] = [500n * TOKEN, 200n * TOKEN, 5n * TOKEN];
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9685, blockMs: 10, report: () => {}, onError: console.error });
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

test("a flip pays whoever is right, a person comes before the bank, and what was won gets to Stellar with the count", async () => {
  const { client } = session;
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_coinflip") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const { initialize, look, bank, fund: fill, flip, leave, count, save } = Coinflip.v0_1;
  const { CountEvent, LandEvent } = coinflip.v0_1;
  const app = await deploy(session.wallet, engineCode("coinflip"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), random: session.random, token: xlm.engine } }));
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  const at = { client, address: app };
  const [keeper, alice, bob] = [0, 1, 2].map(() => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)))) as [Wallet, Wallet, Wallet];
  const seen = async () => (await whole(() => look.view({ ...at, args: { player: alice.account.address, stakes: [STAKE] } }))).value;
  await until("the coin", async () => (await seen()).is_open);

  const held = async (wallet: Wallet) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: xlm.engine, args: { addr: wallet.account.address } }))).value;
  const banked = async () => (await whole(() => bank.view({ ...at, args: undefined }))).value;
  for (const [wallet, amount] of [[keeper, BANK], [alice, PURSE], [bob, PURSE]] as const) {
    await fund(session.wallet, wallet.account.address, 20n * TOKEN);
    assert.equal(await session.giveXlm(wallet.account.address, amount), true);
    await run(wallet, ERC20.v0_1.adjustAllowance.invocation(xlm.engine, gas(), { spender: app, difference: 10n * BANK }));
  }
  await run(keeper, fill.invocation(app, gas(), { amount: BANK }), fill);

  /** Puts the stake on a side, and gives what the coin came to. */
  const put = async (wallet: Wallet, heads: boolean, waits = false) => {
    const seed = randomSeed();
    await run(wallet, flip.invocation(app, gas(), { heads, stake: STAKE, seed, waits }), flip);
    return hex(seed);
  };
  const landed = (seed: string) => until("the landing", async () => {
    const isIt = ({ flip }: { flip: { player: { seed: Uint8Array } } }) => hex(flip.player.seed) === seed;
    const all = await past(client, [LandEvent.filter({ addresses: [app] })], (e) => LandEvent.decode(e)?.fields, (some) => some.some(isIt));
    return all.find(isIt);
  });

  const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
  const about = { addresses: [session.random], topics: { app } };
  const requestOf = async (seed: string) =>
    (await past(client, [RandomRequestEvent.filter(about)], (e) => RandomRequestEvent.decode(e)?.fields, (some) => some.some((one) => hex(one.seed) === seed))).find((one) => hex(one.seed) === seed);

  await shows(banked, BANK);

  // Until she has both won and lost.
  const outcomes = new Set<boolean>();
  let flips = 0n;
  for (; outcomes.size < 2; flips++) {
    assert.ok(flips < 30n, "the coin always lands on one side");
    const [had, was] = [await held(alice), await banked()];
    // What the page asks for before it sends the seed is the request that comes.
    const slot = await nextRequest((signal) => whole(() => flip.view({ ...at, args: { heads: true, stake: STAKE, seed: NO_SEED, waits: false }, caller: alice.account.address, signal })));
    const seed = await put(alice, true);
    const { heads, flip: { rival } } = await landed(seed);
    assert.equal(rival, null);
    const { tag, count } = (await requestOf(seed))!;
    assert.deepEqual([slot, count], [{ tag, count }, flips + 1n]);
    const won = heads ? STAKE : -STAKE;
    await shows(() => Promise.all([held(alice), banked()]), [had + won, was - won]);
    outcomes.add(heads!);
  }

  // Bob takes his stake back once, then waits for Alice.
  const [had, other, was] = [await held(alice), await held(bob), await banked()];
  await put(bob, false, true);
  await run(bob, leave.invocation(app, gas(), { heads: false, stake: STAKE }), leave);
  await shows(() => held(bob), other);
  await put(bob, false, true);
  await shows(async () => (await seen()).seats.length, 1);
  const met = await landed(await put(alice, true));
  flips++;
  assert.equal(toBase58(met.flip.rival!.address), toBase58(bob.account.address));
  const won = met.heads ? STAKE : -STAKE;
  await shows(() => Promise.all([held(alice), held(bob), banked()]), [had + won, other - won, was]);

  // The number behind it is the only one there could be, and both had a part in it.
  const newest = async <T>(event: { filter(of: typeof about): never; decode(e: never): T | null }) =>
    (await past(client, [event.filter(about)], (e) => event.decode(e as never) ?? undefined, () => true))[0]!;
  const [asked, answered] = [await newest(RandomRequestEvent as never) as never, await newest(RandomEvent as never) as never];
  const { seed } = (asked as { fields: { seed: Uint8Array } }).fields, { value } = (answered as { fields: { value: Uint8Array } }).fields;
  assert.deepEqual([hex(seed), isHeads(value)], [hex(seedOf(met.flip)), met.heads]);
  assert.equal(await checkRandom(asked, answered, (await whole(() => FlybyRandom.v0_1.key.view({ client, address: session.random }))).value), true);

  // What Alice has leaves for an account on Stellar.
  const to = Keypair.random().publicKey();
  await friendbot(net, to);
  const amount = await held(alice);
  await run(alice, FlybyToken.v0_1.exit.invocation(xlm.engine, gas(), { to: toEngine(to), amount }));
  const paid = { operator: session.operator, token: xlm.stellar, player: alice.account.address as unknown as Buffer, to };
  await until("the cash-out", async () => (await session.hub.paid(paid)).result === amount);

  // Play has stopped, so somebody has to ask for the flips since the first minute's count.
  assert.equal((await whole(() => count.view({ ...at, args: undefined }))).value!.flips, flips);
  await until("the count on Stellar", async () => {
    await run(keeper, save.invocation(app, gas()), save);
    await sleep(2000);
    return (await home.count()).result.unwrap()?.flips === flips;
  }, 150);
  // Whoever has the session's events comes to the same hash.
  const all = await past(client, [CountEvent.filter({ addresses: [app] })], (e) => CountEvent.decode(e)?.fields, () => false);
  const hash = all.reverse().reduce<Uint8Array>((before, one) => link(before, one.flip, one.value), new Uint8Array(32));
  assert.equal(all.length, Number(flips));
  assert.equal(hex((await home.count()).result.unwrap()!.hash), hex(hash));
});

type Wallet = ReturnType<typeof openWallet>;
