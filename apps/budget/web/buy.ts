// A program that buys once at a web address that asks for payment by x402, from a budget on Stellar.
// Usage: node apps/budget/web/buy.ts [<the budget's address> <the web address>] [--most 0.01]
// Without the two it prints the program's own address, which a budget has to name. The answer goes to the standard output.

import { join } from "node:path";
import { parseArgs } from "node:util";
import { NETWORKS, TOKEN } from "@flyby/sdk";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { load } from "../../saved.ts";
import { exact } from "../src/shop.ts";
import { Buyer, inFolder } from "./buyer.ts";

const data = join(import.meta.dirname, "../data");
const { values, positionals: [budget, url] } = parseArgs({ allowPositionals: true, options: { most: { type: "string", default: "0.01" } } });
const key = Keypair.fromSecret(load(join(data, "web-program/key.json"), () => ({ secret: Keypair.random().secret() })).secret);
if (!budget && !url) {
  console.log(`Your program's address: ${key.publicKey()}`);
  process.exit(0);
}
const most = Number(values.most) * Number(TOKEN);
if (!budget || !StrKey.isValidContract(budget) || !url || !URL.canParse(url) || !(most >= 1)) {
  console.error("Usage: node apps/budget/web/buy.ts <the budget's address, C…> <the web address> [--most 0.01]");
  process.exit(1);
}
const print = (answer: Buffer) => new Promise<void>((done, fail) => process.stdout.write(answer, (e) => (e ? fail(e) : done())));
const buyer = new Buyer(NETWORKS.testnet, budget, key, inFolder(join(data, "web-program/payments")));
try {
  const { transaction, amount } = await buyer.buy(url, BigInt(Math.round(most)), ({ answer }) => print(answer));
  console.error(amount ? `Paid ${exact(amount)} XLM. The shop says in ${transaction ?? "no transaction"}` : "It cost nothing");
  const { total, spent } = await buyer.look();
  console.error(`${exact(total - spent)} XLM is left`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
