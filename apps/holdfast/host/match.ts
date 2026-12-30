// Eight bots play one round in an arena of their own on your session, and the winner goes to Stellar.
// Usage, with `npm start` running: npm run match [-- --gateway http://127.0.0.1:8787]

import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { holdFolder } from "../../../gateway/src/node.ts";
import { txPage } from "../../explorer.ts";
import { read, topUp } from "../../saved.ts";
import { openArena } from "./arena.ts";
import { startHost } from "./host.ts";
import { playRound, summary, winOnStellar } from "./round.ts";

const { values } = parseArgs({
  options: { gateway: { type: "string", default: "http://127.0.0.1:8787" } },
});
const fail = (...lines: string[]): never => {
  console.error(lines.join("\n"));
  process.exit(1);
};
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

const flyby = await openFlyby(values.gateway).catch((e) =>
  fail(`No session answers at ${values.gateway}. Start yours in another terminal, and run this again once it's ready:`, "  npm start -- --apps holdfast", `(${why(e)})`));
const { network } = flyby.status;

const room = fileURLToPath(new URL(`../data/match-${flyby.status.port}.json`, import.meta.url)), held = `${room}.lock`;
mkdirSync(held, { recursive: true, mode: 0o700 });
// Two would move the same eight bots.
try {
  process.once("exit", holdFolder(held, "npm run match"));
} catch (e) {
  fail(why(e));
}

console.log("Opening an arena for eight bots. The first time, that deploys two contracts and takes about half a minute.");
const { app, home } = await openArena(room, (report) => startHost(flyby, room, report, true), ({ note }) => note && console.log(note));
await topUp(flyby, engineAddress(app));

const { bots }: { bots: string[] } = read(room, "It holds keys, so put it back from a copy");
const result = await playRound(flyby, app, bots, console.log).catch((e) => fail(why(e)));
console.log(`\n${summary(result)}`);
const tx = await winOnStellar(flyby, app, home, result.winner);
if (!tx) fail("The transaction of the win could not be found. It may still be on its way to Stellar.");
console.log(`The win on Stellar: ${tx && network.passphrase.startsWith("Test") ? txPage(tx) : tx}`);
process.exit();
