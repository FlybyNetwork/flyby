// A shop on the web that is paid by x402 on Stellar. It sells Bitcoin's live price from a session: change what `work` gives.
// Usage: node apps/budget/web/sell.ts <the session's address> [--port 8402] [--url https://my.shop/price]
// It keeps its accounts and what it sold in data/. Some send the payments and pay the fees, and another is paid.

import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { friendbot, openFlyby, refill, TOKEN } from "@flyby/sdk";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { load } from "../../saved.ts";
import { exact, PRICE } from "../src/shop.ts";
import { livePrice } from "./price.ts";
import { inFolder, Till } from "./till.ts";

/** Each sends one payment in a ledger, so about one a second in all. */
const SENDERS = 5;

const { values, positionals: [session] } = parseArgs({ allowPositionals: true, options: { port: { type: "string", default: "8402" }, url: { type: "string" } } });
const url = values.url ?? `http://127.0.0.1:${values.port}/price`;
if (!session || !/^https?:/.test(url) || !URL.canParse(url)) {
  console.error("Usage: node apps/budget/web/sell.ts <session> [--port 8402] [--url https://my.shop/price]");
  process.exit(1);
}
const flyby = await openFlyby(session, { background: true }).catch(() => {
  console.error(`The session at ${session} doesn't answer. Check the address and your connection, and start this again.`);
  process.exit(1);
});
const net = flyby.status.network;
const data = join(import.meta.dirname, "../data");
const keys = load(join(data, "web-shop/keys.json"), () => ({ send: Array.from({ length: SENDERS }, () => Keypair.random().secret()), paid: Keypair.random().secret() }));
const [senders, to] = [keys.send.map((secret) => Keypair.fromSecret(secret)), Keypair.fromSecret(keys.paid).publicKey()];
for (const address of [...senders.map((key) => key.publicKey()), to]) {
  await friendbot(net, address);
  await refill(net, address, 100n * TOKEN);
}

const till = new Till(net, {
  keys: senders, to, asset: Asset.native().contractId(net.passphrase), kept: inFolder(join(data, "web-shop/sales")),
  goods: [{ url, amount: PRICE, about: "Bitcoin's live price in dollars", work: () => livePrice(flyby) }],
});
createServer(till.listener()).listen(Number(values.port), "127.0.0.1", () => {
  console.log(`Selling Bitcoin's price at ${url} for ${exact(PRICE)} test XLM an answer.\nIts address, for a budget to name: ${to}`);
});
