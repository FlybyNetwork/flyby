// What the operator's keys sign for, on a real hub.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { before, test } from "node:test";
import { Address, contract, Keypair } from "@stellar/stellar-sdk";
import { clientOptions, friendbot, NETWORKS, openHub, openRpc } from "@flyby/sdk";
import { checkVersion, deployHub } from "../src/session.ts";
import { hubCalls, nativeToken, Refused, signBundle, uploadCode } from "../src/stellar.ts";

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
  probe = (await made.signAndSend()).result;
  const xlm = await nativeToken(net, app);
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
  const signatures = signBundle(openHub(net, hub.options.contractId, owner!), operator, bait, signer!);
  const naive = openHub(net, hub.options.contractId, owner!);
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

test("a call Stellar refuses is told apart from one that did not get through", async () => {
  const out = {
    token: await nativeToken(net, app),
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

test("a hub that keeps no count of actions is not joined", async () => {
  await checkVersion(openHub(net, calls.hub.options.contractId, app));
  await assert.rejects(checkVersion(openHub(net, probe.options.contractId, app)), /not a hub this version can use/);
});
