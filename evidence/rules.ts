// What Stellar refuses although the operator signed it, as it breaks a rule of the app or the hub: on testnet, with an operator of its own.
// Usage: node evidence/rules.ts
// It takes a few minutes. No session runs: this script has the operator's key, and signs what is right and what is wrong with it.

import { randomBytes } from "node:crypto";
import { Address, Asset, Keypair, nativeToScVal, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { clientOptions, friendbot, openHub, TOKEN } from "@flyby/sdk";
import { Client as Budget } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { Client as Coinflip } from "@flyby/sdk/bindings/stellar/coinflip/index.js";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Client as Dice } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { Client as Exchange } from "@flyby/sdk/bindings/stellar/exchange/index.js";
import { Client as Hub, type Commit } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { Client as Roulette } from "@flyby/sdk/bindings/stellar/roulette/index.js";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/standings/index.js";
import { paid } from "../apps/budget/src/owner.ts";
import { CELL } from "../apps/cell.ts";
import { bundleMessage, resultsMessage, runsOurs, uploadCode } from "../gateway/src/stellar.ts";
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
say(`Hub ${hubId}, new, and byte for byte contracts/stellar/flyby_hub.wasm\nOperator ${operator}, whose key signs all commits and results below`);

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
/** Numbers as big-endian bytes, each with how many it takes. */
const bytes = (...parts: [n: bigint | number, size: number][]) =>
  Buffer.concat(parts.map(([n, size]) => Buffer.from(BigInt(n).toString(16).padStart(size * 2, "0"), "hex")));

say("\nDice, whose rule is that neither a score nor a best round goes down");
const diceId = (await (await Dice.deploy({ hub: hubId, owner: operatorKey.publicKey() }, { ...by, wasmHash: await uploadCode(net, operatorKey, "flyby_dice") })).signAndSend()).result.options.contractId;
await (await new Dice({ ...by, contractId: diceId }).set_session({ operator, engine_app: engineApp })).signAndSend();
const dice = new Dice({ ...clientOptions(net, owner), contractId: diceId });
const lentScore = await (await dice.delegate({ user: owner.publicKey(), player: randomBytes(32) })).signAndSend();
const score: Lent = { app: diceId, key: tally.key, delegation: lentScore.result.unwrap() };
const banked = (all: number, best: number) => bytes([all, 8], [best, 4]);
const thirty = await takes("A score of 30, with a best round of 12", score, { state: banked(30, 12) });
await refuses("A score of 29", score, { state: banked(29, 12) }, thirty);
await refuses("A best round of 11", score, { state: banked(40, 11) }, thirty);
await takes("A score of 34, as it goes home", score, { state: banked(34, 12), release: true });

/** The room, coin or table of a game, lent to the operator. */
async function lend(game: { options: { contractId: string }; open(args: { operator: number; engine_app: Buffer }): Promise<{ signAndSend(): Promise<{ result: unknown }> }> }, key: string): Promise<Lent> {
  await (await game.open({ operator, engine_app: engineApp })).signAndSend();
  const [app, name] = [game.options.contractId, Buffer.from(key)];
  check((await hub.checked({ app, key: name })).result, `${key} is asked about its commits`);
  return { app, key: name, delegation: (await hub.record({ app, key: name })).result!.delegation };
}

say("\nCoin flip, whose rule is that each change brings more coins and takes no heads, tails or stakes away");
const coinflip = (await (await Coinflip.deploy({ hub: hubId, owner: operatorKey.publicKey() }, { ...by, wasmHash: await uploadCode(net, operatorKey, "flyby_coinflip") })).signAndSend()).result;
const coin = await lend(coinflip, "coin");
const flips = (all: number, heads: number, staked: bigint) => Buffer.concat([bytes([all, 8], [heads, 8], [staked, 16]), randomBytes(32)]);
const coins = await takes("5 coins, 2 of them heads", coin, { state: flips(5, 2, 10n * TOKEN) });
await refuses("4 coins", coin, { state: flips(4, 2, 10n * TOKEN) }, coins);
await refuses("6 coins, 1 of them heads", coin, { state: flips(6, 1, 12n * TOKEN) }, coins);
const six = flips(6, 3, 12n * TOKEN);
await takes("6 coins, 3 of them heads", coin, { state: six });
await takes("The same count, as it goes home without another coin", coin, { state: six, release: true });

say("\nRoulette, whose rule is that spins don't get fewer and the last round stays as it was until a newer one, which takes one more spin");
const roulette = (await (await Roulette.deploy({ hub: hubId, owner: operatorKey.publicKey() }, { ...by, wasmHash: await uploadCode(net, operatorKey, "flyby_roulette") })).signAndSend()).result;
const table = await lend(roulette, "table");
const proof = randomBytes(32);
const spun = (spins: number, round: number, payout: bigint, numbers: number[]) =>
  Buffer.concat([bytes([spins, 8], [round, 8], [TOKEN, 16], [payout, 16]), Buffer.alloc(20, 255).fill(Buffer.from(numbers), 0, numbers.length), proof, bytes([500n * TOKEN, 16], [payout, 16])]);
const landedOn = await takes("2 spins, the last one in round 100 on 17", table, { state: spun(2, 100, 0n, [17, 4]) });
await refuses("Round 100 again, but on 18", table, { state: spun(3, 100, 0n, [18, 4]) }, landedOn);
await refuses(`Round 100 again, but with ${xlm(36n * TOKEN)} paid out`, table, { state: spun(2, 100, 36n * TOKEN, [17, 4]) }, landedOn);
await refuses("Round 101 without another spin", table, { state: spun(2, 101, 0n, [4, 17]) }, landedOn);
await refuses("1 spin", table, { state: spun(1, 101, 0n, [4]) }, landedOn);
await takes("Round 101 on 0, as the table goes home", table, { state: spun(3, 101, 0n, [0, 17, 4]), release: true });

say(`\nThe standings of ${CELL} and Holdfast, whose rule is that no place gets a lower score`);
const standings = (await (await Standings.deploy({ hub: hubId, host: operatorKey.publicKey() }, { ...by, wasmHash: await uploadCode(net, operatorKey, "flyby_standings") })).signAndSend()).result;
const room = await lend(standings, "room");
const players = Array.from({ length: 21 }, () => randomBytes(32));
const ranked = (scores: number[]) => Buffer.concat(scores.map((n, i) => Buffer.concat([players[i]!, bytes([n, 4])])));
const full = Array.from({ length: 20 }, (_, i) => 40 - i);
const best = await takes("20 players, with 40 to 21 wins", room, { state: ranked(full) });
await refuses("The same without the last", room, { state: ranked(full.slice(0, 19)) }, best);
await refuses("The first with 39 wins", room, { state: ranked([39, ...full.slice(1)]) }, best);
await refuses("No standings at all", room, { state: Buffer.alloc(0) }, best);
await takes("The first with 41 wins, as the standings go home", room, { state: ranked([41, ...full.slice(1)]), release: true });
check((await standings.standings()).result.unwrap().length === 20, "the standings are home");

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

say("\nExchange, whose rules include that its open offers never owe more than the market holds, and that its trades don't get fewer");
const exchange = (await (await Exchange.deploy({ hub: hubId, owner: operatorKey.publicKey() }, { ...by, wasmHash: await uploadCode(net, operatorKey, "flyby_exchange") })).signAndSend()).result;
const market = await lend(exchange, "market");
const now = Math.floor(Date.now() / 1000);
/** The market with 1,000 XLM and 200 dollars in it, and offers to buy for 150 of them, at about 20 cents. */
const book = ({ trades = 12, held = 1000n, owed = 400n } = {}) =>
  bytes([now, 8], [now - 3600, 8], [trades, 8], [now, 8], ...[TOKEN / 5n, TOKEN / 5n, TOKEN / 5n, 60n * TOKEN, TOKEN / 5n - 1n, TOKEN / 5n + 1n, held * TOKEN, owed * TOKEN, 200n * TOKEN, 150n * TOKEN]
    .map((n): [bigint, number] => [n, 16]));
const traded = await takes("12 trades, with 1,000 XLM in the market and 400 of them owed to open offers", market, { state: book() });
await refuses("The same, but with 1,001 XLM owed", market, { state: book({ owed: 1001n }) }, traded);
await refuses("11 trades", market, { state: book({ trades: 11 }) }, traded);
check(await wouldPass(callOf(hub, "commit", await signed(market, { state: book({ held: 1_000_000n }) }))), "wrong amounts that break no rule pass");
say("The same with 1,000,000 XLM in the market, in a dry run only: the hub would take it, as the amounts are the operator's word");
await takes("13 trades, as the market goes home", market, { state: book({ trades: 13 }), release: true });

say("\nWhat players won and lost, where the hub's own rule is that all of them together never win more than they lose");
const token = Asset.native().contractId(net.passphrase);
await (await hub.set_cap({ operator, token, cap: 100n * TOKEN })).signAndSend();
const pair = [randomBytes(32), randomBytes(32)] as const;
for (const player of pair) await (await openHub(net, hubId, owner).deposit({ from: owner.publicKey(), operator, token, player, amount: 20n * TOKEN })).signAndSend();
/** The next results, signed by the operator. */
async function results(first: bigint, second: bigint) {
  const { number } = (await hub.standing({ operator })).result;
  const next = { number: number + 1n, block: 100n, state: randomBytes(32), tokens: [{ token, players: [{ player: pair[0], result: first * TOKEN }, { player: pair[1], result: second * TOKEN }] }] };
  return { operator, ...next, signatures: [{ signer: 0, signature: Buffer.from(operatorKey.sign(resultsMessage(hub, operator, next))) }] };
}
const won = () => Promise.all(pair.map(async (player) => (await hub.account({ operator, token, player })).result.result));
const posted = (await (await hub.post_results(await results(5n, -5n))).signAndSend()).getTransactionResponse!.txHash;
say(`Two players brought 20 XLM each. The first won 5 of the second's\n  accepted\n${link(posted)}`);
await refused("The first won 6, and the second lost 5", "Unbalanced", operatorKey, callOf(hub, "post_results", await results(6n, -5n)), (await landed(posted)).touches);
check((await won()).join() === [5n * TOKEN, -5n * TOKEN].join(), "the results are as before");
check(await wouldPass(callOf(hub, "post_results", await results(-5n, 5n))), "wrong results that add up pass");
say("The second won 5 of the first's, in a dry run only: the hub would take it, as who won is the operator's word");
process.exit(0);
