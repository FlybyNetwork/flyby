// Runs a session's blocks again and compares what reached Stellar with them. It ends with 0 if all is
// right, with 1 if something differs, and with 2 if it couldn't be checked.
// Without --to it goes on with each new block. Stopped with Ctrl-C, it goes on from there the next time.
// Usage: npm run witness -- --session https://… [--to 100000] [--network testnet|local]
//   [--rpc https://…] [--dir data/witness] [--port 8792]

import { parseArgs } from "node:util";
import { NETWORKS } from "@flyby/sdk";
import { Differs, witness } from "./witness.ts";

const { values } = parseArgs({
  options: {
    session: { type: "string" },
    to: { type: "string" },
    network: { type: "string", default: "testnet" },
    /** A Stellar server of its own choice, or it would see what the operator sees. */
    rpc: { type: "string" },
    dir: { type: "string", default: "data/witness" },
    port: { type: "string", default: "8792" },
  },
});
const { network, session, rpc, to, dir, port } = values;
const say = (text: string) => console.log(`${new Date().toISOString()}  ${text}`);
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stop.abort());

try {
  if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
  if (!session) throw new Error("Name the session with --session");
  await witness({
    session: session.replace(/\/*$/, "/"),
    dir,
    port: Number(port),
    stellar: { ...NETWORKS[network], ...(rpc && { rpcUrl: rpc }) },
    upTo: to === undefined ? undefined : Number(to),
    say,
  }, stop.signal);
  say(stop.signal.aborted ? "Stopped" : "Later blocks weren't checked");
  process.exit(0);
} catch (e) {
  if (e instanceof Differs) {
    say(`DIFFERS: ${e.message}`);
    process.exit(1);
  }
  say(`COULDN'T CHECK: ${e instanceof Error ? e.message : e}`);
  process.exit(2);
}
