// A program that spends a budget from outside the page. It has a key of its own, kept in data/, and can do only what the budget's
// owner signed. What it buys and when is up to you: change what `work` pays for.
// Usage: node apps/budget/agent.ts <the session's address> <the budgets' contract on it> <the page's address>. The page shows the whole line.
// It pays only while the shop is open and answers.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { load } from "../saved.ts";
import { Open } from "./src/open.ts";
import { look, Program } from "./src/program.ts";
import { Buyer } from "./src/buyer.ts";
import { exact, PRICE, signAt, soldTo, spentAt } from "./src/shop.ts";

const [gateway, contract, page] = process.argv.slice(2);
if (!gateway || !contract || !page) {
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

const REFUSED: Record<string, string> = { NotEnough: "Less is left than a purchase costs.", TooLate: "Its time is up.", NotHere: "It is over.", Stopped: "Its owner stopped this program." };
let last = "";
const trouble = (e: unknown) => {
  const why = e instanceof Error ? e.message : String(e);
  if (why !== last) console.log(`${why}. Trying again.`);
  last = why;
};
const open = new Open(join(import.meta.dirname, "data", `open-${contract}.json`), trouble);
const { origin } = new URL(page);
/** Whom it pays from each budget. */
const shops = new Map<bigint, string>();
const buyer = new Buyer(toBase58(program.address), (id) => soldTo(origin, contract, id), () => signAt(origin, contract), async (id) => {
  const budget = await look(flyby, app, id);
  return budget && spentAt(budget.programs, shops.get(id)!);
}, console.log);
void (async () => {
  for (;; await new Promise((done) => setTimeout(done, 500))) await buyer.look().catch(trouble);
})();
await program.work(PRICE, {
  ready: () => console.log(`Your program's address: ${toBase58(program.address)}\nPaste it on the page and open a budget. It starts once the money is in, and spends every budget that names it, whoever opened it.`),
  found: (id, { left, programs }, { per_minute, to }) => {
    const [shop, others] = [toBase58(to), programs.length - 1];
    shops.set(id, shop);
    console.log(`Budget ${id}: ${exact(left)} XLM${others ? `, shared with ${others} other ${others === 1 ? "program" : "programs"}` : ""}, ${exact(per_minute)} at once, all for ${shop}`);
    buyer.found(id, shop, spentAt(programs, shop));
    open.add(id);
  },
  paying: (id, order) => buyer.paying(id, order),
  sent: (id, order, isPaid) => {
    if (isPaid) last = "";
    buyer.sent(id, order, isPaid);
  },
  done: (id, why) => {
    console.log(`Budget ${id}: ${REFUSED[why]}`);
    buyer.done(id);
    open.done(id, why);
  },
  trouble,
}, { may: (id) => buyer.may(id), shop: () => buyer.shop, known: open.ids });
