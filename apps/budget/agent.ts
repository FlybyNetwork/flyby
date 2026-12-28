// A program that spends a budget from outside the page. It has a key of its own, kept in data/, and can do only what the budget's
// owner signed. What it buys and when is up to you: change what `work` pays for.
// Usage: node apps/budget/agent.ts <the session's address> <the budgets' contract on it> <the page's address>. The page shows the whole line.
// Without the page's address it pays, but can't read what the shop answers.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { load } from "../saved.ts";
import { Program } from "./src/program.ts";
import { Buyer } from "./src/buyer.ts";
import { exact, PRICE, soldTo } from "./src/shop.ts";

const [gateway, contract, page] = process.argv.slice(2);
if (!gateway || !contract) {
  console.error("Usage: node apps/budget/agent.ts <session> <contract> <page>. The Budget page shows the whole line.");
  process.exit(1);
}
const app = engineAddress(contract);
const flyby = await openFlyby(gateway, { background: true }).catch(() => {
  console.error(`The session at ${gateway} doesn't answer. Check the address and your connection, and start this again.`);
  process.exit(1);
});
const { key } = load(join(import.meta.dirname, "data", `agent-${contract}.json`), () => ({ key: randomBytes(32).toString("hex") }));
const program = new Program(flyby, app, Buffer.from(key, "hex"));
console.log("Getting ready. In a busy session that can take a few minutes.");

const REFUSED: Record<string, string> = { NotEnough: "Less is left than a purchase costs.", TooLate: "Its time is up.", NotHere: "It is over." };
let last = "";
const trouble = (e: unknown) => {
  const why = e instanceof Error ? e.message : String(e);
  if (why !== last) console.log(`${why}. Trying again.`);
  last = why;
};
const buyer = page ? new Buyer((id) => soldTo(new URL(page).origin, contract, id), console.log) : undefined;
if (!buyer) console.log("It wasn't given the page's address, so it can't read what it buys.");
void (async () => {
  for (; buyer; await new Promise((done) => setTimeout(done, 500))) await buyer.look().catch(trouble);
})();
await program.work(PRICE, {
  ready: () => console.log(`Your program's address: ${toBase58(program.address)}\nPaste it on the page and open a budget. It starts once the money is in, and spends every budget that names it, whoever opened it.`),
  found: (id, { left, per_minute, to }) => console.log(`Budget ${id}: ${exact(left)} XLM, ${exact(per_minute)} at once, all for ${toBase58(to)}`),
  paid: (id, order) => {
    last = "";
    if (buyer) buyer.paid(id, order);
    else console.log(`Budget ${id}: paid ${exact(PRICE)} XLM for order ${order}`);
  },
  done: (id, why) => {
    console.log(`Budget ${id}: ${REFUSED[why]}`);
    buyer?.done(id);
  },
  trouble,
});
