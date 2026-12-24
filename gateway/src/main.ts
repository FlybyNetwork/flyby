// Runs a Flyby session and its public gateway.
// Usage: npm start -- [--network local|testnet] [--dir data/local] [--hub C...]

import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { friendbot, fund, NETWORKS, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { startPace } from "./pace.ts";
import { checked, stellarIndex } from "./index-price.ts";
import { binance, postPrices, type PriceSource } from "./prices.ts";
import { reflector } from "./reflector.ts";
import { startServer } from "./server.ts";
import { startSession } from "./session.ts";

const { values } = parseArgs({
  options: {
    network: { type: "string", default: "local" },
    dir: { type: "string" },
    hub: { type: "string" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8787" },
    "block-ms": { type: "string", default: "10" },
    "behind-proxy": { type: "boolean", default: false },
  },
});
const { network } = values;
if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
const stellar = NETWORKS[network];
/** The history only grows, and the engine stops when the disk is full. */
const LOW_GB = 10;
const blockMs = Number(values["block-ms"]);

const log = (event: object) =>
  console.log(
    new Date().toISOString(),
    JSON.stringify(event, (_, v) => {
      if (typeof v === "bigint") return String(v);
      return v instanceof Uint8Array ? toBase58(v) : v;
    }),
  );
const onError = (e: unknown) => log({ kind: "error", why: e instanceof Error ? e.message : e });

/** What to stop, last started first. */
const parts: (() => unknown)[] = [];
let stopping = false;
async function shutDown(code: number) {
  if (stopping) return;
  stopping = true;
  for (const stop of parts.reverse()) await stop();
  process.exit(code);
}
// Before anything is started: a session takes a while to open.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutDown(0));

// Opening the session would end the engine of a gateway that runs already.
if (await fetch(`http://127.0.0.1:${values.port}/status`).then(() => true, () => false)) {
  throw new Error(`Something already answers on port ${values.port}`);
}
const dir = values.dir ?? join("data", network);
const session = await startSession({
  dir,
  stellar,
  hub: values.hub,
  port: Number(values.port) + 1,
  blockMs,
  report: log,
  onError,
  onExit: (why) => {
    log({ kind: "error", why: `The engine stopped: ${why}` });
    void shutDown(1);
  },
});
parts.push(session.stop);
const freeGb = async () => {
  const { bavail, bsize } = await statfs(dir);
  return Math.floor((bavail * bsize) / 1e9);
};
const checkDisk = async () => {
  const free = await freeGb();
  if (free < LOW_GB) log({ kind: "warning", why: `Only ${free} GB of disk left` });
};
void checkDisk().catch(onError);
const checking = setInterval(() => void checkDisk().catch(onError), 600_000);
parts.push(() => clearInterval(checking));
const pace = startPace(session.url, blockMs, onError);
parts.push(pace.stop);
const post = (name: string, source: PriceSource, repeatMs?: number) => {
  const feed = session.feeds.find((f) => f.name === name)!.engine;
  parts.push(source.stop, postPrices(session.wallet, feed, source, pace, onError, repeatMs));
};
// Reflector is minutes old, so an honest price can be some way from it.
const FAR = 0.1;
const btc = checked(binance("btcusdt"), stellarIndex("crypto:BTC"), 0.01);
post("BTC/USD", checked(btc, reflector("BTC"), FAR));
// Its source speaks every five seconds, and the feed's averages want a price each second.
post("XLM/USD", checked(stellarIndex("native"), reflector("XLM"), FAR), 1000);
const stopServer = await startServer({
  host: values.host,
  port: Number(values.port),
  node: session.url,
  client: session.client,
  pace,
  behindProxy: values["behind-proxy"],
  freeGb,
  onError,
  status: {
    network: stellar,
    hub: session.hub.options.contractId,
    operator: session.operator,
    port: toBase58(session.port),
    tokens: session.tokens.map((t) => ({
      symbol: t.symbol,
      stellar: t.stellar,
      engine: toBase58(t.engine),
    })),
    feeds: session.feeds.map((f) => ({ name: f.name, engine: toBase58(f.engine) })),
    tasks: toBase58(session.tasks),
    random: toBase58(session.random),
    keys: toBase58(session.keys),
    blockMs,
  },
  faucet: async (engine, account) => {
    // First, as it may fail, and nothing is paid twice when someone tries again.
    if (account) await friendbot(stellar, account);
    await fund(session.wallet, engine, 200n * TOKEN);
    // Most apps can do without.
    await session.giveDollars(engine).catch(onError);
  },
});
parts.push(stopServer);
log({ kind: "ready", gateway: `http://${values.host}:${values.port}`, network });
