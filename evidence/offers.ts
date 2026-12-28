// Places and cancels the same offer on Stellar's own order book and on Exchange's, in turn, and times each from before it is
// signed until its result is known. The offer is 10 test XLM at a price nobody takes.
// Usage: node evidence/offers.ts [rounds] [gateway] [page]
// Only for Stellar's test network. Its accounts are new, and their keys are thrown away. Ctrl-C ends it once its open offer is
// cancelled, and an offer on Exchange ends by itself after a minute. A round in which anything fails is printed and not counted.

import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Asset, BASE_FEE, Keypair, Operation, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { engineAddress, friendbot, gas, lateBy, NETWORKS, openFlyby, openRpc, run, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { answers } from "../apps/exchange/src/book.ts";
import { Exchange } from "../apps/exchange/src/exchange.ts";
import { FEED, LOTS_PER_XLM } from "../apps/exchange/src/market.ts";

const [rounds = "20", gateway = "https://session.flyby.network", page = "https://exchange.flyby.network"] = process.argv.slice(2);
const XLM = 10;
/** TESTUSD for one XLM, far above what it trades at. */
const PRICE = 1;

const net = NETWORKS.testnet;
const server = openRpc(net);
const [seller, issuer] = [Keypair.random(), Keypair.random()];
await Promise.all([seller, issuer].map((key) => friendbot(net, key.publicKey())));
const buying = new Asset("TESTUSD", issuer.publicKey());
let account = await server.getAccount(seller.publicKey());
const LIMIT = 60;
/** How far this computer's clock is behind, in seconds. */
const late = await lateBy(server);

/** Signs and sends it, and waits until it is in a ledger. They close every five seconds, and it's sent at any moment between two: right
 * after one it would always have the longest wait. */
async function onStellar(operation: xdr.Operation) {
  await sleep(Math.random() * 5000);
  const from = performance.now();
  const tx = new TransactionBuilder(account, { fee: String(100 * Number(BASE_FEE)), networkPassphrase: net.passphrase })
    .addOperation(operation).setTimeout(LIMIT + late).build();
  tx.sign(seller);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`Stellar took no transaction: ${sent.status}`);
  for (;;) {
    const found = await server.getTransaction(sent.hash);
    if (found.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`${sent.hash} failed`);
    if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const ms = performance.now() - from;
      return { ms, hash: sent.hash, ledger: found.ledger, fee: found.resultXdr.feeCharged, result: found.resultXdr };
    }
    // Half a minute more, as the next answer may come from a server behind this one.
    if (found.latestLedgerCloseTime > Number(tx.timeBounds!.maxTime) + 30) throw new Error(`Stellar took ${sent.hash} into no ledger within ${LIMIT} seconds`);
    await sleep(100);
  }
}
/** The number of the offer that a transaction made. */
function made({ result }: xdr.TransactionResult) {
  const one = result.type === "txSuccess" ? result.results[0] : undefined;
  const sold = one?.type === "opInner" && one.tr.type === "manageSellOffer" ? one.tr.manageSellOfferResult : undefined;
  if (sold?.type !== "manageSellOfferSuccess" || sold.success.offer.type !== "manageOfferCreated") throw new Error("The offer isn't in Stellar's book");
  return String(sold.success.offer.offer.offerId);
}
await onStellar(Operation.changeTrust({ asset: buying }));
const offer = (amount: number, offerId = "0") =>
  Operation.manageSellOffer({ selling: Asset.native(), buying, amount: String(amount), price: String(PRICE), offerId });

const flyby = await openFlyby(gateway);
if (flyby.status.network.passphrase !== net.passphrase) throw new Error("That session is not on Stellar's test network");
const market = (await (await fetch(new URL("/market.json", page))).json()) as { app: string };
const app = engineAddress(market.app);
const wallet = flyby.wallet(randomBytes(32));
// For ten offers, as one that a failed round leaves holds its XLM for a minute.
if (!(await flyby.faucet(wallet.account.address, undefined, undefined, 10 * XLM))) throw new Error("The session's faucet has no XLM now");
await flyby.approve(wallet, engineAddress(flyby.status.tokens.find((t) => t.symbol === "XLM")!.engine), app, BigInt(Number(rounds) * XLM) * TOKEN);
const { place, cancel, depth } = Exchange.v0_1;
// Like Exchange's page, it hears of every price and trade and keeps reading the book, so it knows the newest block and has a line open.
flyby.follow({ contracts: [app, engineAddress(flyby.status.feeds.find((f) => f.name === FEED)!.engine)], take: () => {} });
setInterval(() => void depth.view({ client: flyby.client, address: app, args: undefined }).catch(() => {}), 1000);

async function onSession<T>(send: () => Promise<T>) {
  const from = performance.now();
  const result = await send();
  return { ms: performance.now() - from, result };
}

const times: Record<string, number[]> = { "Stellar, place": [], "Stellar, cancel": [], "Exchange, place": [], "Exchange, cancel": [] };
const ms = (n: number) => `${Math.round(n)} ms`;
let isStopped = false;
process.once("SIGINT", () => {
  isStopped = true;
  console.log("Stopping after this round. Press Ctrl-C again to stop at once");
});
console.log(`${new Date().toISOString()}, seller ${seller.publicKey()}, book ${market.app}\nat operator ${flyby.status.operator} of the hub ${flyby.status.hub}, where the seller is ${toBase58(wallet.account.address)}\n`);
async function round(i: number) {
  const placed = await onStellar(offer(XLM));
  const gone = await onStellar(offer(0, made(placed.result)));
  const order = { buy: false, price: BigInt(PRICE) * TOKEN / BigInt(LOTS_PER_XLM), lots: BigInt(XLM * LOTS_PER_XLM), rest: true, until: BigInt(Math.floor(Date.now() / 1000) + late + LIMIT) };
  const here = await onSession(() => run(wallet, place.invocation(app, gas(), { orders: [order], replace: false }), place));
  const answer = answers(here.result.receipt)[0]!;
  if (answer.open !== order.lots) throw new Error("The offer isn't in the book as it was sent");
  // Right behind another call Node opens a new line, which takes longer than the call. A browser sends both over one.
  await sleep(500);
  const taken = await onSession(() => run(wallet, cancel.invocation(app, gas(), { order: answer.id }), cancel));
  times["Stellar, place"]!.push(placed.ms);
  times["Stellar, cancel"]!.push(gone.ms);
  times["Exchange, place"]!.push(here.ms);
  times["Exchange, cancel"]!.push(taken.ms);
  console.log(`${i}. Stellar: placed in ${ms(placed.ms)}, cancelled in ${ms(gone.ms)}, fees ${placed.fee} and ${gone.fee} stroops
   https://testnet.steexp.com/tx/${placed.hash}
   https://testnet.steexp.com/tx/${gone.hash}
   Exchange: placed in ${ms(here.ms)}, cancelled in ${ms(taken.ms)}
   ${gateway}/blocks?from=${here.result.receipt.blockHeight} ${toBase58(here.result.transactionHash)}
   ${gateway}/blocks?from=${taken.result.receipt.blockHeight} ${toBase58(taken.result.transactionHash)}`);
}
let [tried, counted] = [0, 0];
while (tried < Number(rounds) && !isStopped) {
  try {
    await round(++tried);
    counted++;
  } catch (e) {
    console.log(`${tried}. Failed and not counted: ${e instanceof Error ? e.message : e}`);
    // One that Stellar never took leaves our number for the next ahead of its own, and one it did take needs a ledger to show.
    await sleep(10_000);
    account = await server.getAccount(seller.publicKey()).catch(() => account);
  }
}
console.log(`\n${counted} of ${tried} rounds counted`);
for (const [what, all] of Object.entries(times)) {
  if (!all.length) break;
  all.sort((a, b) => a - b);
  const middle = (all.length - 1) / 2;
  console.log(`${what}: median ${ms((all[Math.floor(middle)]! + all[Math.ceil(middle)]!) / 2)}, fastest ${ms(all[0]!)}, slowest ${ms(all.at(-1)!)}`);
}
process.exit();
