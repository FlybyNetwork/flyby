// Usage: npm run keeper -- [--gateway http://127.0.0.1:8787] [--dir data/local] [--pool 40000] [--served ../../dist/tapline]

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openFlyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { Tapline } from "../src/tapline.ts";
import { DOLLAR, inUnits, type Pair, PAIRS, STAKES } from "../src/market.ts";
import { signs } from "../../alive.ts";
import { publish, put } from "../../bring.ts";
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
const fileOf = (name: string) => join(values.dir, `market-${name === "btc" ? "" : `${name}-`}${flyby.status.port}.json`);
/** A file is there from before its contract is. */
const isMade = (file: string) => existsSync(file) && !!JSON.parse(readFileSync(file, "utf8")).app;
/** The page waits for the other boards until the program has run for so long. At home `start.ts` gives it ten minutes in all. */
const PAGE_S = 480;

const page = new URL("../public/", import.meta.url);
const sign = signs(log);
setInterval(sign.alive, 10_000);
mkdirSync(page, { recursive: true });
const keepers: Awaited<ReturnType<typeof startKeeper>>[] = [];
const markets: { name: Board; app: (typeof keepers)[number]["app"] }[] = [];
let income: Awaited<ReturnType<typeof startIncome>> | undefined;
/** Once this is told to end, nothing more begins, and a market that comes up all the same is stopped with the others. */
let isEnding = false;
const ends: Promise<void>[] = [];
const never = new Promise<never>(() => {});
// Before the first is open, as Bitcoin's bets are settled while XLM's pool still fills.
endAfter(async () => {
  isEnding = true;
  ends.push(...[...(income ? [income] : []), ...keepers].map(async (one) => one.stop()));
  let over: PromiseSettledResult<void>[];
  do over = await Promise.allSettled(ends); while (over.length < ends.length);
  const failed = over.flatMap((one) => (one.status === "rejected" ? [one.reason] : []));
  if (failed.length) throw new AggregateError(failed);
}, "what it was settling or saving is taken up at the next start, but a contract it was just making may be made again");
const rest = watchRest(values.gateway, () => keepers.some((keeper) => keeper.openTaps() > 0));
/** Whether the page that is up stays, as Bitcoin's market is older than this code. */
let isOld = false;
/** Makes a market, or goes on with it. The page reads its file to find it. */
async function open(name: string, pair: Pair) {
  if (isEnding) return never;
  let keeper: Awaited<ReturnType<typeof startKeeper>> | undefined;
  let telling: Promise<void> | undefined;
  /** Only this is tried again if it fails. The market plays meanwhile, but until its file is there first, all that comes after it waits, as the page is
   * built with that. Each try writes what is known by then, so one at a time is enough. */
  const tell = () => (telling ??= write().finally(() => { telling = undefined; }));
  async function write() {
    while (keeper) {
      try {
        return publish(fileURLToPath(new URL(pair.file, page)), { hub, operator, network, tokens, app: toBase58(keeper.app), home: keeper.home(), waysOut: [toBase58(Tapline.v0_1.settle.entrypoint)] }, values.served);
      } catch (e) {
        log({ kind: "retrying", job: "publish the market", why: String(e) });
        await new Promise((done) => setTimeout(done, 5000));
      }
    }
  }
  keeper = await startKeeper(flyby, {
    file: fileOf(name),
    pool: BigInt(values.pool) * DOLLAR,
    leastStake: inUnits(Math.min(...STAKES)),
    pair,
    isAlone: rest.rests,
    signs: sign,
    report: (event) => {
      isOld ||= event.kind === "old contract";
      // Its contract on Stellar may be made after the market is open.
      // The contract is there from its first try on, also if the market never gets to it.
      if (event.kind === "kept" || event.job === "tell Stellar") void tell();
      log({ ...event, market: name });
      // `start.ts` ends one that isn't ready in time, and gives the last line here as the reason.
      if (event.kind === "filling the pool" && event.why) console.error(`${pair.name}'s pool has ${event.has} of ${event.of} test dollars: ${event.why}`);
    },
  });
  if (isEnding) {
    ends.push(keeper.stop());
    return never;
  }
  keepers.push(keeper);
  markets.push({ name: name as Board, app: keeper.app });
  await tell();
}
const { btc, ...others } = PAIRS;
await open("btc", btc);
// One after the other, as all pools come from the same faucet. Bitcoin's bets are settled meanwhile.
const tried: Promise<void>[] = [];
const all = Promise.all(Object.entries(others).map(async ([name, pair]) => {
  // Nobody could reach one that the page does not know, and it would take a pool all the same.
  if (isOld && !isMade(fileOf(name))) return;
  let enough = () => {};
  tried.push(new Promise((done) => { enough = done; }));
  // Each try goes on where the last one stopped. What keeps failing doesn't hold up the page.
  for (let tries = 1; ; tries++) {
    try {
      await open(name, pair);
      return enough();
    } catch (e) {
      log({ kind: "warning", why: `No market for ${pair.name} yet: ${e}` });
      if (tries === 2) enough();
      await new Promise((done) => setTimeout(done, tries === 1 ? 5000 : 180_000));
    }
  }
}));
await Promise.race([Promise.all(tried), new Promise((done) => setTimeout(done, Math.max(0, PAGE_S - process.uptime()) * 1000))]);
const noteAll = () => startIncome(flyby, {
  file: fileFor(values.dir, flyby.status.port),
  markets: [...markets],
  pages: [fileURLToPath(page), ...(values.served ? [values.served] : [])],
  report: log,
});
// A file of an earlier session would send players nowhere.
for (const [name, pair] of Object.entries(others)) if (!markets.some((market) => market.name === name)) rmSync(new URL(pair.file, page), { force: true });
let known = markets.length;
income = await noteAll();
log({ kind: "ready", apps: keepers.map(({ app }) => toBase58(app)) });
const fill = () => keepers.forEach(({ app }) => void topUp(flyby, app).catch((e) => log({ kind: "retrying", job: "top up", why: String(e) })));
fill();
setInterval(fill, 600_000);
// The page was built without a board that opened later. Also one from before this code, as it knows every board that was made then.
if (values.served) setInterval(() => {
  for (const { name } of markets) {
    const to = join(values.served!, PAIRS[name].file);
    // The next round tries again.
    if (existsSync(values.served!) && !existsSync(to)) try { put(fileURLToPath(new URL(PAIRS[name].file, page)), to); } catch (e) { log({ kind: "retrying", job: "add the board to the page", why: String(e) }); }
  }
}, 10_000);
void all.then(async () => {
  if (markets.length === known) return;
  known = markets.length;
  await income?.stop();
  // A stop from now on is for these: one more note of those before would be saved over theirs, without the new board.
  const both = noteAll();
  income = { stop: async () => (await both).stop() };
  fill();
});
