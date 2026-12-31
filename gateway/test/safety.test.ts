// What an operator can do about a stolen key, a long absence and a lost folder, on a real session.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { FlybyRandom, flyby_engine as random_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { checkSealed, clientOptions, dueTo, engineAddress, friendbot, fund, gas, leave, NETWORKS, openRpc, openWallet, randomKeyOf, randomSecret, randomSeed, run, standIn, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { ledgerOf, restoreCopy, saveCopy } from "../src/backup.ts";
import { asOwner } from "../src/operator.ts";
import { sentIn, toStellar, withPayers } from "../src/sent.ts";
import { accountsIn, checkRecords, startSession } from "../src/session.ts";
import { allOf, readEvents } from "../src/tail.ts";
import { toText } from "../src/text.ts";
import { whole } from "../src/whole.ts";
import { quickHub } from "./quick.ts";

const net = NETWORKS.local;
const { RandomEvent, RandomRequestEvent } = random_engine.v0_1;
const log: any[] = [];

async function until(what: string, read: () => unknown, seconds = 240) {
  for (const end = Date.now() + seconds * 1000; !(await read()); await sleep(200)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}; ${toText(log.slice(-6)).slice(0, 2500)}`);
  }
}

test("an owner limits, pauses and hands over, the session outlives a long absence and a lost folder, and its player leaves without it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-safety-"));
  const dir = join(root, "session");
  let session: Awaited<ReturnType<typeof startSession>> | undefined;
  t.after(async () => {
    await session?.stop();
    mock.restoreAll();
    rmSync(root, { recursive: true, force: true });
  });
  const user = Keypair.random();
  await friendbot(net, user.publicKey());
  const wasmHash = await uploadCode(net, user, quickHub().quick);
  const id = (await (await Hub.deploy({ ...clientOptions(net, user), wasmHash })).signAndSend()).result.options.contractId;
  // So little that the faucet brings none, and all of the pool is the user's.
  const open = async (more: object = {}) => (session = await startSession({
    dir, stellar: net, hub: id, port: 9684, blockMs: 100, caps: new Map([["XLM", 20_000n * TOKEN]]),
    report: (event) => log.push(event), onError: (e) => log.push({ e: String(e) }), ...more,
  }));
  const stop = async () => {
    const running = session!;
    session = undefined;
    await running.stop();
  };
  await open();
  const { operator, hub, tokens } = session!;
  const xlm = tokens[0];
  const token = xlm!.stellar;
  const seed = randomBytes(32);
  const wallet = () => openWallet(session!.client, Ed25519Signer.fromSeed(seed));
  const player = Buffer.from(wallet().account.address);
  await fund(session!.wallet, wallet().account.address, 10n * TOKEN);
  const deposit = async (amount: bigint) =>
    (await (await hub.deposit({ from: user.publicKey(), operator, token, player, amount: amount * TOKEN }, clientOptions(net, user))).signAndSend()).result.unwrap();
  const has = async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session!.client, address: xlm!.engine, args: { addr: wallet().account.address } }))).value / TOKEN;
  const exit = (amount: bigint) => run(wallet(), FlybyToken.v0_1.exit.invocation(xlm!.engine, gas(), { to: toEngine(user.publicKey()), amount: amount * TOKEN }));
  await deposit(9000n);
  await until("the credit", async () => (await has()) === 9000n);

  const names = readdirSync(dir).filter((name) => /^(payments-|journal\.db)/.test(name));
  const early = join(root, "early");
  for (const name of names) cpSync(join(dir, name), join(early, name));

  const first = Keypair.fromRawEd25519Seed(Buffer.from(JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")).owner, "hex"));
  const owner = await asOwner(net, id, first);
  const paid = async () => (await owner.hub.paid({ operator, token, player, to: user.publicKey() })).result / TOKEN;
  /** In ledgers, of which a day of this hub has five. */
  const now = async () => (await openRpc(net).getLatestLedger()).sequence;

  await owner.send(owner.hub.set_limit({ operator, token, most: 1000n * TOKEN }));
  await exit(2500n);
  await until("the first part", async () => (await paid()) === 1000n);
  await until("the limit", () => session!.cashOuts().closed?.[token]?.why === "limit");
  assert.equal(session!.cashOuts().failed, 0);
  await until("all of it", async () => (await paid()) === 2500n, 400);
  await until("an empty list", () => !session!.cashOuts().waiting);

  const end = await owner.send(owner.hub.pause({ operator, ledgers: 30 }));
  await assert.rejects(deposit(1n));
  await exit(100n);
  await until("the pause", () => session!.cashOuts().closed?.[token]?.why === "paused");
  assert.equal(await paid(), 2500n);
  await until("the payout after it", async () => (await paid()) === 2600n, 400);
  assert((await now()) >= end);

  const about = { network: net, hub: id, operator, port: toBase58(session!.port) };
  /** The operator's part of a sealed request, checked with the key that a player's browser reads. */
  const drawn = async (tag: bigint) => {
    const key = await randomKeyOf(about);
    const [terms, address] = [randomSeed(), session!.random];
    const { hash } = await randomSecret();
    await run(wallet(), FlybyRandom.v0_1.requestSealed.invocation(address, gas(), { tag, terms, hashes: [hash] }));
    let answered: ReturnType<typeof RandomEvent.decode> | undefined;
    let asked: ReturnType<typeof RandomRequestEvent.decode> | undefined;
    await until("the operator's part", async () => {
      const { events } = await readEvents(session!.client, allOf([address]), 1n);
      asked = events.map((e) => RandomRequestEvent.decode(e.event)).find((e) => e?.fields.tag === tag);
      answered = events.map((e) => RandomEvent.decode(e.event)).find((e) => e?.fields.tag === tag);
      return answered;
    });
    const holds = async () => checkSealed(asked!, { terms, hashes: [hash] }, answered!, (await randomKeyOf(about))!.key);
    assert(await holds());
    return { key, holds };
  };
  const before = await drawn(1n);

  // From here on the owner's key is not in the session's folder.
  const second = Keypair.random();
  await owner.send(owner.hub.offer_owner({ operator, to: second.publicKey() }));
  const next = await asOwner(net, id, second);
  await next.send(next.hub.accept_owner({ operator }));
  await assert.rejects(owner.send(owner.hub.pause({ operator, ledgers: 1 })));
  // Players check values as ever, also those from before, and the key counts as known since the start.
  assert(await before.holds());
  assert.deepEqual((await drawn(2n)).key, before.key);

  await stop();
  // One file from before the payouts among the others.
  for (const older of ["payments-", "journal.db"]) {
    const mixed = join(root, `mixed-${older}`);
    cpSync(dir, mixed, { recursive: true });
    for (const name of names.filter((name) => name.startsWith(older))) cpSync(join(early, name), join(mixed, name));
    assert.throws(() => checkRecords(mixed, accountsIn(mixed)), (e: Error) => [...e.message.matchAll(/([\w.-]+) is older than/g)].map(([, name]) => name!.startsWith(older)).join() === "true");
  }
  const [copy, ledger] = [join(root, "copy"), ledgerOf(openRpc(net))];
  await saveCopy(dir, copy, ledger);
  // A deposit that comes while it is off, and Stellar's server forgets all that was.
  await deposit(40n);
  const newest = await now();
  await until("a later ledger", async () => (await now()) > newest + 1);
  const { getHealth } = rpc.Server.prototype;
  mock.method(rpc.Server.prototype, "getHealth", async function (this: rpc.Server) {
    return { ...(await getHealth.call(this)), oldestLedger: newest };
  });
  await assert.rejects(open({ caps: new Map([["XLM", 0n]]) }), /Only the operator's owner can change what the hub may hold/);
  await open({ url: "http://elsewhere.example" });
  assert(log.some(({ e }) => /The hub says another address/.test(e ?? "")));
  assert(log.some(({ why }) => /goes on from what the hub says/.test(why ?? "")));
  await until("the deposit it missed", async () => (await has()) === 6440n);
  await exit(40n);
  await until("a cash-out after it", async () => (await paid()) === 2640n);
  await until("an empty list", () => !session!.cashOuts().waiting);
  await stop();
  mock.restoreAll();

  await assert.rejects(restoreCopy(copy, join(root, "old"), ledger), /too old/);
  const newer = join(root, "newer");
  await saveCopy(dir, newer, ledger);
  rmSync(dir, { recursive: true });
  await restoreCopy(newer, dir, ledger);
  await open();
  assert.equal(await has(), 6400n);
  await exit(400n);
  await until("a cash-out from the copy", async () => (await paid()) === 3040n);
  const pool = (await session!.hub.pool({ operator, token })).result;
  assert.deepEqual([pool.deposited, pool.paid], [9040n * TOKEN, 3040n * TOKEN]);

  // What an account says it holds for a friend is the friend's, and what it pays out is its recipient's, paid or not.
  const goesOn = await next.send(next.hub.pause({ operator, ledgers: 40 }));
  const [friend, seller] = [randomBytes(32), Keypair.random()];
  await friendbot(net, seller.publicKey());
  const friendly = Buffer.from(openWallet(session!.client, Ed25519Signer.fromSeed(friend)).account.address);
  const { holdFor, holdTimes, payOut } = FlybyToken.v0_1;
  await run(wallet(), holdFor.invocation(xlm!.engine, gas(), { id: 7n, player: friendly as never, amount: 500n * TOKEN }));
  await run(wallet(), holdTimes.invocation(xlm!.engine, gas(), { id: 7n, times: 2n }));
  await run(wallet(), payOut.invocation(xlm!.engine, gas(), { to: toEngine(seller.publicKey()), amount: 300n * TOKEN }));
  // The exit names only its receiver, and a limit of payouts counts by who paid.
  const ours = [{ stellar: token, engine: xlm!.engine }];
  const { events, upTo } = await readEvents(session!.client, toStellar(engineAddress(about.port), ours), 1n);
  const exits = await withPayers(session!.client, ours, sentIn(events, ours).exits, 1n, upTo);
  assert.deepEqual(exits.map(({ to, payer }) => [to === seller.publicKey(), payer && Buffer.from(payer).equals(player)]),
    [...Array(exits.length - 1).fill([false, undefined]), [true, true]]);
  // It posts results as it starts, and then every five minutes.
  await stop();
  // Its new owner closes it, and opens it again on the hub alone.
  for (const { stellar } of tokens) await next.send(next.hub.set_cap({ operator, token: stellar, cap: 0n }));
  await open({ caps: undefined, closing: true });
  assert.equal(session!.closing, true);
  await stop();
  await next.send(next.hub.set_cap({ operator, token, cap: 20_000n * TOKEN }));
  await open({ caps: undefined });
  assert.equal(session!.closing, false);
  const result = async (whose: Buffer) => (await hub.account({ operator, token, player: whose })).result.result / TOKEN;
  await until("the results", async () => (await result(friendly)) === 1000n);
  assert.deepEqual([await result(player), await result(Buffer.from(standIn(seller.publicKey())))], [-1300n, 300n]);

  // It never comes back. Neither the limit nor a pause of its owner keeps the player's money.
  await stop();
  const left = { network: net, hub: id, operator, tokens: [token] };
  const go = () => leave(left, { seed, to: user.publicKey(), payer: user });
  const asked = await go();
  assert(asked.waitFor && !asked.paid.length);
  await until("the day to pass", async () => (await now()) >= asked.waitFor!.ledger);
  assert.deepEqual(await go(), { paid: [{ token, amount: 4700n * TOKEN }], failed: [] });
  assert.deepEqual(await dueTo(left, { seed }), [{ token, amount: 0n }]);
  assert.deepEqual((await leave(left, { seed: friend, to: user.publicKey(), payer: user })).paid, [{ token, amount: 1000n * TOKEN }]);
  // They have the same money on the session still, so it doesn't go on, and the seller's payout that waited there isn't sent.
  await assert.rejects(open(), /operator was closed on Stellar/);
  // What an account without a key of its own has there can be paid by hand, and never twice.
  await until("the end of the pause", async () => (await now()) >= goesOn);
  const rest = async (given: string, ...more: string[]) => {
    const args = [new URL("../src/operator-main.ts", import.meta.url).pathname, "rest", given, "--network", "local", "--dir", dir, "--from", toBase58(standIn(seller.publicKey())), ...more];
    return (await promisify(execFile)(process.execPath, args)).stdout.trim();
  };
  assert.match(await rest("XLM"), /counts 300 XLM/);
  await assert.rejects(rest("XLM=301", "--to", seller.publicKey()), /counts only 300 XLM/);
  assert.match(await rest("XLM=100", "--to", seller.publicKey()), /^100 XLM went to/);
  assert.match(await rest("XLM"), /counts 200 XLM/);
  assert.deepEqual((await leave(left, { to: seller.publicKey(), payer: user })).paid, [{ token, amount: 200n * TOKEN }]);
  await assert.rejects(rest("XLM", "--to", seller.publicKey()), /counts only 0 XLM/);
  await assert.rejects(open(), /operator was closed on Stellar/);
  await assert.rejects(deposit(1n));
});
