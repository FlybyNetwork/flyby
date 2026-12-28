// What the hub does when an operator cheats or disappears, on Stellar testnet with an operator of its own.
// Usage: node evidence/way-out.ts [port]
// It takes over an hour, most of it waiting. It needs the engine, which `npm start` installs, and two free ports: 9871 and 9872.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  Address,
  Keypair,
  Operation,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  clientOptions,
  deploy,
  engineAddress,
  friendbot,
  gas,
  NETWORKS,
  openFlyby,
  openHub,
  openRpc,
  run,
  toEngine,
  TOKEN,
} from "@flyby/sdk";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Error as HUB_ERRORS } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { engineCode } from "../gateway/src/artifacts.ts";
import { bundleMessage, cashOutMessage, runsOurs, uploadCode } from "../gateway/src/stellar.ts";

const net = NETWORKS.testnet;
const server = openRpc(net);
const port = Number(process.argv[2] ?? 9871);
const root = join(import.meta.dirname, "..");
const xlm = (amount: bigint) => `${Number(amount) / Number(TOKEN)} XLM`;
const link = (hash: string) => `  https://testnet.steexp.com/tx/${hash}`;
const say = (text = "") => console.log(text);
const check = (is: boolean, what: string) => {
  if (!is) throw new Error(`Not so: ${what}`);
};
/** Asks again when Stellar or the session does not answer, as this runs for over an hour. */
async function until<T>(what: string, read: () => Promise<T>, seconds = 120, every = 1000) {
  let why: unknown;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(every)) {
    try {
      const value = await read();
      if (value) return value;
    } catch (e) {
      why = e;
    }
  }
  throw new Error(`Timed out waiting for ${what}`, { cause: why });
}

// The operator: a gateway and its engine, in a new folder with new keys.
const dir = mkdtempSync(join(tmpdir(), "flyby-way-out-"));
const log = openSync(join(dir, "gateway.log"), "w");
const gateway = spawn(process.execPath, ["gateway/src/main.ts", "--network", "testnet", "--dir", dir, "--port", String(port)], {
  cwd: root,
  stdio: ["ignore", log, log],
});
/** A process and all that it started. */
const family = (pid: number): number[] => {
  let children: number[] = [];
  try {
    children = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {}
  return [pid, ...children.flatMap(family)];
};
const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** No goodbye, as when the power goes. */
const kill = () => {
  const all = gateway.exitCode === null && gateway.signalCode === null ? family(gateway.pid!) : [];
  for (const pid of all) process.kill(pid, "SIGKILL");
  return all;
};
process.once("exit", kill);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));

const url = `http://127.0.0.1:${port}`;
await until("the session", async () => {
  if (gateway.exitCode !== null) {
    console.error(readFileSync(join(dir, "gateway.log"), "utf8").slice(-2000));
    process.exit(1);
  }
  return (await fetch(`${url}/status`)).ok;
}, 900);
const flyby = await openFlyby(url);
const { hub: hubId, operator, tokens } = flyby.status;
const token = tokens[0]!;
check(await runsOurs(server, hubId, "flyby_hub"), "the hub runs contracts/stellar/flyby_hub.wasm");
say(`${new Date().toISOString()}  Stellar testnet`);
say(`Hub ${hubId}, new, and byte for byte contracts/stellar/flyby_hub.wasm`);

const [owner, friend, stranger] = [Keypair.random(), Keypair.random(), Keypair.random()];
const player = flyby.wallet(randomBytes(32));
const me = player.account.address;
await flyby.faucet(me, owner.publicKey());
await Promise.all([friend, stranger].map((key) => friendbot(net, key.publicKey())));

const wasmHash = await uploadCode(net, owner, "flyby_counter");
const made = await StellarCounter.deploy({ hub: hubId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash });
const counter = (await made.signAndSend()).result;
const app = counter.options.contractId;
const game = await deploy(player, engineCode("flyby_counter"), 10n * TOKEN, (at) =>
  EngineCounter.v0_1.initialize.invocation(at, gas(), {
    config: {
      port: engineAddress(flyby.status.port),
      home: toEngine(app),
      tasks: engineAddress(flyby.status.tasks),
      random: engineAddress(flyby.status.random),
    },
  }),
);
await (await counter.set_session({ operator, engine_app: Buffer.from(game) })).signAndSend();
say(`App ${app}\nOwner of the counter ${owner.publicKey()}`);

const hub = openHub(net, hubId, owner);
const key = Buffer.from(new Address(owner.publicKey()).toScVal().toXdr());
const record = async () => (await hub.record({ app, key })).result;
const pool = async () => (await hub.pool({ operator, token: token.stellar })).result;
const paid = async (to: Keypair) => (await hub.paid({ operator, token: token.stellar, player: Buffer.from(me), to: to.publicKey() })).result;
const onStellar = async () => (await counter.count({ user: owner.publicKey() })).result.unwrap();
const { sequence: startLedger } = await server.getLatestLedger();
/** The newest transaction in which the hub said this about our app or our player. */
const txOf = (name: string) =>
  until(name, async () => {
    const { events } = await server.getEvents({ startLedger, filters: [{ type: "contract", contractIds: [hubId] }], limit: 200 });
    return events.findLast(({ topic, value }) => {
      const [is, , of] = topic.map((t) => scValToNative(t));
      return is === name && (of === app || Buffer.from(me).equals(scValToNative(value).player ?? Buffer.alloc(0)));
    })?.txHash;
  });

say("\nBefore: the operator works");
const { increment, count, commit } = EngineCounter.v0_1;
const delegation = (await (await counter.delegate({ user: owner.publicKey(), player: Buffer.from(me) })).signAndSend()).result.unwrap();
await until("the counter to arrive", async () =>
  (await FlybyPort.v0_1.delegation.view({ client: flyby.client, address: engineAddress(flyby.status.port), args: { delegation } })).value);
say(`The owner lends the counter to the session, at 0\n${link(await txOf("delegated"))}`);
for (let i = 0; i < 5; i++) await run(player, increment.invocation(game, gas(), { delegation }));
await run(player, commit.invocation(game, gas(), { delegation }));
await until("the commit", async () => (await onStellar()) === 5n);
const committed = await txOf("committed");
say(`Five taps on the session, and the operator commits 5\n${link(committed)}`);
for (let i = 0; i < 3; i++) await run(player, increment.invocation(game, gas(), { delegation }));
const last = (await count.view({ client: flyby.client, address: game, args: { delegation } })).value;
check(last === 8n, "the session counts 8");
say(`Three more taps, not committed: the session counts ${last}, Stellar ${await onStellar()}`);
const coin = engineAddress(token.engine);
await flyby.deposit(owner, token.stellar, me, 50n * TOKEN);
await until("the credit", async () => (await flyby.balance(coin, me)) === 50n * TOKEN);
say(`The owner deposits 50 XLM\n${link(await txOf("deposited"))}`);
const { receipt } = await flyby.withdraw(player, coin, friend.publicKey(), 20n * TOKEN);
await flyby.paidOut(coin, receipt);
const cashedOut = await txOf("cashed_out");
say(`20 XLM of it are cashed out to a friend\n${link(cashedOut)}`);
const over = await flyby.withdraw(player, coin, friend.publicKey(), 31n * TOKEN).then(() => undefined, (e: Error) => e.message);
check(!!over && (await flyby.balance(coin, me)) === 30n * TOKEN, "the session refuses 31 of 30 XLM");
say(`A cash-out of 31 XLM with 30 left: the session's token contract refuses it, so nothing reaches Stellar\n  "${over!.split("\n")[0]}"`);

const killed = kill();
await until("the end of the operator", async () => !killed.some(isAlive), 20);
await fetch(`${url}/status`).then(() => check(false, "the session is gone"), () => {});
say(`\n${new Date().toISOString()}  The operator's gateway and engine are killed for good (processes ${killed.join(", ")})`);
const asked = await (await counter.request_undelegation({ user: owner.publicKey() })).signAndSend();
const from = asked.result;
say(`The owner asks for the counter. The hub lets them take it from ledger ${from}, 720 after this one\n${link(await txOf("undelegation_requested"))}`);

// From here on this script is the operator, turned bad: it has the keys.
const keys = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));
const bad = (name: "owner" | "signer") => Keypair.fromRawEd25519Seed(Buffer.from(keys[name], "hex"));
const [account, signer] = [bad("owner"), bad("signer")];

/** A call that landed, with what Stellar was told it touches. */
async function landed(hash: string) {
  const { envelopeXdr } = (await server.getTransaction(hash)) as rpc.Api.GetSuccessfulTransactionResponse;
  const { func } = (TransactionBuilder.fromXdr(envelopeXdr.toXdr("base64"), net.passphrase) as Transaction).operations[0] as Operation.InvokeHostFunction;
  if (envelopeXdr.type !== "envelopeTypeTx" || envelopeXdr.v1.tx.ext.type !== "sorobanData" || func.type !== "hostFunctionTypeInvokeContract") {
    throw new Error(`${hash} is no call`);
  }
  return { call: func.invokeContract, touches: envelopeXdr.v1.tx.ext.value };
}
const likeCommit = await landed(committed);
const likeCashOut = await landed(cashedOut);
const likeRequest = await landed(asked.getTransactionResponse!.txHash);

const callOf = (client: { spec: typeof hub.spec; options: { contractId: string } }, name: string, args: object) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(client.options.contractId).toScAddress(),
    functionName: name,
    args: client.spec.funcArgsToScVals(name, args),
  });
const operationOf = (call: xdr.InvokeContractArgs) =>
  Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
    // Whoever sends it agrees to it.
    auth: [new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
        subInvocations: [],
      }),
    })],
  });
/** Whether a dry run, which sends nothing, goes through. */
async function wouldPass(sender: Keypair, call: xdr.InvokeContractArgs) {
  const tx = new TransactionBuilder(await server.getAccount(sender.publicKey()), { fee: "100000", networkPassphrase: net.passphrase })
    .addOperation(operationOf(call)).setTimeout(60).build();
  return !rpc.Api.isSimulationError(await server.simulateTransaction(tx, undefined, "enforce"));
}
/** Sends a call without a dry run, which would keep it off the ledger, and shows why it failed there. */
async function refused(what: string, why: string, sender: Keypair, call: xdr.InvokeContractArgs, touches: xdr.SorobanTransactionData, more: xdr.LedgerKey[] = []) {
  const data = new SorobanDataBuilder(touches).appendFootprint(more, []).setResourceFee(5_000_000).build();
  const tx = new TransactionBuilder(await server.getAccount(sender.publicKey()), { fee: "100000", networkPassphrase: net.passphrase })
    .addOperation(operationOf(call)).setSorobanData(data).setTimeout(120).build();
  tx.sign(sender);
  const hash = Buffer.from(tx.hash()).toString("hex");
  const sent = await server.sendTransaction(tx);
  check(sent.status === "PENDING", `Stellar takes ${hash} in: ${sent.status}`);
  const done = await until(hash, async () => {
    const answer = await server.getTransaction(hash);
    return answer.status === "NOT_FOUND" ? undefined : answer;
  }, 150);
  const event = done.diagnosticEventsXdr?.find(({ event }) => event.body.v0.topics[0] && scValToNative(event.body.v0.topics[0]) === "error");
  const error = event?.event.body.v0.topics[1];
  const { value } = error?.type === "scvError" ? error : {};
  const said = value?.type === "sceContract"
    ? HUB_ERRORS[value.value as keyof typeof HUB_ERRORS]?.message
    : value && `${value.type.slice(3)} ${value.value.name.slice(4)}`;
  check(done.status === "FAILED" && said === why, `${what} fails with ${why}: ${done.status}, ${said}, ${hash}`);
  say(`${what}\n  refused: ${said}\n${link(hash)}`);
}

const was = JSON.stringify([await record(), await pool()], (_, v) => (typeof v === "bigint" ? String(v) : v));
const { deposited, paid: out } = await pool();
const { commits } = (await record())!;
const persistent = (...parts: xdr.ScVal[]) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(hubId).toScAddress(),
    key: xdr.ScVal.scvVec(parts),
    durability: xdr.ContractDataDurability.persistent,
  }));

/** The next commit of the counter, of a number nobody tapped. */
const next = (by: Keypair, as = operator) => {
  const state = Buffer.alloc(8);
  state.writeBigUInt64BE(1_000_000n);
  const bundle = { app, commits: [{ key, delegation, after: commits, number: commits + 1n, state, release: false }], actions: [] };
  const signature = Buffer.from(by.sign(bundleMessage(hub, as, bundle)));
  return callOf(hub, "commit", { operator: as, ...bundle, signatures: [{ signer: 0, signature }] });
};
const cashOut = (by: Keypair, to: Keypair, total: bigint) => {
  const claim = { token: token.stellar, player: Buffer.from(me), to: to.publicKey(), total };
  const signature = Buffer.from(by.sign(cashOutMessage(hub, operator, claim)));
  return callOf(hub, "cash_out", { operator, ...claim, signatures: [{ signer: 0, signature }] });
};

say("\nWhat the hub refuses. Each was sent to testnet and stands there as a failed transaction");
const BAD_SIGNATURE = "Crypto InvalidInput";
await refused("A commit of 1,000,000 with a forged signature", BAD_SIGNATURE, account, next(stranger), likeCommit.touches);
await refused("The operator's own commit of 5, sent a second time", "WrongCommit", account, likeCommit.call, likeCommit.touches);
const { result } = await (await openHub(net, hubId, stranger).register_operator({
  owner: stranger.publicKey(), signers: [stranger.rawPublicKey()], threshold: 1,
})).signAndSend();
const other = result.unwrap();
await refused(`A commit by operator ${other} for the counter, which was lent to operator ${operator}`, "WrongOperator", stranger, next(stranger, other), likeCommit.touches,
  [persistent(xdr.ScVal.scvSymbol("Operator"), xdr.ScVal.scvU32(other))]);
await refused("The owner's 30 XLM, with the owner's signature in place of the operator's", BAD_SIGNATURE, owner, cashOut(owner, owner, 30n * TOKEN), likeCashOut.touches);
await refused("The friend's cash-out of 20 XLM, sent a second time", "NothingDue", account, likeCashOut.call, likeCashOut.touches);
await refused(`A cash-out, signed by the operator, of 0.0000001 XLM more than the ${xlm(deposited)} deposited with it`, "Underfunded", account, cashOut(signer, friend, deposited + 1n), likeCashOut.touches);
await refused("The owner takes the counter before the time is up", "TooEarly", owner, callOf(counter, "rollback", { user: owner.publicKey() }), likeRequest.touches);
check(JSON.stringify([await record(), await pool()], (_, v) => (typeof v === "bigint" ? String(v) : v)) === was, "nothing changed");
say("The record and the deposits on the hub are as before");

say("\nWhat it can't refuse. These went through a dry run only");
check(await wouldPass(account, next(signer)), "a wrong state that is signed passes");
say("The same commit of 1,000,000, signed by the operator: the hub would take it");
check(await wouldPass(account, cashOut(signer, friend, deposited - out + 20n * TOKEN)), "all deposits can be paid out");
say(`A cash-out of all ${xlm(deposited - out)} left, everybody's, to the friend, signed by the operator: the hub would pay it`);

say(`\nWaiting for ledger ${from}, now ${(await server.getLatestLedger()).sequence}`);
await until(`ledger ${from}`, async () => (await server.getLatestLedger()).sequence > from, 3 * 3600, 15_000);
await until("the counter", async () => {
  if (await record()) await (await counter.rollback({ user: owner.publicKey() })).signAndSend();
  return !(await record());
}, 600, 10_000);
const home = await onStellar();
check(home === 5n, "the counter is back at 5");
say(`${new Date().toISOString()}  The owner takes the counter back, at ${home}, the last commit. The three taps after it are lost\n${link(await txOf("rolled_back"))}`);
const plus = await (await counter.increment({ user: owner.publicKey() })).signAndSend();
check(plus.result.unwrap() === 6n, "it counts on Stellar again");
say(`It counts on Stellar again: 6\n${link(plus.getTransactionResponse!.txHash)}`);
await refused("A late commit, signed by the operator, for the counter it no longer has", "NotDelegated", account, next(signer), likeCommit.touches);
check((await onStellar()) === 6n, "it is still 6");

say("\nThe money");
check((await pool()).paid === out && (await paid(owner)) === 0n, "the 30 XLM are still in the hub");
say(`The owner's other 30 XLM are still in the hub, which holds ${xlm(deposited - out)} for this operator.`);
say("The hub pays only what the operator signs, so without the operator there's no way to get them out.");
rmSync(dir, { recursive: true, force: true });
process.exit(0);
