// Runs a member of a session's council, which signs only what it has checked itself.
// Usage: npm run member -- --session https://session.flyby.network --network testnet --by "Your name"
//   [--name Attic] [--where "Lyon, France"] [--rpc https://…] [--dir data/member] [--host 127.0.0.1] [--port 8790] [--ours] [--json]
// To have its key before the session starts: npm run member -- --dir data/member --key
// To sign for a change of the council that the operator sent you: npm run member -- --dir data/member --approve <line> [--yes]

import { mkdirSync, statfsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { endAfter } from "../../apps/ending.ts";
import { freeOf, importFailed, installUntil } from "./install.ts";
import { plainly } from "./plainly.ts";
import { endsEarly } from "./space.ts";

const [{ NETWORKS }, { keyIn, startMember }] = await Promise.all([import("@flyby/sdk"), import("./member.ts")]).catch((e) => {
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
    name: { type: "string" },
    by: { type: "string" },
    where: { type: "string" },
    /** The session's operator runs it, and everybody is told so. */
    ours: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    approve: { type: "string" },
    yes: { type: "boolean", default: false },
    key: { type: "boolean", default: false },
  },
});
if (values.key) {
  console.log(keyIn(values.dir));
  process.exit();
}
if (values.approve) {
  const { approve } = await import("./change.ts");
  process.exit(await approve(values.dir, values.approve, values.yes, values.rpc));
}
const { network, session, rpc, name, by, where, ours } = values;
if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
if (!session) throw new Error("Name the session to watch over with --session");
for (const text of [name, by, where]) if (text && text.length > 60) throw new Error("--name, --by and --where take up to 60 characters each");

const say = plainly((text) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), text));
const report = (event: { kind: string }) => (values.json ? console.log(new Date().toISOString(), JSON.stringify(event)) : say(event));
/** On a full disk its engine would stop in the middle of a block, and be started again and again. */
const isFull = (need: number) => {
  const free = freeOf(statfsSync(values.dir)) / 1e9;
  if (free < need) report({ kind: "full", free: free.toFixed(1), need: ROOM_GB } as { kind: string });
  return free < need;
};
const ROOM_GB = 3;
mkdirSync(values.dir, { recursive: true, mode: 0o700 });
while (isFull(ROOM_GB)) await sleep(60_000);
const member = await startMember({
  session: session.replace(/\/*$/, "/"),
  dir: values.dir,
  host: values.host,
  port: Number(values.port),
  stellar: { ...NETWORKS[network], ...(rpc && { rpcUrl: rpc }) },
  who: { name, by, where, ...(ours && { ours }) },
  install: (signal) => installUntil(signal, (what) => report({ kind: "installing", what } as { kind: string })),
  report: (event) => report(event as { kind: string }),
  onExit: (why) => {
    report({ kind: "error", why } as { kind: string });
    process.exit(1);
  },
});
report({ kind: "ready", url: member.url, key: member.key, signs: member.report().signs } as { kind: string });
const HOUR_MS = 3_600_000;
const checkFolder = () => {
  const why = endsEarly(statfsSync(values.dir).type, member.report().block, true);
  if (why) report({ kind: "ext4", why } as { kind: string });
};
checkFolder();
const checking = setInterval(checkFolder, 6 * HOUR_MS);
const EVERY_MS = 60_000;
let was = member.report().block;
const progress = setInterval(() => {
  if (isFull(ROOM_GB - 1)) {
    clearInterval(progress);
    return void member.stop().finally(() => process.exit(1));
  }
  const { state, block, signed, signs, why } = member.report();
  report({ kind: "progress", state, block, more: block - was, signed, signs, why } as { kind: string });
  was = block;
}, EVERY_MS);
endAfter(async () => {
  clearInterval(checking);
  clearInterval(progress);
  await member.stop();
  report({ kind: "stopped" });
}, "its engine may still be running, and the next start ends that");
