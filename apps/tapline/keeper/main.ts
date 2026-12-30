// Usage: npm run keeper -- [--gateway http://127.0.0.1:8787] [--dir data/local] [--pool 40000] [--served ../../dist/tapline]

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { lasting, openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { Tapline } from "../src/tapline.ts";
import { DOLLAR, inUnits, type Pair, PAIRS, STAKES } from "../src/market.ts";
import { publish } from "../../bring.ts";
import { endAfter } from "../../ending.ts";
import { watchRest } from "../../rest.ts";
import { topUp } from "../../saved.ts";
import type { Board } from "../src/income.ts";
import { fileFor, startIncome } from "./income.ts";
import { startKeeper } from "./keeper.ts";
import { olderMarket } from "./older.ts";

const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/local" },
    pool: { type: "string", default: "40000" },
    served: { type: "string" },
  },
});
const log = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));

const flyby = await openFlyby(values.gateway, { background: true });
const { hub, operator, network, tokens } = flyby.status;
const why = olderMarket(values.dir, flyby.status.port);
if (why) {
  console.error(why);
  process.exit(1);
}
/** Of Bitcoin's market the files are older than there were others. */
const fileOf = (kind: string, name: string) => join(values.dir, `${kind}-${name === "btc" ? "" : `${name}-`}${flyby.status.port}.json`);
/** A file is there from before its contract is. */
const isMade = (file: string) => existsSync(file) && !!JSON.parse(readFileSync(file, "utf8")).app;
const ending = new Set<Awaited<ReturnType<typeof startKeeper>>>();
/** Bets that are open in a market that was replaced still have to be settled, whether or not the new one gets its pool. */
async function end(old: string, pair: Pair) {
  const ended = await startKeeper(flyby, { file: old, pool: 0n, leastStake: 0n, pair, ending: true, report: log });
  ending.add(ended);
  const done = async () => {
    // The last settlement may still be undone, and nobody looks again after this.
    await lasting(flyby);
    await ended.stop();
    // Its keys stay, as the old pool is theirs.
    renameSync(old, `${old}.${toBase58(ended.app)}.ended`);
    // Stopping it once more would write the file anew.
    ending.delete(ended);
    log({ kind: "ended", app: toBase58(ended.app) });
  };
  const look = async () => {
    try {
      if (ended.isDone()) return await done();
    } catch (e) {
      log({ kind: "retrying", job: "end", why: String(e) });
    }
    setTimeout(look, 1000);
  };
  void look();
}
for (const [name, pair] of Object.entries(PAIRS)) {
  const old = fileOf("keeper", name);
  if (isMade(old)) await end(old, pair);
}

const page = new URL("../public/", import.meta.url);
mkdirSync(page, { recursive: true });
const keepers: Awaited<ReturnType<typeof startKeeper>>[] = [];
const markets: { name: Board; app: (typeof keepers)[number]["app"] }[] = [];
const rest = watchRest(values.gateway, () => [...keepers, ...ending].some((keeper) => keeper.openTaps() > 0));
/** Whether the page that is up stays, as Bitcoin's market is older than this code. */
let isOld = false;
/** Makes a market, or goes on with it. The page reads its file to find it. */
async function open(name: string, pair: Pair) {
  let keeper: Awaited<ReturnType<typeof startKeeper>> | undefined;
  const tell = () => keeper && publish(fileURLToPath(new URL(pair.file, page)), { hub, operator, network, tokens, app: toBase58(keeper.app), home: keeper.home(), waysOut: [toBase58(Tapline.v0_1.settle.entrypoint)] }, values.served);
  keeper = await startKeeper(flyby, {
    file: fileOf("market", name),
    pool: BigInt(values.pool) * DOLLAR,
    leastStake: inUnits(Math.min(...STAKES)),
    pair,
    isAlone: rest.rests,
    report: (event) => {
      isOld ||= event.kind === "old contract";
      // Its contract on Stellar may be made after the market is open.
      // The contract is there from its first try on, also if the market never gets to it.
      if (event.kind === "kept" || event.job === "tell Stellar") tell();
      log({ ...event, market: name });
    },
  });
  keepers.push(keeper);
  markets.push({ name: name as Board, app: keeper.app });
  tell();
}
const { btc, ...others } = PAIRS;
await open("btc", btc);
// One after the other, as all pools come from the same faucet. Bitcoin's bets are settled meanwhile.
for (const [name, pair] of Object.entries(others)) {
  // Nobody could reach one that the page does not know, and it would take a pool all the same.
  if (isOld && !isMade(fileOf("market", name))) {
    rmSync(new URL(pair.file, page), { force: true });
    continue;
  }
  // Each try goes on where the last one stopped. One call that fails must not cost the market.
  for (let tries = 1; ; tries++) {
    try {
      await open(name, pair);
      break;
    } catch (e) {
      log({ kind: "warning", why: `No market for ${pair.name} yet: ${e}` });
      if (tries === 2) {
        // One of an earlier session would send players nowhere.
        rmSync(new URL(pair.file, page), { force: true });
        break;
      }
      await new Promise((done) => setTimeout(done, 5000));
    }
  }
}
const income = await startIncome(flyby, {
  file: fileFor(values.dir, flyby.status.port),
  markets,
  pages: [fileURLToPath(page), ...(values.served ? [values.served] : [])],
  report: log,
});
log({ kind: "ready", apps: keepers.map(({ app }) => toBase58(app)) });
const fill = () => keepers.forEach(({ app }) => void topUp(flyby, app).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) })));
fill();
setInterval(fill, 600_000);

endAfter(() => [income, ...keepers, ...ending].map(async (one) => one.stop()), "what it was settling or saving is taken up at the next start, but a contract it was just making may be made again");
