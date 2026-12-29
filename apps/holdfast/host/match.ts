// Eight bots play one round in an arena of their own on your session, and the winner goes to Stellar.
// Usage, with `npm start` running: npm run match [-- --gateway http://127.0.0.1:8787]

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { topUp } from "../../saved.ts";
import { openArena } from "./arena.ts";
import { startHost } from "./host.ts";
import { hold, playRound, summary, winOnStellar } from "./round.ts";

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

const room = fileURLToPath(new URL(`../data/match-${flyby.status.port}.json`, import.meta.url)), held = `${room}.pid`;
mkdirSync(dirname(room), { recursive: true, mode: 0o700 });
if (!hold(held)) fail("Another npm run match is playing on this session, with the same eight bots. Run it again when that one is done.");
process.on("exit", () => rmSync(held, { force: true }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));

console.log("Opening an arena for eight bots. The first time, that deploys two contracts and takes about half a minute.");
const { app, home } = await openArena(room, (report) => startHost(flyby, room, report, true), ({ note }) => note && console.log(note));
await topUp(flyby, engineAddress(app));

const { bots }: { bots: string[] } = JSON.parse(readFileSync(room, "utf8"));
const result = await playRound(flyby, app, bots, console.log).catch((e) => fail(why(e)));
console.log(`\n${summary(result)}`);
const tx = await winOnStellar(flyby, app, home, result.winner);
if (!tx) fail("The transaction of the win could not be found. It may still be on its way to Stellar.");
console.log(`The win on Stellar: ${network.passphrase.startsWith("Test") ? `https://testnet.steexp.com/tx/${tx}` : tx}`);
process.exit();
