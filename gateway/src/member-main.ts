// Runs a member of a session's council, which signs only what it has checked itself.
// Usage: npm run member -- --session https://session.flyby.network --network testnet --by "Your name"
//   [--name Attic] [--where "Lyon, France"] [--rpc https://…] [--dir data/member] [--host 127.0.0.1] [--port 8790] [--ours] [--json]
//   [--keep-hours 72] [--recent]
// With --recent it begins at the newest state that the session gives, and takes all before that on trust.
// To have its key before the session starts: npm run member -- --dir data/member --key
//   In a folder that watches a session already it needs --session too, and gives the key only for that one
// To see what it was asked and didn't sign, with the operator's signatures: npm run member -- --dir data/member --refused
// To sign for a change of the council that the operator sent you: npm run member -- --dir data/member --approve <line> [--yes]

import { existsSync, mkdirSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { endAfter } from "../../apps/ending.ts";
import { freeOf, importFailed, installUntil } from "./install.ts";
import { LAST_PORT, once, whole } from "./options.ts";
import { plainly } from "./plainly.ts";
import { hours } from "./text.ts";

const [{ NETWORKS }, { addressIn, keyIn, startMember, unsignedIn }, { checkForCouncil, neededBy }, { endsEarly }] = await Promise.all([import("@flyby/sdk"), import("./member.ts"), import("./node.ts"), import("./space.ts")]).catch((e) => {
  const why = importFailed(e);
  if (why === e) throw e;
  console.error((why as Error).message);
  process.exit(1);
});

const { values, tokens } = parseArgs({
  tokens: true,
  options: {
    session: { type: "string" },
    network: { type: "string", default: "local" },
    /** A Stellar server of its own choice, or it would see what the operator sees. */
    rpc: { type: "string" },
    dir: { type: "string" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8790" },
    "keep-hours": { type: "string" },
    recent: { type: "boolean" },
    name: { type: "string" },
    by: { type: "string" },
    where: { type: "string" },
    /** The session's operator runs it, and everybody is told so. */
    ours: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    approve: { type: "string" },
    yes: { type: "boolean", default: false },
    key: { type: "boolean", default: false },
    refused: { type: "boolean", default: false },
  },
});
once(tokens, []);
const hasKey = (dir: string) => existsSync(join(dir, "key.json"));
const [usual, before] = ["data/member", join(import.meta.dirname, "../data/member")];
const dir = values.dir ?? (!hasKey(usual) && hasKey(before) ? before : usual);
if (dir === before) console.error(`This member's folder is ${before}, from an older version`);
if (values.key) {
  try {
    console.log(await keyIn(dir, values.session?.replace(/\/*$/, "/")));
    process.exit();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
if (values.refused) {
  for (const one of unsignedIn(dir)) console.log(JSON.stringify(one));
  process.exit();
}
if (values.approve) {
  const { approve } = await import("./change.ts");
  process.exit(await approve(dir, values.approve, values.yes, values.rpc));
}
const { network, rpc, name, by, where, ours } = values;
if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
const session = values.session ?? addressIn(dir);
if (!session) throw new Error("Name the session to watch over with --session, or with SESSION= in front of sh for live/member.sh");
if (rpc && (new URL(rpc).username || new URL(rpc).password)) throw new Error("--rpc takes no name or password in the address, as errors would repeat them");
for (const text of [name, by, where]) if (text && text.length > 60) throw new Error("--name, --by and --where take up to 60 characters each");

const say = plainly((text) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), text));
const report = (event: { kind: string }) => (values.json ? console.log(new Date().toISOString(), JSON.stringify(event)) : say(event));
/** On a full disk its engine would stop in the middle of a block. Under 2 GB a session beside it takes only cash-outs, which members still have to sign. */
const isFull = (need: number) => {
  const free = freeOf(statfsSync(dir)) / 1e9;
  if (free < need) report({ kind: "full", free: free.toFixed(1), need: ROOM_GB } as { kind: string });
  return free < need && `Its disk is nearly full, with ${free.toFixed(1)} GB free, so it's off until there is room`;
};
const [ROOM_GB, LEAST_GB] = [1.5, 1];
const EVERY_MS = 60_000;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const stopped = (why: unknown) => {
  report({ kind: "error", why: String(why) } as { kind: string });
  process.exit(1);
};
/** Once there is room. */
const open = async () => {
  while (isFull(ROOM_GB)) await sleep(EVERY_MS);
  return startMember({
    session: session.replace(/\/*$/, "/"),
    dir,
    host: values.host,
    port: whole("port", values.port, LAST_PORT),
    keepHours: hours(values["keep-hours"]),
    recent: values.recent,
    stellar: { ...NETWORKS[network], ...(rpc && { rpcUrl: rpc }) },
    who: { name, by, where, ...(ours && { ours }) },
    install: async (signal, least) => {
      await installUntil(signal, (what) => report({ kind: "installing", what } as { kind: string }), Math.max(least, neededBy(network)));
      await checkForCouncil(network);
    },
    report: (event) => report(event as { kind: string }),
    onExit: stopped,
  });
};
let member = await open();
report({ kind: "ready", url: member.url, key: member.key, signs: member.report().signs } as { kind: string });
const HOUR_MS = 3_600_000;
/** Its stop, until it runs again. */
let closing: Promise<void> | undefined;
const checkFolder = () => {
  if (closing) return;
  const why = endsEarly(statfsSync(dir).type, member.blocks, { letsGo: !!values["keep-hours"] });
  if (why) report({ kind: "ext4", why } as { kind: string });
};
checkFolder();
const checking = setInterval(checkFolder, 6 * HOUR_MS);
let was = member.report().block;
const progress = setInterval(async () => {
  if (closing) return;
  // One that found something wrong runs nothing more, and has to go on saying what.
  const full = member.state !== "stopped" && isFull(LEAST_GB);
  if (full) {
    closing = member.stop(full);
    await closing.then(async () => (member = await open())).catch(stopped);
    closing = undefined;
  }
  const { state, block, signed, signs, why } = member.report();
  report({ kind: "progress", state, block, more: block < was ? block : block - was, signed, signs, why } as { kind: string });
  was = block;
}, EVERY_MS);
endAfter(async () => {
  clearInterval(checking);
  clearInterval(progress);
  await (closing ?? member.stop());
  report({ kind: "stopped" });
}, "its engine may still be running, and the next start ends that");
