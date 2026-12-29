// Coin flip on real chains: stakes against the bank and against a person, what they pay, the count on Stellar, and the hour for a missing
// secret while the session or its timers are away.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { clientOptions, deploy, type Flyby, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/coinflip/index.js";
import { startHouse } from "../../apps/coinflip/house/house.ts";
import { Coinflip, coinflip } from "../../apps/coinflip/src/coinflip.ts";
import { hex, isHeads, link } from "../../apps/coinflip/src/flipper.ts";
import { past } from "../../apps/past.ts";
import "../../apps/pretend.ts";
import { Secrets } from "../../apps/secrets.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { shows, steady } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const [BANK, PURSE, STAKE] = [500n * TOKEN, 200n * TOKEN, 5n * TOKEN];
let session: Awaited<ReturnType<typeof startSession>>;
let isOn = false, isFull = false;

async function start() {
  session = await startSession({ dir, stellar: net, port: 9685, blockMs: 10, isFull: () => isFull, report: () => {}, onError: console.error });
  isOn = true;
}
async function stop() {
  isOn = false;
  await session.stop();
}
before(start);
after(async () => {
  if (isOn) await stop();
  rmSync(dir, { recursive: true, force: true });
});

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(100)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

/** A coin of its own on the session, without a bank. */
async function newCoin() {
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_coinflip") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const { initialize, look } = Coinflip.v0_1;
  const app = await deploy(session.wallet, engineCode("coinflip"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, random: session.random, token: xlm.engine } }));
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  await until("the coin", async () => (await whole(() => look.view({ client: session.client, address: app, args: { player: app, stakes: [] } }))).value.is_open);
  return { xlm, home, app };
}

/** Gives an account what its calls need and this much XLM, which the coin may take. */
async function supply(wallet: Wallet, app: ContractAddress, xlm: ContractAddress, amount: bigint) {
  await fund(session.wallet, wallet.account.address, 20n * TOKEN);
  assert.equal(await session.giveXlm(wallet.account.address, amount), true);
  await run(wallet, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: 10n * amount }));
}

const statusOf = () => ({ random: toBase58(session.random), tasks: toBase58(session.tasks), port: toBase58(session.port), network: net, hub: session.hub.options.contractId, operator: session.operator });

test("a flip pays whoever is right, a person comes before the bank, and what was won gets to Stellar with the count", async () => {
  const { client } = session;
  const { xlm, home, app } = await newCoin();
  const { look, bank, fund: fill, flip, leave, count, save } = Coinflip.v0_1;
  const { CountEvent, LandEvent } = coinflip.v0_1;
  const at = { client, address: app };
  const [keeper, alice, bob] = [0, 1, 2].map(() => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)))) as [Wallet, Wallet, Wallet];
  const seen = async () => (await whole(() => look.view({ ...at, args: { player: alice.account.address, stakes: [STAKE] } }))).value;

  const held = async (wallet: Wallet) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: xlm.engine, args: { addr: wallet.account.address } }))).value;
  const banked = async () => (await whole(() => bank.view({ ...at, args: undefined }))).value;
  for (const [wallet, amount] of [[keeper, BANK], [alice, PURSE], [bob, PURSE]] as const) await supply(wallet, app, xlm.engine, amount);
  await run(keeper, fill.invocation(app, gas(), { amount: BANK }), fill);

  const status = statusOf();
  const browsers = new Map<Wallet, Secrets>();
  for (const wallet of [alice, bob]) {
    const secrets = new Secrets({ client, status } as unknown as Flyby, app, `coin-${browsers.size}`);
    await secrets.readKey();
    browsers.set(wallet, secrets);
  }
  /** Puts the stake on a side with the hash of a secret. */
  const put = async (wallet: Wallet, heads: boolean, waits = false) => {
    const hash = await browsers.get(wallet)!.make();
    await run(wallet, flip.invocation(app, gas(), { heads, stake: STAKE, hash, waits }), flip);
    return hex(hash);
  };
  const reveal = (wallet: Wallet, tag: bigint) => browsers.get(wallet)!.open(tag, (...call) => run(wallet, ...call));
  const inTheAir = async (wallet: Wallet) => (await whole(() => look.view({ ...at, args: { player: wallet.account.address, stakes: [STAKE] } }))).value.flip;
  const landed = (hash: string) => until("the landing", async () => {
    const isIt = ({ flip }: { flip: { player: { hash: Uint8Array } } }) => hex(flip.player.hash) === hash;
    const all = await past(client, [LandEvent.filter({ addresses: [app] })], (e) => LandEvent.decode(e)?.fields, (some) => some.some(isIt));
    return all.find(isIt);
  });

  await shows(banked, BANK);

  // Until she has both won and lost.
  const outcomes = new Set<boolean>();
  let flips = 0n;
  for (; outcomes.size < 2; flips++) {
    assert.ok(flips < 30n, "the coin always lands on one side");
    const [had, was] = [await held(alice), await banked()];
    const hash = await put(alice, true);
    const tag = await until("the toss", async () => (await inTheAir(alice))?.tag);
    // Its stake is out until she opens her secret, whatever the operator answered.
    await shows(() => held(alice), had - STAKE);
    await reveal(alice, tag);
    const { heads, won: hasWon, flip: { rival } } = await landed(hash);
    assert.deepEqual([rival, hasWon], [null, heads]);
    const found = (await browsers.get(alice)!.check(tag, hash))!;
    assert.deepEqual([found.is, isHeads(found.number)], ["same", heads]);
    const won = heads ? STAKE : -STAKE;
    await shows(() => Promise.all([held(alice), banked()]), [had + won, was - won]);
    outcomes.add(heads!);
  }

  // Bob takes his stake back once, then waits for Alice.
  const [had, other, was] = [await held(alice), await held(bob), await banked()];
  await put(bob, false, true);
  await run(bob, leave.invocation(app, gas(), { heads: false, stake: STAKE }), leave);
  await shows(() => held(bob), other);
  const his = await put(bob, false, true);
  await shows(async () => (await seen()).seats.length, 1);
  const hers = await put(alice, true);
  const { tag } = (await until("the toss", () => inTheAir(alice)))!;
  await reveal(alice, tag);
  assert((await inTheAir(alice))?.tag === tag, "his secret is still missing");
  await reveal(bob, tag);
  const met = await landed(hers);
  flips++;
  assert.equal(toBase58(met.flip.rival!.address), toBase58(bob.account.address));
  const won = met.heads ? STAKE : -STAKE;
  await shows(() => Promise.all([held(alice), held(bob), banked()]), [had + won, other - won, was]);

  // One whose browser can't reach the session puts the secret on Stellar, and the coin lands all the same.
  const far = await put(alice, true);
  const { tag: its } = (await until("the toss", () => inTheAir(alice)))!;
  await assert.rejects(browsers.get(alice)!.open(its, async () => { throw new Error("No answer"); }), /It's on Stellar now/);
  await landed(far);
  flips++;
  assert.equal((await browsers.get(alice)!.check(its, far))!.is, "same");

  // The number behind it is the only one there could be, and both had a part in it.
  for (const [wallet, hash] of [[alice, hers], [bob, his]] as const) {
    const found = (await browsers.get(wallet)!.check(tag, hash))!;
    assert.deepEqual([found.is, isHeads(found.number), found.hashes], ["same", met.heads, [hers, his]]);
  }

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

test("the hour for a missing secret begins again after the session was off, its timer comes back, and without one the house's calls keep it going", async (t) => {
  const HOUR = 3_600_000, TIMER = 0n;
  const { xlm, app } = await newCoin();
  const seeds = [0, 1, 2].map(() => randomBytes(32));
  // As they come back after a restart, a browser with what it has kept.
  const people = () => {
    const client = steady(session.client);
    const [keeper, alice, house] = seeds.map((seed) => openWallet(session.client, Ed25519Signer.fromSeed(seed))) as [Wallet, Wallet, Wallet];
    const flyby = {
      client, wallet: (seed: Uint8Array) => openWallet(session.client, Ed25519Signer.fromSeed(seed)),
      status: { ...statusOf(), tokens: [{ symbol: "XLM", stellar: xlm.stellar, engine: toBase58(xlm.engine) }] },
    } as unknown as Flyby;
    return { client, keeper, alice, house, flyby, secrets: new Secrets(flyby, app, "coin-off") };
  };
  const { look, bank, fund: fill, flip, giveBack, ends } = Coinflip.v0_1;
  let now = people();
  // The house leaves a bank of this size alone.
  const enough = 1200n * TOKEN, player = now.alice.account.address;
  for (const [wallet, amount] of [[now.keeper, enough], [now.alice, PURSE], [now.house, TOKEN]] as const) await supply(wallet, app, xlm.engine, amount);
  await run(now.keeper, fill.invocation(app, gas(), { amount: enough }), fill);

  const at = () => ({ client: now.client, address: app });
  const ms = (time: bigint | null | undefined) => Number((time ?? 0n) / 1_000_000n);
  const over = async () => ms((await ends.view({ ...at(), args: { player } })).value);
  const due = async () => ms((await FlybyTasks.v0_1.task.view({ client: now.client, address: session.tasks, args: { app, tag: TIMER } })).value?.due);
  const inTheAir = async () => (await look.view({ ...at(), args: { player, stakes: [] } })).value.flip;
  const giveUp = () => run(now.keeper, giveBack.invocation(app, gas(), { player }), giveBack);
  /** When the timer was set anew within this time. */
  const beats = async (time: number) => {
    const found: number[] = [];
    let last = await due();
    for (const end = Date.now() + time; Date.now() < end; await sleep(100)) {
      const next = await due();
      if (next !== last) found.push(Date.now());
      last = next;
    }
    return found;
  };

  await now.secrets.readKey();
  await run(now.alice, flip.invocation(app, gas(), { heads: true, stake: STAKE, hash: await now.secrets.make(), waits: false }), flip);
  const { tag } = (await until("the toss", inTheAir))!;
  await until("the operator's part", async () => (await FlybyRandom.v0_1.sealed.view({ client: now.client, address: session.random, args: { app, tag } })).value?.answer);
  await giveUp();
  const first = await until("the hour", over);
  assert.ok((await beats(5000)).length >= 3, "its timer runs");

  await stop();
  await sleep(60_000);
  const back = Date.now();
  await start();
  now = people();
  // Nobody calls here.
  const second = await until("a new hour", async () => (await over()) !== first && over());
  t.diagnostic(`The session was back after ${Date.now() - back} ms, and the hour ends ${second - first} ms later than before`);
  assert.ok(second >= back + HOUR - 1000 && second <= Date.now() + HOUR + 2000, `${second - back - HOUR}`);
  assert.ok((await beats(5000)).length >= 3, "its timer runs again");
  assert.equal(await over(), second);

  // A full session runs no timers.
  isFull = true;
  await sleep(2000);
  const file = join(dir, "house.json");
  writeFileSync(file, JSON.stringify({ stellar: randomBytes(32).toString("hex"), engine: seeds[2]!.toString("hex"), app: toBase58(app) }));
  const said: { kind?: string; job?: string }[] = [];
  const from = Date.now();
  const leave = await startHouse(now.flyby, toBase58(app), file, (event) => said.push(event));
  const signs = [from, ...await beats(75_000), Date.now()];
  leave();
  const gaps = signs.slice(1).map((time, i) => time - signs[i]!);
  t.diagnostic(`Without the timer the house called after ${gaps} ms`);
  assert.ok(signs.length >= 5 && signs.length <= 10, "the calls are the house's, not the timer's");
  assert.ok(Math.max(...gaps) < 30_000);
  assert.deepEqual(said.filter(({ job }) => job === "lost" || job === "signs"), []);
  assert.equal(await over(), second, "the hour went on");

  // With nobody's calls it doesn't, so nobody loses a stake that way.
  await sleep(45_000);
  await giveUp();
  assert.ok((await until("another hour", async () => (await over()) !== second && over())) >= Date.now() + HOUR - 10_000);

  isFull = false;
  assert.ok((await beats(8000)).length >= 3, "its timer runs again");
  const held = async () => (await ERC20.v0_1.getBalanceOf.view({ client: now.client, address: xlm.engine, args: { addr: player } })).value;
  const banked = async () => (await bank.view({ ...at(), args: undefined })).value;
  assert.deepEqual([await held(), await banked()], [PURSE - STAKE, enough - STAKE]);
  await now.secrets.open(tag, (...call) => run(now.alice, ...call));
  await until("the landing", async () => !(await inTheAir()));
  const won = (await held()) > PURSE ? STAKE : -STAKE;
  await shows(() => Promise.all([held(), banked()]), [PURSE + won, enough - won]);
});

type Wallet = ReturnType<typeof openWallet>;
