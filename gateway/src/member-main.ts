// Runs a member of a session's council, which signs only what it has checked itself.
// Usage: npm run member -- --session http://127.0.0.1:8787 [--network local|testnet]
//   [--rpc https://…] [--dir data/member] [--host 127.0.0.1] [--port 8790]

import { parseArgs } from "node:util";
import { NETWORKS } from "@flyby/sdk";
import { startMember } from "./member.ts";

const { values } = parseArgs({
  options: {
    session: { type: "string" },
    network: { type: "string", default: "local" },
    /** A Stellar server of its own choice, or it would see what the operator sees. */
    rpc: { type: "string" },
    dir: { type: "string", default: "data/member" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8790" },
  },
});
const { network, session, rpc } = values;
if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
if (!session) throw new Error("Name the session to watch over with --session");

const report = (event: object) => console.log(new Date().toISOString(), JSON.stringify(event));
const member = await startMember({
  session: session.replace(/\/*$/, "/"),
  dir: values.dir,
  host: values.host,
  port: Number(values.port),
  stellar: { ...NETWORKS[network], ...(rpc && { rpcUrl: rpc }) },
  report,
  onExit: (why) => {
    report({ kind: "error", why });
    process.exit(1);
  },
});
report({ kind: "ready", url: member.url, key: member.key });
// npm passes on a Ctrl-C that the terminal has sent already, and the second must not cut the stop short.
let ending: Promise<never> | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void (ending ??= member.stop().then(() => process.exit(0))));
}
