// A program that spends a budget from outside the page. It has a key of its own, kept in data/, and can do only what the budget's
// owner signed. What it buys and when is up to you: change what `spend` pays for.
// Usage: node apps/budget/agent.ts <the session's address> <the budgets' contract on it>. The page shows both.

import { randomBytes } from "node:crypto";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { xlm } from "../money.ts";
import { load } from "../saved.ts";
import { Program } from "./src/program.ts";
import { PRICE } from "./src/shop.ts";

const [gateway, contract] = process.argv.slice(2);
if (!gateway || !contract) {
  console.error("Usage: node apps/budget/agent.ts <session> <contract>. The Budget page shows the whole line.");
  process.exit(1);
}
const app = engineAddress(contract);
const flyby = await openFlyby(gateway, { background: true });
const { key } = load(new URL(`./data/agent-${contract}.json`, import.meta.url).pathname, () => ({ key: randomBytes(32).toString("hex") }));
const program = new Program(flyby, app, Buffer.from(key, "hex"));
await program.ready();
console.log(`Your program's address: ${toBase58(program.address)}\nPaste it on the page and open a budget. The program starts once the money is in.`);

const REFUSED: Record<string, string> = { NotEnough: "The budget is spent.", TooLate: "The budget's time is up.", NotHere: "The budget is over." };
for (let pages = 20; ; pages = 1) {
  try {
    const budget = await program.find(PRICE, pages);
    if (budget) {
      console.log(`Budget ${budget.id}: ${xlm(budget.left)} XLM, ${xlm(budget.per_minute)} at once, all for ${toBase58(budget.to)}`);
      let count = 0;
      await program.spend(budget.id, PRICE, { paid: (order) => console.log(`${++count}. Paid ${xlm(PRICE)} XLM for order ${order}`) });
    }
  } catch (e) {
    const why = (e as Error).message;
    console.log(REFUSED[why] ?? `${why}. Trying again.`);
  }
  await new Promise((done) => setTimeout(done, 1000));
}
