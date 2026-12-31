// What the operator's keys sign for, on a real hub.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { Address, Asset, AuthClawbackEnabledFlag, AuthRevocableFlag, contract, Contract, Keypair, Operation, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { checkTransfer, clientOptions, friendbot, lacksTrustline, needsMemo, NETWORKS, openHub, openRpc, randomKeyOf, refill, sendOnce, signCall, signFor, type StellarSigner, trustlineTrouble, uploadCode as upload } from "@flyby/sdk";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { asOwner } from "../src/operator.ts";
import { checkVersion, deployHub } from "../src/session.ts";
import { AGAINST_RULES, assetContract, bundleMessage, FULL_OR_FROZEN, hubCalls, payRent, Refused, refusedWith, runsOurs, signersMessage, tellRandomKey, UNSURE, uploadCode } from "../src/stellar.ts";

const net = NETWORKS.local;
const [owner, payer, signer, stranger] = [1, 2, 3, 4].map(() => Keypair.random()) as Keypair[];
const app = Keypair.random();
let calls: ReturnType<typeof hubCalls>;
let probe: any;
let names: Buffer;
let balance: () => Promise<bigint>;

before(async () => {
  await Promise.all([owner!, payer!, app].map((k) => friendbot(net, k.publicKey())));
  const hub = openHub(net, await deployHub(net, owner!), owner!);
  const registered = await hub.register_operator({
    owner: owner!.publicKey(),
    signers: [signer!.rawPublicKey()],
    threshold: 1,
  });
  const operator = (await registered.signAndSend()).result.unwrap();
  calls = hubCalls({
    stellar: openRpc(net),
    hub,
    operator,
    owner: owner!,
    payer: payer!,
    signer: signer!,
  });
  const wasmHash = await uploadCode(net, app, "flyby_probe");
  const made = await contract.Client.deploy(null, { ...clientOptions(net, app), wasmHash });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const { contractId } = (await made.signAndSend()).result.options;
  probe = await contract.Client.from({ ...clientOptions(net, app), contractId });
  const xlm = await assetContract(net, app);
  names = Buffer.concat(
    [xlm, owner!.publicKey()].map((a) => Buffer.from(new Address(a).toScVal().toXdr())),
  );
  const token: any = await contract.Client.from({ ...clientOptions(net, app), contractId: xlm });
  balance = async () => (await token.balance({ id: probe.options.contractId })).result;
  const args = {
    hub: hub.options.contractId,
    operator,
    engine_app: randomBytes(32),
    first: 0,
    count: 4,
    state: Buffer.alloc(8),
  };
  await (await probe.delegate(args)).signAndSend();
});

test("everyone who puts the same new code up at once has it", async () => {
  // A section with a random name makes the code new to this network.
  const name = randomBytes(8).toString("hex");
  const hub = readFileSync(new URL("../../contracts/stellar/flyby_hub.wasm", import.meta.url));
  const code = Buffer.concat([hub, Buffer.from([0, name.length + 1, name.length]), Buffer.from(name)]);
  const hashes = await Promise.all([owner!, payer!, app].map((key) => upload(net, key, code)));
  assert.equal(new Set(hashes.map(String)).size, 1);
});

const commit = (number: number, delegation: bigint, state: Buffer, release: boolean) => ({
  key: Buffer.from([0, 0, 0, number]),
  delegation,
  after: 0n,
  number: 1n,
  state,
  release,
});
const theft = (number: bigint) => [{ number, contract: probe.options.contractId as string, data: names }];

test("an app's code cannot spend the operator's money during a commit", async () => {
  const app = probe.options.contractId;
  const { hub, operator } = calls;
  const record = async (n: number) =>
    (await hub.record({ app, key: Buffer.from([0, 0, 0, n]) })).result!;
  const [first, second, third] = await Promise.all([0, 1, 2].map(record));

  // The attempt is real: signing whatever the simulation asks for pays out.
  const bait = {
    app,
    commits: [commit(0, first!.delegation, Buffer.alloc(8), false)],
    actions: theft(1n),
  };
  const naive = openHub(net, hub.options.contractId, owner!);
  const signatures = [{ signer: 0, signature: signer!.sign(bundleMessage(naive, operator, bait)) }];
  await (await naive.commit({ operator, ...bait, signatures })).signAndSend();
  assert.equal(await balance(), 1n);

  // In an action it fails, and the commit still lands.
  await calls.commit({
    app,
    commits: [commit(1, second!.delegation, Buffer.alloc(8), false)],
    actions: theft(2n),
  });
  assert.equal((await record(1)).commits, 1n);

  // While taking a record back, it stops the commit.
  const release = { app, commits: [commit(2, third!.delegation, names, true)], actions: [] };
  await assert.rejects(calls.commit(release), Refused);
  assert.equal(await balance(), 1n);
});

test("an app's code cannot run up the operator's fees", async () => {
  await (await probe.hoard()).signAndSend();
  const app = probe.options.contractId;
  const { hub } = calls;
  const { delegation } = (await hub.record({ app, key: Buffer.from([0, 0, 0, 3]) })).result!;
  const state = randomBytes(4096);
  const actions = [{ number: 3n, contract: app, data: Buffer.alloc(0) }];
  const commits = [commit(3, delegation, state, false)];
  await assert.rejects(calls.commit({ app, commits, actions }), Refused);
  // The largest record pays its own way.
  await calls.commit({ app, commits, actions: [] });
});

test("commits go out side by side from accounts of their own, and none of them can be robbed", async () => {
  const channels = [Keypair.random(), Keypair.random()];
  await Promise.all(channels.map((k) => friendbot(net, k.publicKey())));
  const stellar = openRpc(net);
  const { hub, operator } = calls;
  const sent: string[] = [];
  const beside = hubCalls({ stellar, hub: hub as ReturnType<typeof openHub>, operator, owner: owner!, payer: payer!, signer: signer!, channels: () => channels, sending: async (tx) => void sent.push(tx.source) });
  // Until one has landed.
  assert.equal(beside.atOnce(), 1);
  const state = Buffer.alloc(8);
  await (await probe.delegate({ hub: hub.options.contractId, operator, engine_app: randomBytes(32), first: 10, count: 2, state })).signAndSend();
  const app = probe.options.contractId as string;
  const key = (n: number) => Buffer.from([0, 0, 0, n]);
  const before = [(await stellar.getAccount(owner!.publicKey())).sequenceNumber(), await balance()];
  const xlm = await assetContract(net, stranger!);
  const thefts = [owner!, ...channels].map((k, i) => ({
    number: 10n + BigInt(i), contract: app, data: Buffer.concat([xlm, k.publicKey()].map((a) => Buffer.from(new Address(a).toScVal().toXdr()))),
  }));
  const { delegation } = (await hub.record({ app, key: key(10) })).result!;
  const other = (await hub.record({ app, key: key(11) })).result!.delegation;
  await Promise.all([
    beside.commit({ app, commits: [commit(10, delegation, state, false)], actions: thefts }),
    beside.commit({ app, commits: [commit(11, other, state, false)], actions: [] }),
  ]);
  assert.equal(beside.atOnce(), 2);
  for (const n of [10, 11]) assert.equal((await hub.record({ app, key: key(n) })).result!.commits, 1n);
  // A server that has not come to an app's last commit would refuse the next.
  const { sequence } = await stellar.getLatestLedger();
  const next = { app, commits: [{ ...commit(10, delegation, state, false), after: 1n, number: 2n }], actions: [] };
  await assert.rejects(beside.commit(next, undefined, sequence + 100), (e: Error) => !(e instanceof Refused) && /is behind/.test(e.message));
  const { ledger } = await beside.commit(next, undefined, sequence);
  assert(ledger > sequence);
  assert.deepEqual(sent.slice(0, 2).sort(), channels.map((k) => k.publicKey()).sort());
  assert.deepEqual([(await stellar.getAccount(owner!.publicKey())).sequenceNumber(), await balance()], before);
});

test("a call Stellar refuses is told apart from one that did not get through", async () => {
  const out = {
    token: await assetContract(net, app),
    player: randomBytes(32),
    to: stranger!.publicKey(),
    total: 5n,
    amount: 5n,
  };
  await assert.rejects(calls.cashOut(out), Refused);
  const { hub, operator } = calls;
  const lost = hubCalls({
    stellar: openRpc({ ...net, rpcUrl: "http://127.0.0.1:1/rpc" }),
    hub: openHub(net, hub.options.contractId, owner!),
    operator,
    owner: owner!,
    payer: payer!,
    signer: signer!,
  });
  await assert.rejects(lost.cashOut(out), (e) => !(e instanceof Refused));
});

test("an account that takes no more of a token is told from a hub that has too little of it itself", async (t) => {
  const { operator } = calls;
  const hub = openHub(net, calls.hub.options.contractId, owner!);
  const [issuer, full, frozen, fine] = [1, 2, 3, 4].map(() => Keypair.random()) as [Keypair, Keypair, Keypair, Keypair];
  await Promise.all([issuer, full, frozen, fine].map((k) => friendbot(net, k.publicKey())));
  const server = openRpc(net);
  const send = async (key: Keypair, operation: xdr.Operation) => {
    const tx = new TransactionBuilder(await server.getAccount(key.publicKey()), { fee: "1000", networkPassphrase: net.passphrase }).addOperation(operation).setTimeout(60).build();
    tx.sign(key);
    assert.equal((await server.pollTransaction((await server.sendTransaction(tx)).hash)).status, "SUCCESS");
  };
  await send(issuer, Operation.setOptions({ setFlags: AuthRevocableFlag | AuthClawbackEnabledFlag }));
  const asset = new Asset("COIN", issuer.publicKey());
  const token = await assetContract(net, app, asset);
  await Promise.all([full, frozen, fine].map((k) => send(k, Operation.changeTrust({ asset, ...(k === full && { limit: "0.0000005" }) }))));
  const coin: any = await contract.Client.from({ ...clientOptions(net, issuer), contractId: token });
  await (await coin.set_authorized({ id: frozen.publicKey(), authorize: false })).signAndSend();
  assert.deepEqual(await Promise.all([full, frozen, fine, Keypair.random()].map((k) => trustlineTrouble(net, token, k.publicKey()))), [undefined, "frozen", undefined, "missing"]);
  (await (await hub.set_cap({ operator, token, cap: 1000n })).signAndSend()).result.unwrap();
  const deposit = { from: issuer.publicKey(), operator, token, player: randomBytes(32), amount: 100n };
  (await (await hub.deposit(deposit, clientOptions(net, issuer))).signAndSend()).result.unwrap();

  const why = (to: Keypair) =>
    calls.cashOut({ token, player: deposit.player, to: to.publicKey(), total: 6n, amount: 6n }).then(() => "paid", refusedWith);
  assert.deepEqual([await why(full), await why(frozen)], [FULL_OR_FROZEN, FULL_OR_FROZEN]);
  const build = contract.AssembledTransaction.build;
  const silent = t.mock.method(contract.AssembledTransaction, "build", (async (o: any) => {
    if (o.method === "balance") throw new Error("no answer");
    return build.call(contract.AssembledTransaction, o);
  }) as typeof build);
  assert.equal(await why(full), UNSURE);
  silent.mock.restore();
  const from = hub.options.contractId;
  await (await coin.clawback({ from, amount: 95n })).signAndSend();
  assert.deepEqual([await why(fine), await why(full)], [10, 10], "the hub has 5 left");
  await (await coin.mint({ to: from, amount: 95n })).signAndSend();
  await (await coin.set_authorized({ id: from, authorize: false })).signAndSend();
  assert.deepEqual([await why(fine), await why(frozen)], [11, 11], "the hub itself is frozen");
  const more = async (key: Keypair) => checkTransfer(net, await hub.deposit({ ...deposit, from: key.publicKey(), amount: 1n }, clientOptions(net, key)), token).then(() => "fine", (e) => e.message);
  assert.equal(await more(issuer), "The token refused: the hub may not use it");
  await (await coin.set_authorized({ id: from, authorize: true })).signAndSend();
  assert.equal(await why(fine), "paid");
});

test("a commit that breaks a rule of its app is told from any other refusal", async () => {
  const { hub, operator } = calls;
  const by = clientOptions(net, app);
  const wasmHash = await uploadCode(net, app, "flyby_counter");
  const made = await (await Counter.deploy({ hub: hub.options.contractId, owner: app.publicKey() }, { ...by, wasmHash })).signAndSend();
  const counter = new Counter({ ...by, contractId: made.result.options.contractId });
  await (await counter.set_session({ operator, engine_app: randomBytes(32) })).signAndSend();
  const delegation = (await (await counter.delegate({ user: app.publicKey(), player: randomBytes(32) })).signAndSend()).result.unwrap();
  const key = Buffer.from(new Address(app.publicKey()).toScVal().toXdr());
  const count = (after: bigint, n: number) =>
    calls.commit({ app: counter.options.contractId, commits: [{ key, delegation, after, number: after + 1n, state: Buffer.from([0, 0, 0, 0, 0, 0, 0, n]), release: false }], actions: [] });
  await count(0n, 5);
  await assert.rejects(count(1n, 3), (e) => refusedWith(e) === AGAINST_RULES);
  await assert.rejects(count(0n, 6), (e) => e instanceof Refused && refusedWith(e) !== AGAINST_RULES);
  await count(1n, 6);
  assert.equal((await counter.count({ user: app.publicKey() })).result.unwrap(), 6n);
});

test("while the hub takes commits from another account, no bundle is blamed for it", async () => {
  const app = probe.options.contractId;
  const { hub, operator } = calls;
  const asOwner = openHub(net, hub.options.contractId, owner!);
  const name = async (sender: string) => (await (await asOwner.set_sender({ operator, sender })).signAndSend()).result.unwrap();
  const { delegation } = (await hub.record({ app, key: Buffer.from([0, 0, 0, 1]) })).result!;
  const next = { app, commits: [{ ...commit(1, delegation, Buffer.alloc(8), false), after: 1n, number: 2n }], actions: [] };
  await name(stranger!.publicKey());
  await assert.rejects(calls.commit(next), (e: Error) => !(e instanceof Refused) && /takes commits only from G/.test(e.message));
  await name(owner!.publicKey());
  await calls.commit(next);
});

test("an operator announces new signers, and its owner's account sends nothing for it", async () => {
  const { operator, hub: { options: { contractId } } } = calls;
  const next = Keypair.random();
  const { sequence } = await openRpc(net).getLatestLedger();

  const sender = Keypair.random();
  await friendbot(net, sender.publicKey());
  const hub = openHub(net, contractId, sender);
  const last = (await hub.signer_change({ operator })).result;
  const change = { number: (last?.number ?? 0n) + 1n, signers: [next.rawPublicKey()], threshold: 1 };
  const signatures = [{ signer: 0, signature: signer!.sign(signersMessage(hub, "change", operator, change)) }];
  const call = await hub.change_signers({ operator, ...change, signatures });
  const { signAuthEntry } = contract.basicNodeSigner(owner!, net.passphrase);
  await call.signAuthEntries({ address: owner!.publicKey(), signAuthEntry });
  const from = (await call.signAndSend()).result.unwrap();

  assert(from > sequence + 17_280);
  assert.deepEqual((await hub.signer_change({ operator })).result, { ...change, from });
  const { signers } = (await hub.operator({ operator })).result.unwrap();
  assert.deepEqual(signers, [signer!.rawPublicKey()]);

  const accepted = [{ signer: 0, signature: next.sign(signersMessage(hub, "accept", operator, change)) }];
  const { simulation } = await hub.accept_signers({ operator, signatures: accepted });
  assert.match(simulation && "error" in simulation ? simulation.error : "", /Error\(Contract, #14\)/); // TooEarly
});

test("the key of random values is found after the operator changes hands, and as old as it is", async () => {
  const [first, second, third, thief] = [1, 2, 3, 4].map(() => Keypair.random()) as [Keypair, Keypair, Keypair, Keypair];
  await Promise.all([first, third, thief].map((k) => friendbot(net, k.publicKey())));
  const contractId = calls.hub.options.contractId;
  const hub = openHub(net, contractId, first);
  const operator = (await (await hub.register_operator({ owner: first.publicKey(), signers: [first.rawPublicKey()], threshold: 1 })).signAndSend()).result.unwrap();
  const [port, key] = [toBase58(randomBytes(32) as never), randomBytes(32)];
  const read = () => randomKeyOf({ network: net, hub: contractId, operator, port });
  const tell = (from: Keypair) => tellRandomKey(net, from, port, key, async () => {});
  assert.equal(await read(), undefined);
  await tell(first);
  const said = await read();
  assert.deepEqual(Buffer.from(said!.key), key);
  const by = async (one: Keypair) => asOwner(net, contractId, one);
  // The gateway gets another account, which has the key later.
  const owner = await by(first);
  await owner.send(owner.hub.set_sender({ operator, sender: third.publicKey() }));
  assert.deepEqual(await read(), said);
  await tell(third);
  assert.deepEqual(await read(), said);
  // Whoever steals the key of the account that sends can't put another in place of the owner's.
  await tellRandomKey(net, thief, port, randomBytes(32), async () => {});
  await owner.send(owner.hub.set_sender({ operator, sender: thief.publicKey() }));
  assert.deepEqual(await read(), said);
  await owner.send(owner.hub.set_sender({ operator, sender: first.publicKey() }));
  await owner.send(owner.hub.offer_owner({ operator, to: second.publicKey() }));
  const next = await by(second);
  await next.send(next.hub.accept_owner({ operator }));
  assert.deepEqual(await read(), said);
});

test("a hub that keeps no count of actions is not joined", async () => {
  await checkVersion(openHub(net, calls.hub.options.contractId, app));
  await assert.rejects(checkVersion(openHub(net, probe.options.contractId, app)), /not a hub this version can use/);
});

test("only what the chosen account signed for this network is taken from a wallet", async () => {
  const xlm = await assetContract(net, app);
  const transfer = async (signTransaction: StellarSigner["signTransaction"]) => {
    const wallet = { address: app.publicKey(), signTransaction };
    const token: any = await contract.Client.from({ ...clientOptions(net, wallet), contractId: xlm });
    const args = { from: app.publicKey(), to: owner!.publicKey(), amount: 1n };
    return signCall(await token.transfer(args), wallet.address);
  };
  const mine = contract.basicNodeSigner(app, net.passphrase).signTransaction;
  const asked: unknown[] = [];
  const signed = await transfer((xdr, options) => (asked.push(options?.address), mine(xdr, options)));
  assert.equal(signed.signatures.length, 1);
  assert.deepEqual(asked, [app.publicKey()]);

  const notOurs = /did not sign this transaction for/;
  await assert.rejects(transfer(contract.basicNodeSigner(stranger!, net.passphrase).signTransaction), notOurs);
  const elsewhere = { networkPassphrase: NETWORKS.testnet.passphrase };
  await assert.rejects(transfer((xdr) => mine(xdr, elsewhere)), notOurs);
  await assert.rejects(transfer(async (xdr) => ({ signedTxXdr: xdr })), notOurs);
  await assert.rejects(transfer(async () => Promise.reject(new Error("declined"))), /declined/);
});

test("an account that cannot send approves a call, and another only pays the fee", async () => {
  const xlm = await assetContract(net, app);
  const server = openRpc(net);
  const held = async (key: Keypair) => (await server.getAccountEntry(key.publicKey())).balance;
  const transfer = async (approver: Keypair) => {
    const token: any = await contract.Client.from({ ...clientOptions(net, payer!), contractId: xlm });
    const tx = await token.transfer({ from: app.publicKey(), to: owner!.publicKey(), amount: 50_000_000n });
    const { signAuthEntry } = contract.basicNodeSigner(approver, net.passphrase);
    const approve = (call: contract.AssembledTransaction<any>) => call.signAuthEntries({ address: app.publicKey(), signAuthEntry });
    return signFor(tx, { address: app.publicKey(), payer: payer!, approve });
  };
  const [before, fees] = [await held(app), await held(payer!)];
  const signed = await transfer(app);
  assert.equal(signed.source, payer!.publicKey());
  await sendOnce(net, async () => signed, { get: () => undefined, set: () => {} });
  assert.equal(await held(app), before - 50_000_000n);
  assert((await held(payer!)) < fees);
  await assert.rejects(transfer(stranger!));
  assert.equal(await held(app), before - 50_000_000n);
});

test("an account that runs low is filled up, and only then", async () => {
  const account = Keypair.random();
  await friendbot(net, account.publicKey());
  const held = async () => (await openRpc(net).getAccountEntry(account.publicKey())).balance;
  const full = await held();
  await refill(net, account.publicKey());
  assert.equal(await held(), full);

  const xlm = await assetContract(net, app);
  const token: any = await contract.Client.from({ ...clientOptions(net, account), contractId: xlm });
  const args = { from: account.publicKey(), to: owner!.publicKey(), amount: full - 50_000_000n };
  await (await token.transfer(args)).signAndSend();
  assert(await held() < 50_000_000n);
  // It is still sending while it is filled.
  const pay = await token.transfer({ ...args, amount: 1n });
  await Promise.all([refill(net, account.publicKey()), pay.signAndSend()]);
  assert(await held() > full - 1_000_000n);
});

test("a bundle too large for Stellar is refused, so that it is made smaller, and the same records in less land", async () => {
  const app = probe.options.contractId, { hub, operator } = calls;
  const [first, count] = [20, 20];
  await (await probe.delegate({ hub: hub.options.contractId, operator, engine_app: randomBytes(32), first, count, state: Buffer.alloc(8) })).signAndSend();
  // They count up, after those of the tests before this one.
  const { delegation } = (await hub.record({ app, key: Buffer.from([0, 0, 0, first]) })).result!;
  const send = (from: number, records: number, bytes: number, number: bigint) => {
    const commits = Array.from({ length: records }, (_, i) => ({ ...commit(from + i, delegation + BigInt(from + i - first), randomBytes(bytes), false), after: number - 1n, number }));
    return calls.commit({ app, commits, actions: [] });
  };
  const refuses = (why: RegExp) => (e: Error) => e instanceof Refused && why.test(e.message);
  // Five at a time: their first large state costs so much rent that more would be refused for the fee.
  for (let i = 0; i < count; i += 5) await send(first + i, 5, 4096, 1n);
  // The network's limit is met first, then ours, before a server has to answer a request that large.
  await assert.rejects(send(first, count, 4096, 2n), refuses(/txSorobanInvalid/));
  for (const records of [48, 100]) await assert.rejects(send(first, records, 4096, 2n), refuses(/^It is too large$/));
  await send(first, count, 8, 2n);
});

test("the hub's rent is paid before a commit or a cash-out would have to, and only then", async () => {
  const { contractId } = probe.options;
  const server = openRpc(net);
  const lives = async () => {
    const { entries, latestLedger } = await server.getLedgerEntries(new Contract(contractId).getFootprint());
    return entries[0]!.liveUntilLedgerSeq! - latestLedger;
  };
  // A longer life than it has, whatever this network gives a new contract.
  const most = (await lives()) * 2;
  let sent = 0;
  await payRent(net, payer!, contractId, async () => void sent++, most);
  assert.equal(sent, 1);
  assert((await lives()) > most * 0.9);
  await payRent(net, payer!, contractId, async () => void sent++, most);
  assert.equal(sent, 1);
});

test("a hub is told from another contract by its code", async () => {
  const server = openRpc(net);
  assert(await runsOurs(server, calls.hub.options.contractId, "flyby_hub"));
  assert(!(await runsOurs(server, probe.options.contractId, "flyby_hub")));
});

test("an account without a trustline is told from one that has it", async () => {
  const holder = Keypair.random();
  await friendbot(net, holder.publicKey());
  const asset = new Asset("TESTUSD", app.publicKey());
  const token = await assetContract(net, app, asset);
  const lacks = (account: string) => lacksTrustline(net, token, account);
  // Also one that does not exist.
  assert.deepEqual(await Promise.all([holder, Keypair.random()].map((k) => lacks(k.publicKey()))), [true, true]);
  const server = openRpc(net);
  const tx = new TransactionBuilder(await server.getAccount(holder.publicKey()), { fee: "1000", networkPassphrase: net.passphrase })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(60)
    .build();
  tx.sign(holder);
  assert.equal((await server.pollTransaction((await server.sendTransaction(tx)).hash)).status, "SUCCESS");
  assert.equal(await lacks(holder.publicKey()), false);
});

test("an exchange's account that needs a memo is told apart", async () => {
  const exchange = Keypair.random();
  await friendbot(net, exchange.publicKey());
  assert.equal(await needsMemo(net, exchange.publicKey()), false);
  const server = openRpc(net);
  const tx = new TransactionBuilder(await server.getAccount(exchange.publicKey()), { fee: "1000", networkPassphrase: net.passphrase })
    .addOperation(Operation.manageData({ name: "config.memo_required", value: "1" }))
    .setTimeout(60)
    .build();
  tx.sign(exchange);
  assert.equal((await server.pollTransaction((await server.sendTransaction(tx)).hash)).status, "SUCCESS");
  assert.equal(await needsMemo(net, exchange.publicKey()), true);
  assert.equal(await needsMemo(net, probe.options.contractId), false);
  assert.equal(await needsMemo(net, Keypair.random().publicKey()), false);
});
