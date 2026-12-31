// One whole trade on Exchange between two new accounts: an offer, the order that takes it, what each side has afterwards, and the
// market's record on Stellar once the trade is in it.
// Usage: node evidence/trade.ts [gateway] [page]
// Only for Stellar's test network, and for a session of your own, as the trade counts in the book's record.

import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, gas, NETWORKS, openFlyby, run, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { answers } from "../apps/exchange/src/book.ts";
import { Exchange, exchange } from "../apps/exchange/src/exchange.ts";
import { readKept } from "../apps/exchange/src/kept.ts";
import { LOT, LOTS_PER_XLM } from "../apps/exchange/src/market.ts";

const [gateway = "http://127.0.0.1:8787", page = "http://127.0.0.1:5175"] = process.argv.slice(2);
const XLM = 10;

const flyby = await openFlyby(gateway);
const { client, status } = flyby;
if (status.network.passphrase !== NETWORKS.testnet.passphrase) throw new Error("That session is not on Stellar's test network");
const market = (await (await fetch(new URL("/market.json", page))).json()) as { app: string; maker: string; home: string };
const app = engineAddress(market.app);
const { place, depth, kept } = Exchange.v0_1;
const token = (symbol: string) => engineAddress(status.tokens.find((t) => t.symbol === symbol)!.engine);
const [xlm, dollar] = [token("XLM"), token("TESTUSD")];
const text = (units: bigint) => (Number(units) / Number(TOKEN)).toFixed(7);
const dollars = (price: bigint) => text(price * BigInt(LOTS_PER_XLM));

async function account() {
  const wallet = flyby.wallet(randomBytes(32));
  // It refuses more than a third of what it has left, and fetches more by and by.
  for (let tries = 0; !(await flyby.faucet(wallet.account.address, undefined, undefined, 10 * XLM)); tries++) {
    if (tries === 36) throw new Error("The session's faucet has nothing");
    await sleep(5000);
  }
  for (const one of [xlm, dollar]) await flyby.approve(wallet, one, app, 1n << 100n);
  return wallet;
}
type Wallet = Awaited<ReturnType<typeof account>>;
const holds = async ({ account }: Wallet) => ({ xlm: await flyby.balance(xlm, account.address), dollar: await flyby.balance(dollar, account.address) });
const tallied = async () => (await kept.view({ client, address: app, args: undefined })).value.tally;
const onStellar = async () => (await readKept(flyby, market.home)).market;

const [seller, buyer] = [await account(), await account()];
const nameOf = (key: Uint8Array) => {
  const account = toBase58(key as typeof app);
  return { [toBase58(seller.account.address)]: "the seller", [toBase58(buyer.account.address)]: "the buyer", [market.maker]: "the market maker" }[account] ?? account;
};
console.log(`${new Date().toISOString()}, book ${market.app} at operator ${status.operator} of the hub ${status.hub}
Its record on Stellar: ${market.home}
Seller ${toBase58(seller.account.address)}
Buyer  ${toBase58(buyer.account.address)}\n`);

const trades: string[] = [];
flyby.follow({
  contracts: [app],
  take: (events) => {
    for (const e of events) {
      const trade = exchange.v0_1.TradeEvent.decode(e);
      if (trade) trades.push(`block ${e.block}: ${nameOf(trade.topics.taker)} ${trade.fields.buy ? "bought" : "sold"} ${Number(trade.fields.lots) / LOTS_PER_XLM} XLM at $${dollars(trade.fields.price)}, from offer ${trade.fields.order} of ${nameOf(trade.topics.maker)}`);
    }
  },
});
const [before, talliedBefore, savedBefore] = [await Promise.all([seller, buyer].map(holds)), await tallied(), await onStellar()];

async function order(wallet: Wallet, buy: boolean, price: bigint) {
  const from = performance.now();
  const { receipt, transactionHash } = await run(wallet, place.invocation(app, gas(), { orders: [{ buy, price, lots: BigInt(XLM * LOTS_PER_XLM), rest: !buy, until: 0n }], replace: false }), place);
  return { ...answers(receipt)[0]!, ms: Math.round(performance.now() - from), block: receipt.blockHeight, hash: toBase58(transactionHash) };
}
// Between the best offers, so that nobody else's is taken first.
const { bids: [bid], asks: [ask] } = (await depth.view({ client, address: app, args: undefined })).value;
if (!bid || !ask) throw new Error("The market maker has no offers in the book now");
const price = (bid.price + ask.price) / 2n;
console.log(`Best offers before: $${dollars(bid.price)} to buy and $${dollars(ask.price)} to sell`);
const offer = await order(seller, false, price);
console.log(`1. The seller offers ${XLM} XLM at $${dollars(price)}: block ${offer.block}, ${offer.ms} ms, offer ${offer.id}\n   ${offer.hash}`);
const taken = await order(buyer, true, price);
console.log(`2. The buyer orders ${XLM} XLM at up to that: block ${taken.block}, ${taken.ms} ms, got ${Number(taken.traded) / LOTS_PER_XLM} XLM for $${text(taken.quote)}\n   ${taken.hash}`);
await sleep(1000);
console.log(`   What the book told everyone:\n${trades.map((trade) => `   ${trade}`).join("\n")}`);

const after = await Promise.all([seller, buyer].map(holds));
const change = (units: bigint) => `${units < 0n ? "-" : "+"}${text(units < 0n ? -units : units)}`;
console.log("3. What each has more or less than before:");
["Seller", "Buyer "].forEach((who, i) => console.log(`   ${who} ${change(after[i]!.xlm - before[i]!.xlm)} XLM, ${change(after[i]!.dollar - before[i]!.dollar)} TESTUSD`));

const tally = await tallied();
console.log(`4. The book's count on the session: ${talliedBefore.trades} trades before, ${tally.trades} after, the last at $${dollars(tally.last)}`);
const from = Date.now();
let record = await readKept(flyby, market.home);
while (!record.commit || !record.market || record.market.trades < tally.trades) {
  if (Date.now() - from > 600_000) throw new Error("Stellar's record doesn't have the trade after 10 minutes, or its transaction can't be found");
  await sleep(5000);
  record = await readKept(flyby, market.home, record);
}
const { commit, market: saved } = record;
console.log(`5. Its record on Stellar, ${Math.round((Date.now() - from) / 1000)} s later: ${savedBefore?.trades ?? 0} trades before, ${saved.trades} after, the last at $${text(saved.last)}, ${text(saved.volume)} XLM since the save before
   The market holds ${text(saved.base_held)} XLM and owes ${text(saved.base_owed)} to open offers, and ${text(saved.quote_held)} and ${text(saved.quote_owed)} TESTUSD
   https://testnet.steexp.com/tx/${commit.tx}`);

const sum = price * BigInt(XLM * LOTS_PER_XLM), amount = BigInt(XLM * LOTS_PER_XLM * LOT);
const wrong = Object.entries({
  "the buyer took the seller's whole offer": trades.length === 1 && taken.traded === BigInt(XLM * LOTS_PER_XLM) && taken.quote === sum,
  "the seller gave the XLM and got the dollars": before[0]!.xlm - after[0]!.xlm === amount && after[0]!.dollar - before[0]!.dollar === sum,
  "the buyer got the XLM and gave the dollars": after[1]!.xlm - before[1]!.xlm === amount && before[1]!.dollar - after[1]!.dollar === sum,
  "Stellar has the session's count and price": saved.trades === tally.trades && saved.last === tally.last * BigInt(LOTS_PER_XLM),
}).filter(([what, isSo]) => (console.log(`${isSo ? "ok" : "NOT SO"}: ${what}`), !isSo));
process.exit(wrong.length ? 1 : 0);
