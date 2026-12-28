// Runs a session's blocks again and compares what reached Stellar with them. It ends with 0 if all is
// right, with 20 if something differs, and with 21 if it couldn't be checked.
// Without --to it goes on with each new block. Stopped with Ctrl-C, it goes on from there the next time.
// Usage: npm run witness -- --session https://… [--to 5000] [--network testnet|local]
//   [--rpc https://…] [--dir data/witness] [--port 8770]

import { parseArgs } from "node:util";
import { installUntil } from "./install.ts";
import { type Compared, ENDS, verdict, words } from "./verdict.ts";

const say = (text: string) => console.log(`${new Date().toISOString()}  ${text}`);
let compared: Compared | undefined;
function end(why?: unknown): never {
  const { code, text } = verdict(compared, why);
  say(text);
  process.exit(code);
}
process.on("uncaughtException", end);
for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (stop.signal.aborted) return;
    say("Stopping");
    stop.abort();
    setTimeout(() => {
      say("Its engine may still be running, and the next start ends that");
      process.exit(ENDS.unchecked);
    }, 40_000).unref();
  });
}

try {
  const { values: { network, session, rpc, to, dir, port } } = parseArgs({
    options: {
      session: { type: "string" },
      to: { type: "string" },
      network: { type: "string", default: "testnet" },
      /** A Stellar server of its own choice, or it would see what the operator sees. */
      rpc: { type: "string" },
      dir: { type: "string", default: "data/witness" },
      port: { type: "string", default: "8770" },
    },
  });
  if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
  if (!session) throw new Error("Name the session with --session");
  // Here, so that without `npm install` it ends as it says above.
  const [{ NETWORKS }, { witness }, { startMember }] = await Promise.all([import("@flyby/sdk"), import("./witness.ts"), import("./member.ts")]);
  await witness({
    session: session.replace(/\/*$/, "/"),
    dir,
    port: Number(port),
    stellar: { ...NETWORKS[network], ...(rpc && { rpcUrl: rpc }) },
    upTo: to === undefined ? undefined : Number(to),
    say,
    onCompared: (now) => (compared = now),
  }, stop.signal, (options) => startMember({ ...options, install: (signal) => installUntil(signal, say) }));
} catch (e) {
  if ((e as { code?: string }).code === "ERR_MODULE_NOT_FOUND") end("Its packages are missing. Run `npm ci` in the root folder first");
  end(/EADDRINUSE|^Port \d+ is taken/.test(words(e)) ? `${words(e)}. Name another one with --port, whose next one is free too` : e);
}
end();
