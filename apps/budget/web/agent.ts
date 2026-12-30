// A program that a language model decides for: it does a task with a budget on Stellar, and buys at shops on the web by x402.
// Usage: node apps/budget/web/agent.ts <the budget's address> <a shop's web address>... --model <name> --at <the model server's address> --task "…"
//   [--most 0.01]  the most XLM for one purchase
// The server can run on this computer. It needs the interface with /chat/completions, and tool calls. Its key, if it wants one, comes from
// MODEL_KEY. The program's own key is the one of buy.ts, which prints its address.

import { join } from "node:path";
import { parseArgs } from "node:util";
import { NETWORKS } from "@flyby/sdk";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { typed } from "../../money.ts";
import { load } from "../../saved.ts";
import { alone, Buyer, inFolder } from "./buyer.ts";
import { type Purchase, served, work } from "./mind.ts";

const { values, positionals: [budget, ...shops] } = parseArgs({
  allowPositionals: true, options: { model: { type: "string" }, at: { type: "string" }, task: { type: "string" }, most: { type: "string", default: "0.01" } },
});
const { model, at, task } = values;
if (!budget || !StrKey.isValidContract(budget) || !shops.length || !shops.every((shop) => URL.canParse(shop)) || !model || !at || !URL.canParse(at) || !task) {
  console.error('Usage: node apps/budget/web/agent.ts <budget, C…> <shop>... --model <name> --at <http://127.0.0.1:8080/v1> --task "…" [--most 0.01]');
  process.exit(1);
}
const data = join(import.meta.dirname, "../data/web-program");
try {
  alone(data);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const key = Keypair.fromSecret(load(join(data, "key.json"), () => ({ secret: Keypair.random().secret() })).secret);
const buyer = new Buyer(NETWORKS.testnet, budget, key, inFolder(join(data, "payments")));
const bought = inFolder<Purchase>(join(data, "bought"));
/** A model and a shop may say anything, also what a terminal would obey. */
const say = (text: string) => console.log(text.replace(/[^\P{C}\n]/gu, "?"));
say(`The task: ${task}\nThe model: ${model}`);
try {
  await work(task, served(at, model, process.env.MODEL_KEY), buyer, { shops, most: typed(values.most) }, bought, say);
} catch (e) {
  say(`${(e as Error).message}\nWhat it bought is kept. Start the same task again, and it goes on with that.`);
  process.exitCode = 1;
}
say(await buyer.left());
