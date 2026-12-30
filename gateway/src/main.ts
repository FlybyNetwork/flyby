// Runs a Flyby session and its public gateway.
// Usage: npm start -- [--network local|testnet] [--rpc https://…] [--dir data/local] [--hub C...]
//   [--feed ETH/USD] [--url https://my.gateway] [--council http://one:8790,http://two:8790 [--threshold 3]] [--closing]
//   [--cap XLM=5000000] [--take-over <number>] [--app-fees <XLM a day>] [--cash-outs <number a day>] [--keep-hours 72]

import { existsSync } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fund, isAtWork, NETWORKS, NotTaken, readBacking, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";
import { Callers, listedIn } from "./callers.ts";
import { waysOut } from "./journal.ts";
import { joiningIn } from "./change.ts";
import { checkThreshold, leastThreshold, reachedBy, refusedLately } from "./council.ts";
import { openLine } from "./line.ts";
import { changes, startAlarm } from "./alarm.ts";
import { catchUp, lastTime } from "./catch-up.ts";
import { backed, checked, stellarIndex } from "./index-price.ts";
import { GAP_MS, startPace } from "./pace.ts";
import { exchanges } from "./exchanges.ts";
import { startNames } from "./names.ts";
import { checkForCouncil, neededBy, neededIn } from "./node.ts";
import { calm, type CalmSource, canMark, careful, postPrices, type PriceSource, shown, stoppedIn, together, unless } from "./prices.ts";
import { installUntil } from "./install.ts";
import { reflector } from "./reflector.ts";
import { endsEarly, lasting, type Room, roomIn, shortOf } from "./space.ts";
import { GIFT, newAccount, setBack, startServer } from "./server.ts";
import { checkCaps, clockFault, clockOff, FEEDS, startSession } from "./session.ts";
import { NothingGiven } from "./stock.ts";
import { indexLag } from "./tail.ts";
import { hours, load } from "./text.ts";
import { THRUPUT } from "./version.ts";
import { listenFor } from "./within.ts";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: "local" },
    rpc: { type: "string" },
    dir: { type: "string" },
    hub: { type: "string" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8787" },
    "block-ms": { type: "string", default: "10" },
    feed: { type: "string", multiple: true, default: [] },
    url: { type: "string" },
    council: { type: "string" },
    threshold: { type: "string" },
    "behind-proxy": { type: "boolean", default: false },
    closing: { type: "boolean", default: false },
    cap: { type: "string", multiple: true, default: [] },
    "take-over": { type: "string" },
    "keep-hours": { type: "string" },
    "app-fees": { type: "string" },
    "cash-outs": { type: "string" },
  },
});
const { network } = values;
if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
const stellar = { ...NETWORKS[network], ...(values.rpc && { rpcUrl: values.rpc }) };
const blockMs = Number(values["block-ms"]);
/** Of one XLM. */
const STROOPS = 10_000_000n;

/** From when the engine is up, as it may take hours to read its blocks back, until all is. It says each time that Stellar doesn't answer. */
const SILENT_MS = 1_800_000;
let opening: ReturnType<typeof listenFor> | undefined;
const log = (event: object) => {
  opening?.heard();
  console.log(
    new Date().toISOString(),
    JSON.stringify(event, (_, v) => {
      if (typeof v === "bigint") return String(v);
      return v instanceof Uint8Array ? toBase58(v) : v;
    }),
  );
};
const onError = (e: unknown) => log({ kind: "error", why: e instanceof Error ? e.message : e });

/** What to stop, last started first. */
const parts: (() => unknown)[] = [];
let stopping = false;
async function shutDown(code: number) {
  if (stopping) return;
  stopping = true;
  // `npm start` waits for 25 seconds. A kill loses nothing, and the next start ends the engine.
  setTimeout(() => process.exit(code), 20_000).unref();
  for (const stop of parts.reverse()) await stop();
  process.exit(code);
}
// Before anything is started: a session takes a while to open.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutDown(0));

// Opening the session would end the engine of a gateway that runs already.
if (await fetch(`http://127.0.0.1:${values.port}/status`, { signal: AbortSignal.timeout(3000) }).then(() => true, (e) => e.name === "TimeoutError")) {
  throw new Error(`Something already answers on port ${values.port}`);
}
/** More prices, each made like that of Bitcoin. */
const extra = values.feed;
for (const name of extra) {
  if (!/^[A-Z0-9]+\/USD$/.test(name)) throw new Error(`Write a feed as ETH/USD, not ${name}. Its price is made from all exchanges that have it, in dollars`);
  if (FEEDS.includes(name)) throw new Error(`Every session has ${name} already`);
}
const caps = new Map(values.cap.map((given) => {
  const [, symbol, most] = /^([A-Z]+)=(\d{1,15})$/.exec(given) ?? [];
  if (!symbol || !most) throw new Error(`Write a limit as XLM=5000000, not ${given}`);
  return [symbol, BigInt(most) * TOKEN] as const;
}));
checkCaps(caps);
const takeOver = values["take-over"];
if (takeOver !== undefined && !/^\d+$/.test(takeOver)) throw new Error("Give --take-over the number from the message");
const perDay = (name: "app-fees" | "cash-outs") => {
  const given = values[name];
  if (given !== undefined && !/^[1-9]\d{0,8}$/.test(given)) throw new Error(`Give --${name} a whole number from 1`);
  return given === undefined ? undefined : Number(given);
};
const [appFees, cashOuts] = [perDay("app-fees"), perDay("cash-outs")];
const urls = values.council?.split(",").filter(Boolean) ?? [];
// Unless told otherwise, the fewest the hub takes.
const council = urls.length ? { urls, threshold: Number(values.threshold ?? leastThreshold(urls.length)) } : undefined;
if (council) checkThreshold(urls.length, council.threshold);
const keepHours = hours(values["keep-hours"]);
const dir = values.dir ?? join("data", network);
let short: ReturnType<typeof shortOf> = { low: undefined, full: false };
let listed: Record<string, string[]> = {};
let room: Room;
const lastsFor = lasting();
const isRoomNews = changes(), isEarlyNews = changes();
const checkRoom = async () => {
  const was = short;
  const { free, ...now } = await roomIn(dir);
  // One failed look does not make room.
  room = { ...now, hoursLeft: lastsFor(free), memory: now.memory ?? room?.memory };
  short = shortOf(room);
  // Written while the session runs, as apps are set up.
  listed = await readFile(join(dir, "ways-out.json"), "utf8").then((text) => {
    const now = JSON.parse(text);
    waysOut([], now);
    return now;
  }).catch((e) => {
    if (e.code !== "ENOENT") onError(e);
    return listed;
  });
  const isNews = isRoomNews(!short.low);
  if (isNews && !short.low) log({ kind: "note", why: "There is room again, so the session runs at full speed" });
  if (short.low && (isNews || short.full !== was.full)) log({ kind: "warning", why: `${short.low}, so the session ${short.full ? "takes only cash-outs" : "runs slowly"}` });
};
const saved = join(dir, "session.json");
const hasCouncil = !!council || (existsSync(saved) && !!load(saved).council);
const installing = new AbortController();
parts.push(() => installing.abort());
// A stop during it ends this program by itself.
await installUntil(installing.signal, (what) => log({ kind: "installing", what }), Math.max(neededIn(dir, !!keepHours), hasCouncil ? neededBy(network) : 0)).catch((e) => (stopping ? new Promise<never>(() => {}) : Promise.reject(e)));
if (hasCouncil) await checkForCouncil(network);
const line = openLine(join(dir, "members.json"));
/** It only feeds a page, so a full disk must not end the session over it. */
const keepSaid = () => {
  try {
    line.keep();
  } catch (e) {
    onError(e);
  }
};
const keeping = setInterval(keepSaid, 60_000);
const session = await startSession({
  dir,
  line,
  isFull: () => short.full,
  isLow: () => !!short.low,
  onEngine: () => {
    opening = listenFor(SILENT_MS, () => {
      log({ kind: "error", why: "The session was not ready, and said nothing for half an hour" });
      void shutDown(1);
    });
    return checkRoom();
  },
  stellar,
  hub: values.hub,
  port: Number(values.port) + 1,
  blockMs,
  feeds: extra,
  url: values.url ?? (network === "local" ? `http://127.0.0.1:${values.port}` : undefined),
  council,
  closing: values.closing,
  caps,
  takeOver: takeOver ? BigInt(takeOver) : undefined,
  keepHours,
  appFees: appFees === undefined ? undefined : BigInt(appFees) * STROOPS,
  cashOuts,
  holdFirst: true,
  report: log,
  onError,
  onExit: (why) => {
    log({ kind: "error", why: `The session stopped: ${why}` });
    void shutDown(1);
  },
  onClosed: (why) => {
    log({ kind: "error", why });
    void shutDown(1);
  },
});
parts.push(async () => { clearInterval(keeping); keepSaid(); }, session.stop);
const { council: signers, client } = session;
let newest = 0;
const behind = signers && signers.threshold > 1
  ? async () => {
      newest = Number((await client.getChainTip()).blockHeight);
      const at = await reachedBy(signers, line);
      return at === undefined ? undefined : newest - at;
    }
  : undefined;
const pace = startPace(session.url, blockMs, onError, undefined, behind, session.onDemand, () => session.journal.sent, session.owes);
parts.push(pace.stop);
if (room!.memory === undefined) log({ kind: "warning", why: "This system does not tell how full the engine's memory is, so the session does not slow down for it" });
// Slow blocks take a fiftieth of the room.
pace.spare(!!short.low);
const { type } = await statfs(dir);
let early: string | undefined;
const checkBlocks = async () => {
  const why = endsEarly(type, Number((await client.getChainTip()).blockHeight) - session.oldest());
  if (why && (isEarlyNews(false) || why !== early)) log({ kind: "warning", why });
  early = why;
};
await checkBlocks();
const checkingBlocks = setInterval(() => void checkBlocks().catch(onError), 600_000);
parts.push(() => clearInterval(checkingBlocks));
const checking = setInterval(() => void checkRoom().then(() => pace.spare(!!short.low)).catch(onError), 10_000);
parts.push(() => clearInterval(checking));
const { noticed, taken, going, noPrice, stop: stopAlarm } = startAlarm(log, onError);
parts.push(stopAlarm);
/** In seconds. Cash-outs go one a ledger, so a minute or two is only a queue. */
const SLOW = 300;
going(() => (session.cashOuts().seconds >= SLOW ? "Someone has waited five minutes for a cash-out" : undefined), "Nobody waits five minutes for a cash-out any more");
const refused = () => {
  const { failed, noTrustline = 0, tooLittle = 0, fullOrFrozen = 0 } = session.cashOuts();
  return failed - noTrustline - tooLittle - fullOrFrozen;
};
going(() => (refused() ? `Cash-outs that Stellar refuses, and not known to be the matter of the account they go to: ${refused()}` : undefined), "Stellar refuses no more cash-outs, but for the account they go to", refused);
const spaced = () => session.cashOuts().spaced ?? 0;
going(() => (spaced() ? `Cash-outs that wait for up to a day, as their owners have had their share of today (--cash-outs): ${spaced()}` : undefined), "No cash-out waits for its owner's share of a day any more", spaced);
going(() => (session.link().seconds >= SLOW ? "No commit has landed on Stellar for five minutes" : undefined), "Commits land on Stellar again");
const late = () => session.late(SLOW);
going(() => {
  const apps = late();
  if (apps.length) return `Apps that have waited five minutes for their commits to land on Stellar: ${apps.slice(0, 10).join(", ")}${apps.length > 10 ? ` and ${apps.length - 10} more` : ""}`;
}, "No app waits five minutes for its commits any more", undefined, () => late().join());
going(() => {
  const { failing = 0 } = session.link().results ?? {};
  return failing >= SLOW ? "No results have reached Stellar for five minutes. If somebody asks for a sign of life, the operator is closed after a day of that" : undefined;
}, "Results reach Stellar again");
going(() => {
  const { newKeys } = session.link();
  return newKeys === undefined ? undefined : `Other keys were announced on the hub to sign for this operator, and can take over from ledger ${newKeys}. If that wasn't you, announce the present ones again: https://flyby.network/docs/operator/#new-keys`;
}, "No other keys wait on the hub to sign for this operator: they took over, or the change was called off");
going(() => (session.link().read >= SLOW ? "What the session sends to Stellar was not read for five minutes, so no commit, record or cash-out goes out" : undefined), "What the session sends to Stellar is read again");
going(() => (session.link().heard >= SLOW ? "Nothing was heard from Stellar for five minutes" : undefined), "Stellar is heard again");
let clock = 0;
let isTold = false;
// Whether Stellar can be reached is told of above.
const checkingClock = setInterval(() => void clockOff(stellar.rpcUrl).then((now) => {
  if (!Number.isNaN(now)) clock = now;
  else if (!isTold) log({ kind: "warning", why: "The Stellar server doesn't tell the time, so nobody can say whether this computer's clock is right" });
  isTold ||= Number.isNaN(now);
}, () => {}), 60_000);
parts.push(() => clearInterval(checkingClock));
going(() => clockFault(clock), "This computer's clock is right again");
const posted = new Map<string, CalmSource>();
/** When the newest price of a feed landed, by the time of its block in milliseconds. */
const landed = async (name: string) => {
  const { value } = await FlybyFeed.v0_1.quote.view({ client, address: session.feeds.find((f) => f.name === name)!.engine, args: undefined });
  return value ? Number(value.at / 1_000_000n) : undefined;
};
const catching = await catchUp(() => lastTime(client), async (since) => {
  const all = await Promise.all([...posted.keys()].map(landed));
  return all.length > 0 && all.every((at) => at !== undefined && at > since);
}, onError);
parts.push(catching.stop);
let waited = false;
const tellingWait = setInterval(() => {
  const ms = catching.ms(), waits = ms > 1000 || (waited && ms > 0);
  if (waits !== waited) log(waits ? { kind: "warning", why: setBack(ms) } : { kind: "note", why: "This computer's clock is where the blocks are again, so the session takes calls" });
  waited = waits;
}, 1000);
parts.push(() => clearInterval(tellingWait));
going(() => (waited ? setBack(catching.ms()) : undefined), "The session takes calls again");
const lag = indexLag(client);
const looking = setInterval(() => void lag.look().catch(onError), 10_000);
parts.push(() => clearInterval(looking));
going(() => (lag.seconds() >= SLOW ? "The engine's index of events has stood still or been behind for five minutes, so nobody hears of new cash-outs and commits" : undefined), "The engine's index of events has caught up");
/** Prices that the operator has stopped, for as long as their names are in this file. While nobody can tell which, a start posts none. */
let off = session.feeds.map((f) => f.name);
let told = "[]";
const checkFeeds = async () => {
  const text = await readFile(join(dir, "stopped-feeds.json"), "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return "[]";
  });
  const known = session.feeds.map((f) => f.name);
  const { stopped, unknown } = stoppedIn(text, known);
  off = stopped;
  if (text === told) return;
  told = text;
  log({ kind: "note", why: stopped.length ? `Stopped by stopped-feeds.json: ${stopped.join(", ")}` : "No price is stopped" });
  if (unknown.length) log({ kind: "warning", why: `stopped-feeds.json names what is no price here, and stops nothing by it: ${unknown.join(", ")}. The prices are ${known.join(", ")}` });
};
const unclear = (e: unknown) => onError(new Error(`stopped-feeds.json can't be read, so ${off.length ? `these prices stay stopped: ${off.join(", ")}` : "it stops no price"}. ${e}`));
await checkFeeds().catch(unclear);
const checkingFeeds = setInterval(() => void checkFeeds().catch(unclear), 10_000);
parts.push(() => clearInterval(checkingFeeds));
for (const { key } of signers?.members ?? []) {
  const name = () => line.last(key)?.name ?? `${key.slice(0, 6)}…`;
  let heard = performance.now();
  going(() => {
    const now = line.report(key);
    if (now && isAtWork(now, newest, { hub: session.hub.options.contractId, operator: session.operator })) heard = performance.now();
    const last = line.last(key)?.why;
    return performance.now() > heard + SLOW * 1000 ? `Council member ${name()} ${now ? now.why ? `signs nothing new (${now.why})` : "is too far behind to sign, or watches another session" : last ? `is away, and last said: ${last}` : "is away"}, for five minutes now` : undefined;
  }, `Council member ${key.slice(0, 6)}… is at work again`);
  // By itself, as it would go unseen of one that was away before.
  going(() => {
    const said = line.last(key);
    return said?.state === "stopped" || said?.state === "stuck" ? `Council member ${name()} signs nothing new: ${said.why}` : undefined;
  }, `Council member ${key.slice(0, 6)}… signs again`);
  going(() => {
    const except = line.last(key)?.except;
    return except && `Council member ${name()} goes on with less: ${except}`;
  }, `Council member ${key.slice(0, 6)}… signs for all contracts again`);
  going(() => {
    const said = line.last(key);
    return refusedLately(said) ? `Council member ${name()} got something else than it was asked to sign: ${said!.refused!.why}` : undefined;
  }, `Council member ${key.slice(0, 6)}… was asked for nothing else that it didn't get, for five minutes now`);
}
/** Whoever a change of the council brings in has to catch up first. */
let joining: string[] = [];
const lookForJoining = () => joiningIn(dir, signers?.members.map(({ key }) => key) ?? []).then((keys) => void (joining = keys)).catch(onError);
await lookForJoining();
const lookingForJoining = setInterval(lookForJoining, 10_000);
parts.push(() => clearInterval(lookingForJoining));
const poster = { execute: session.wallet.execute, join: together(session.wallet) };
const old = (await Promise.all(session.feeds.map(async ({ name, engine }) => ((await canMark(client, engine)) ? [] : [name])))).flat();
if (old.length) log({ kind: "note", why: `This session began with an older Flyby, whose contracts can't tell apps that the exchanges disagree about ${old.join(" and ")}. Their prices go on without that. For the newer contracts, close this session and start one in a new folder` });
const post = (name: string, from: PriceSource) => {
  const feed = session.feeds.find((f) => f.name === name)!.engine;
  const source = calm(careful(unless(() => off.includes(name), from), onError));
  posted.set(name, source);
  noticed(name, source, "not posted, as it is in stopped-feeds.json, its source is silent or no sound second source agrees with it", "posted again");
  parts.push(source.stop, postPrices(poster, feed, source, pace, onError, !old.includes(name)));
  taken(name, source, () => landed(name), () => off.includes(name));
};
// Reflector is minutes old, so an honest price can be some way from it.
const FAR = 0.1;
const CHECK_MS = 60_000;
const coins = ["BTC", "XLM", ...extra.map((name) => name.split("/")[0]!)];
const markets = exchanges(coins, join(dir, "usual-prices.json"), onError, (ms) =>
  log({ kind: "note", why: `This computer's clock jumped ${ms > 0 ? "ahead" : "back"} by ${(Math.abs(ms) / 1000).toFixed(1)} seconds, so prices stopped for a moment` }));
parts.push(markets.stop);
going(() => {
  const few = coins.filter((coin) => markets.isFew(coin, FEEDS.includes(`${coin}/USD`)));
  return few.length ? `Fewer than half of the usual markets are heard for ${few.join(" and ")}, so the price is easier to push` : undefined;
}, "More than half of the markets are heard again");
/** Ours is quick, and Stellar Index, a slower average of many, has to agree. */
const agreed = (name: string, quick: PriceSource, asset: string, code: string) => {
  const [average, oracle] = [noticed(name, stellarIndex(asset)), noticed(name, reflector(code))];
  return backed(checked(checked(quick, average, 0.01), oracle, FAR), average, oracle);
};
post("BTC/USD", agreed("BTC/USD", markets.of("BTC"), "crypto:BTC", "BTC"));
post("XLM/USD", agreed("XLM/USD", markets.of("XLM"), "native", "XLM"));
for (const name of extra) {
  const coin = name.split("/")[0]!;
  post(name, checked(markets.of(coin), noticed(name, reflector(coin)), FAR));
}
const ended = session.feeds.filter(({ name }) => !posted.has(name)).map(({ name }) => name);
if (ended.length) log({ kind: "note", why: `${ended.join(" and ")} get no more prices, as no --feed asks for them, so /status leaves them out` });
const where = {
  network: stellar,
  hub: session.hub.options.contractId,
  operator: session.operator,
  tokens: session.tokens.map((t) => ({ symbol: t.symbol, stellar: t.stellar, engine: toBase58(t.engine) })),
};
let lacking = 0;
/** The hub's books hold what this operator owes. Less than that is a bug or a theft, so it must not go unseen. */
const count = async () => {
  // Those who wait for a cash-out are owed too, though their tokens are gone from the session. Read on both
  // sides, as one can be asked for or paid in between.
  const before = session.unpaid();
  const all = await readBacking(where, session.client);
  const after = session.unpaid();
  const waiting = (token: string) => [before, after].map((sums) => sums.get(token) ?? 0n).reduce((a, b) => (a < b ? a : b));
  const lacks = all
    .map((t, i) => ({ ...t, owed: t.owed + waiting(where.tokens[i]!.stellar) }))
    .filter((t) => t.held < t.owed);
  // Once can be a Stellar server that is a ledger behind.
  lacking = lacks.length ? lacking + 1 : 0;
  // Paying on would give the first to ask what belongs to the others.
  if (lacking !== 1) session.hold(lacking > 1);
  if (lacking > 1) for (const { symbol, held, owed } of lacks) log({ kind: "error", why: `The hub's books hold ${held} ${symbol} for ${owed} owed, so no cash-out is paid until that is right` });
};
void count().catch(onError);
const counting = setInterval(() => void count().catch(onError), CHECK_MS);
parts.push(() => clearInterval(counting));
const names = startNames(join(dir, "names.json"), onError);
parts.push(names.stop);
/** Names and accounts that the operator writes down while the session runs. */
const checkNames = async () => {
  const text = await readFile(join(dir, "banned-names.json"), "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return "[]";
  });
  names.ban(JSON.parse(text));
};
await checkNames().catch(onError);
const checkingNames = setInterval(() => void checkNames().catch(onError), 10_000);
parts.push(() => clearInterval(checkingNames));
const callers = new Callers();
session.journal.heard = (call, own) => callers.heard(call, own);
/** Written while the session runs, as apps are set up. One that cannot be read leaves the last list as it was. */
const checkCallers = async () => {
  callers.list(await listedIn(join(dir, "accounts")));
};
await checkCallers().catch(onError);
const checkingCallers = setInterval(() => void checkCallers().catch(onError), 10_000);
parts.push(() => clearInterval(checkingCallers));
const stopServer = await startServer({
  host: values.host,
  port: Number(values.port),
  node: session.url,
  journal: session.journal,
  oldest: session.oldest,
  packs: session.packs,
  state: session.state,
  client: session.client,
  line,
  joining: () => joining,
  pace,
  behindProxy: values["behind-proxy"],
  room: () => ({ ...room, ...(noPrice().length && { noPrice: noPrice() }) }),
  cashOuts: session.cashOuts,
  link: () => ({ ...session.link(), ...(lag.seconds() >= SLOW && { index: lag.seconds() }) }),
  isLow: () => !!short.low,
  isFull: () => short.full,
  names,
  callers,
  waysOut: () => waysOut(session.tokens.map(({ engine }) => toBase58(engine)), { ...listed, [toBase58(session.random)]: [toBase58(FlybyRandom.v0_1.open.entrypoint)] }),
  waits: catching.ms,
  onError,
  status: {
    ...where,
    // Not the one of --rpc, which may have a key in it or be out of others' reach.
    network: NETWORKS[network],
    engine: THRUPUT,
    account: session.account,
    networkHash: session.networkHash,
    council: session.council,
    port: toBase58(session.port),
    feeds: shown(session.feeds.map(({ name, engine }) => ({ name, engine: toBase58(engine) })), posted),
    tasks: toBase58(session.tasks),
    random: toBase58(session.random),
    keys: toBase58(session.keys),
    blockMs: session.onDemand ? GAP_MS : blockMs,
    ...(session.onDemand && { onDemand: true }),
    closing: session.closing,
  },
  here: 10,
  xlmLeft: session.xlmLeft,
  faucet: async (engine, account, own, tokens, xlm) => {
    // First, as it may fail, and nothing is paid twice when someone tries again.
    if (account) await newAccount(stellar, account);
    // A token pays for a megabyte of the engine's memory, which strangers must not fill.
    await fund(session.wallet, engine, BigInt(tokens ?? (own ? 200 : GIFT)) * TOKEN).catch((e) => { throw e instanceof NotTaken ? new NothingGiven("The faucet gave nothing", { cause: e }) : e; });
    // Second, so that whoever has dollars has what a call with them needs. Most apps can do without.
    const [, gave] = await Promise.all([
      session.giveDollars(engine).catch(onError),
      !!xlm && session.giveXlm(engine, BigInt(xlm) * TOKEN),
    ]);
    return gave;
  },
});
parts.push(stopServer);
opening?.done();
log({ kind: "ready", gateway: `http://${values.host}:${values.port}`, network });
