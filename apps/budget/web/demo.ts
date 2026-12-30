// Shows a program that pays a shop on the web by x402 from a budget on Stellar, in one command and about two minutes: the owner signs
// the budget, the program pays and gets its answers, and what the owner didn't allow is refused.
// Usage: node apps/budget/web/demo.ts [<the session's address>]. The shop sells the session's price of Bitcoin.

import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { friendbot, openFlyby, openRpc, TOKEN, uploadCode } from "@flyby/sdk";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { pageOf, txPage } from "../../explorer.ts";
import { exact, PRICE } from "../src/shop.ts";
import { Buyer, inFolder } from "./buyer.ts";
import { close, keepReady, look, open } from "./budgets.ts";
import { livePrice } from "./price.ts";
import { inFolder as salesIn, Till } from "./till.ts";

/** Enough for three answers and not for four, at whatever pace. */
const [TOTAL, LIMIT, TIME_S] = [35n * PRICE / 10n, TOKEN, 600];

const [session = "http://127.0.0.1:8787"] = process.argv.slice(2);
const begun = performance.now();
const say = (text: string) => console.log(`${((performance.now() - begun) / 1000).toFixed(1).padStart(5)} s  ${text}`);
const flyby = await openFlyby(session, { background: true }).catch(() => {
  console.error(`The session at ${session} doesn't answer. Check the address and your connection, and start this again.`);
  process.exit(1);
});
const net = flyby.status.network;
const seen = (page: (id: string) => string, id: string) => (net.passphrase.startsWith("Test") ? page(id) : id);
const token = Asset.native().contractId(net.passphrase);
const [owner, sender, till, program] = Array.from({ length: 4 }, () => Keypair.random()) as [Keypair, Keypair, Keypair, Keypair];
const folder = mkdtempSync(join(tmpdir(), "budget-web-"));

const server = createServer((request, response) => void answer(request, response));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/price`;
const shop = (to: string, amount = PRICE) => new Till(net, {
  keys: [sender], to, asset: token, kept: salesIn(join(folder, "shop")), goods: [{ url, amount, about: "Bitcoin's live price in dollars", work: () => livePrice(flyby) }],
}).listener();
let answer: RequestListener = shop(till.publicKey());

await Promise.all([owner, sender, till].map((key) => friendbot(net, key.publicKey())));
say("An owner and a shop have new accounts on Stellar with test XLM");
await uploadCode(net, owner, readFileSync(new URL("../../../contracts/stellar/flyby_allowance.wasm", import.meta.url)));
const budget = await open(net, owner.publicKey(), owner, 0, { agent: program.publicKey(), token, to: [till.publicKey()], perMinute: LIMIT, time: TIME_S, total: TOTAL });
say(`The owner signed a budget: ${exact(TOTAL)} XLM, at most ${exact(LIMIT)} at once, for ${TIME_S / 60} minutes, only to ${till.publicKey()}\n         ${seen(pageOf, budget)}`);

await keepReady(net, owner, budget, await look(net, budget));

const buyer = new Buyer(net, budget, program, inFolder(join(folder, "program")));
const refused = (work: Promise<unknown>) => work.then(() => { throw new Error("It should have been refused"); }, (e: Error) => e.message);
const paid: string[] = [];
const buy = async () => {
  const { answer, transaction } = await buyer.buy(url, PRICE, () => {});
  paid.push(transaction!);
  return `${answer}\n         ${seen(txPage, transaction!)}`;
};
const { status, headers } = await fetch(url);
say(`GET ${url} answers ${status} with ${[...headers.keys()].filter((name) => name.startsWith("payment")).join(", ").toUpperCase()}`);
say(`Paid ${exact(PRICE)} XLM for ${await buy()}`);

const honest = answer;
let lost = 0;
answer = (request, response) => {
  if (request.headers["payment-signature"] && !lost++) response.end = (() => response.destroy()) as never;
  return honest(request, response);
};
say(`Paid ${exact(PRICE)} XLM. The shop's first answer was lost, and the same payment had it again: ${await buy()}`);
answer = honest;
say("Two at once, with money left for one. It takes a minute until it's sure that the other can't be paid any more");
const both = await Promise.allSettled([buy(), buy()]);
const [one, other] = [both.find(({ status }) => status === "fulfilled"), both.find(({ status }) => status === "rejected")] as [PromiseFulfilledResult<string>, PromiseRejectedResult];
if (!one || !other) throw new Error("One of the two should have been refused");
say(`Paid ${exact(PRICE)} XLM for ${one.value}`);
say(`The other: ${other.reason.message}`);
answer = shop(till.publicKey(), 2n * PRICE);
say(`A shop that raised its price: ${await refused(buyer.buy(url, PRICE, () => {}))}`);
answer = shop(owner.publicKey());
say(`A shop at another address: ${await refused(buyer.buy(url, PRICE, () => {}))}`);

const { spent } = await buyer.look();
if (new Set(paid).size !== 3 || spent !== 3n * PRICE) throw new Error(`${paid.length} answers, and the budget says ${exact(spent)} XLM was spent`);
const { balance } = await openRpc(net).getAccountEntry(till.publicKey());
if (balance !== 10_000n * TOKEN + spent) throw new Error(`The shop has ${exact(balance)} XLM`);
say(`The budget says ${exact(spent)} XLM was spent, and the shop's account has as much more`);
say(`The owner ended it, and ${exact(await close(net, owner, budget))} XLM came back`);
server.close();
rmSync(folder, { recursive: true });
process.exit(0);
