// What Stellar refuses although the operator signed it, as it breaks a rule of the app: on testnet, with an operator of its own.
// Usage: node evidence/rules.ts
// It takes a few minutes. No session runs: this script has the operator's key, and signs right and wrong commits with it.

import { randomBytes } from "node:crypto";
import { Address, Keypair, nativeToScVal, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { clientOptions, friendbot, openHub, TOKEN } from "@flyby/sdk";
import { Client as Budget } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Client as Hub, type Commit } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { paid } from "../apps/budget/src/owner.ts";
import { bundleMessage, runsOurs, uploadCode } from "../gateway/src/stellar.ts";
import { callOf, check, landed, link, net, operationOf, refused, say, server } from "./testnet.ts";

const [operatorKey, owner] = [Keypair.random(), Keypair.random()];
await Promise.all([operatorKey, owner].map((key) => friendbot(net, key.publicKey())));
const by = clientOptions(net, operatorKey);

const wasmHash = await uploadCode(net, operatorKey, "flyby_hub");
const hubId = (await (await Hub.deploy({ ...by, wasmHash })).signAndSend()).result.options.contractId;
check(await runsOurs(server, hubId, "flyby_hub"), "the hub runs contracts/stellar/flyby_hub.wasm");
const hub = openHub(net, hubId, operatorKey);
const operator = (await (await hub.register_operator({
  owner: operatorKey.publicKey(), signers: [operatorKey.rawPublicKey()], threshold: 1,
})).signAndSend()).result.unwrap();
say(`${new Date().toISOString()}  Stellar testnet`);
say(`Hub ${hubId}, new, and byte for byte contracts/stellar/flyby_hub.wasm\nOperator ${operator}, whose key signs every commit below`);

const count = (n: bigint) => {
  const state = Buffer.alloc(8);
  state.writeBigUInt64BE(n);
  return state;
};
interface Lent { app: string; key: Buffer; delegation: bigint }
interface Change { state: Uint8Array; release?: boolean; score?: bigint }
/** The next commit of a record, signed by the operator. With `score`, the counter's action comes with it. */
async function signed({ app, key, delegation }: Lent, { state, release = false, score }: Change) {
  const { commits } = (await hub.record({ app, key })).result!;
  const commit: Commit = { key, delegation, after: commits, number: commits + 1n, state, release };
  const actions = score === undefined ? [] : [{ number: 1n, contract: app, data: count(score) }];
  const bundle = { app, commits: [commit], actions };
  return { operator, ...bundle, signatures: [{ signer: 0, signature: Buffer.from(operatorKey.sign(bundleMessage(hub, operator, bundle))) }] };
}
async function takes(what: string, lent: Lent, change: Change) {
  const { txHash } = (await (await hub.commit(await signed(lent, change))).signAndSend()).getTransactionResponse!;
  say(`${what}\n  accepted\n${link(txHash)}`);
  return landed(txHash);
}
const stateOf = async ({ app, key }: Lent) => (await hub.record({ app, key })).result?.state;
/** Sends what the operator signed, and sees that it failed by the app's rule and left the record alone. */
async function refuses(what: string, lent: Lent, change: Change, { touches }: Awaited<ReturnType<typeof landed>>) {
  const before = await stateOf(lent);
  await refused(what, "Refused", operatorKey, callOf(hub, "commit", await signed(lent, change)), touches);
  check(!!before && Buffer.from(before).equals((await stateOf(lent))!), "the record is as before");
}

say("\nA counter, whose rule is that it never goes down");
const counterCode = await uploadCode(net, operatorKey, "flyby_counter");
const counterId = (await (await Counter.deploy({ hub: hubId, owner: operatorKey.publicKey() }, { ...by, wasmHash: counterCode })).signAndSend()).result.options.contractId;
const engineApp = randomBytes(32);
await (await new Counter({ ...by, contractId: counterId }).set_session({ operator, engine_app: engineApp })).signAndSend();
const counter = new Counter({ ...clientOptions(net, owner), contractId: counterId });
const lentCounter = await (await counter.delegate({ user: owner.publicKey(), player: randomBytes(32) })).signAndSend();
const tally: Lent = { app: counterId, key: Buffer.from(new Address(owner.publicKey()).toScVal().toXdr()), delegation: lentCounter.result.unwrap() };
check((await hub.checked({ app: tally.app, key: tally.key })).result, "the counter is asked about its commits");
say(`Its owner lends it to the operator, at 0\n${link(lentCounter.getTransactionResponse!.txHash)}`);
const five = await takes("A commit of 5", tally, { state: count(5n) });
await refuses("A commit of 3, signed by the operator", tally, { state: count(3n) }, five);
await refuses("The same, together with a high score of 1,000,000", tally, { state: count(3n), score: 1_000_000n }, five);
check((await counter.high_score()).result === 0n, "the high score did not run");
say("  The high score is still 0");
await refuses("3 as the count that goes home for good, signed by the operator", tally, { state: count(3n), release: true }, five);

/** Whether a dry run, which sends nothing, goes through. */
async function wouldPass(call: xdr.InvokeContractArgs) {
  const tx = new TransactionBuilder(await server.getAccount(operatorKey.publicKey()), { fee: "100000", networkPassphrase: net.passphrase })
    .addOperation(operationOf(call)).setTimeout(60).build();
  return !rpc.Api.isSimulationError(await server.simulateTransaction(tx, undefined, "enforce"));
}
check(await wouldPass(callOf(hub, "commit", await signed(tally, { state: count(1_000_000n) }))), "a wrong count that goes up passes");
say("A commit of 1,000,000 that nobody tapped, in a dry run only: the hub would take it, as no rule of the counter forbids it");
await takes("8, as the count that goes home", tally, { state: count(8n), release: true });
check((await counter.count({ user: owner.publicKey() })).result.unwrap() === 8n && !(await stateOf(tally)), "the counter is home at 8");
say("  The counter is home, at 8");

const xlm = (amount: bigint) => `${Number(amount) / Number(TOKEN)} XLM`;
const [total, perMinute, time] = [6n * TOKEN, TOKEN, 3600n];
say(`\nA budget. Its owner signs that one program may pay a shop ${xlm(perMinute)} a minute and a second one ${xlm(3n * perMinute)}, and both ${xlm(total)} in all`);
const budgetCode = await uploadCode(net, operatorKey, "flyby_budget");
const budgetId = (await (await Budget.deploy({ hub: hubId, owner: operatorKey.publicKey() }, { ...by, wasmHash: budgetCode })).signAndSend()).result.options.contractId;
await (await new Budget({ ...by, contractId: budgetId }).set_session({ operator, engine_app: engineApp })).signAndSend();
const budgets = new Budget({ ...clientOptions(net, owner), contractId: budgetId });
const [agent, second, shop, thief] = [randomBytes(32), randomBytes(32), randomBytes(32), randomBytes(32)];
const programs = [{ agent, to: shop, per_minute: perMinute }, { agent: second, to: shop, per_minute: 3n * perMinute }];
/** The record, by what the first program paid, whom, and what the second paid the shop. */
const state = (spent: bigint, to = shop, others = 0n) => paid([{ agent, to, spent }, { agent: second, to: shop, spent: others }]);
const opened = await (await budgets.open({ owner: owner.publicKey(), programs, time, total, from: randomBytes(32) })).signAndSend();
const id = opened.result.unwrap();
const terms = async () => (await budgets.budget({ owner: owner.publicKey(), id })).result.unwrap();
const key = Buffer.from(xdr.ScVal.scvVec([new Address(owner.publicKey()).toScVal(), nativeToScVal(id, { type: "u64" })]).toXdr());
const spending: Lent = { app: budgetId, key, delegation: (await terms()).session };
say(`It is signed\n${link(opened.getTransactionResponse!.txHash)}`);
const half = await takes(`A commit that the first program paid the shop ${xlm(perMinute / 2n)}`, spending, { state: state(perMinute / 2n) });
await refuses(`A commit that it paid the shop ${xlm(total + 1n)}, signed by the operator`, spending, { state: state(total + 1n) }, half);
await refuses(`A commit that it paid ${xlm(total)} all at once, soon after it was signed`, spending, { state: state(total) }, half);
await refuses(`A commit that the first paid ${xlm(2n * TOKEN)} and the second ${xlm(5n * TOKEN)}, which each may, but not both`, spending, { state: state(2n * TOKEN, shop, 5n * TOKEN) }, half);
await refuses(`A commit that it paid someone else ${xlm(perMinute / 2n)}`, spending, { state: state(perMinute / 2n, thief) }, half);
await takes(`The end, with ${xlm(perMinute)} paid to the shop by each`, spending, { state: state(perMinute, shop, perMinute), release: true });
const { over, spent } = await terms();
check(over && spent === 2n * perMinute, "the budget is over, with what was spent");
say(`  The budget is over, and its contract says that ${xlm(spent!)} were spent`);
process.exit(0);
