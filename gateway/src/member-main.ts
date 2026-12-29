// Runs a member of a session's council, which signs only what it has checked itself.
// Usage: npm run member -- --session http://127.0.0.1:8787 [--network local|testnet]
//   [--rpc https://…] [--dir data/member] [--host 127.0.0.1] [--port 8790] [--keep-hours 12] [--recent]
// With --recent it begins at the newest state that the session gives, and takes all before that on trust.

import { parseArgs } from "node:util";
import { endAfter } from "../../apps/ending.ts";
import { importFailed, installUntil } from "./install.ts";
import { hours } from "./text.ts";

const [{ NETWORKS }, { startMember }] = await Promise.all([import("@flyby/sdk"), import("./member.ts")]).catch((e) => {
  const why = importFailed(e);
  if (why === e) throw e;
  console.error((why as Error).message);
  process.exit(1);
});

const { values } = parseArgs({
  options: {
    session: { type: "string" },
    network: { type: "string", default: "local" },
    /** A Stellar server of its own choice, or it would see what the operator sees. */
    rpc: { type: "string" },
    dir: { type: "string", default: "data/member" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8790" },
    "keep-hours": { type: "string" },
    recent: { type: "boolean" },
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
  keepHours: hours(values["keep-hours"]),
  recent: values.recent,
  stellar: { ...NETWORKS[network], ...(rpc && { rpcUrl: rpc }) },
  install: (signal) => installUntil(signal, (what) => report({ kind: "installing", what })),
  report,
  onExit: (why) => {
    report({ kind: "error", why });
    process.exit(1);
  },
});
report({ kind: "ready", url: member.url, key: member.key });
endAfter(async () => {
  await member.stop();
  report({ kind: "stopped" });
}, "its engine may still be running, and the next start ends that");
