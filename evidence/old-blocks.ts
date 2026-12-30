// What a session holds on the disk and how long it takes to be back after a kill, with all its blocks and after the old ones went.
// Meanwhile players send each other money, and time each call. In the end all of it has to be there.
// Usage: FLYBY_ENGINE=<folder of our engine> node evidence/old-blocks.ts [minutes] [players] [port] [file]
// With a file it plays on after these minutes until that is there. What comes then takes half an hour and needs a quiet machine.
// With BEFORE=<folder of an older version, installed> and ENGINE_BEFORE=<folder of its engine> it begins with those, and the first kill is an update.
// With HOURS=<number> it plays on for so long after that, with a kill every other hour, and a member joins with a recent state.
// With CALM=1 there are no such kills and no member.
// KEEP_HOURS=<number> is how long blocks stay, instead of three minutes.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { engineAddress, type Flyby, friendbot, gas, NETWORKS, oldestKept, openFlyby, openHub, run, toEngine, TOKEN } from "@flyby/sdk";

const [minutes = 25, crowd = 6, port = 9870] = process.argv.slice(2, 5).map(Number);
const quiet = process.argv[5];
const { BEFORE, ENGINE_BEFORE, HOURS = "0", KEEP_HOURS = "0.05", CALM, ...env } = process.env;
const KEEP = ["--keep-hours", KEEP_HOURS];
const url = `http://127.0.0.1:${port}`;
const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "flyby-old-blocks-"));
const atMember = `${dir}-member`;
const began = Date.now();
const say = (text: string) => console.log(`${((Date.now() - began) / 60_000).toFixed(1).padStart(5)} min  ${text}`);

let before = BEFORE && { cwd: BEFORE, env: { ...env, FLYBY_ENGINE: ENGINE_BEFORE } };
let gateway: ChildProcess | undefined, member: ChildProcess | undefined;
function launch(...more: string[]) {
  gateway = spawn(process.execPath, ["gateway/src/main.ts", "--dir", dir, "--port", String(port), ...more], { cwd: root, env, ...before, stdio: ["ignore", "pipe", "pipe"] });
  for (const out of [gateway.stdout!, gateway.stderr!]) out.on("data", (text) => appendFileSync(join(dir, "gateway.log"), text));
}
/** No goodbye, as when the power goes. */
async function kill() {
  const now = gateway!;
  const gone = new Promise((done) => now.once("exit", done));
  now.kill("SIGKILL");
  for (const pid of execFileSync("pgrep", ["-f", "--", `--data-dir ${dir}/chain( |$)`], { encoding: "utf8" }).trim().split("\n")) process.kill(Number(pid), "SIGKILL");
  await gone;
}
process.once("exit", () => {
  gateway?.kill("SIGKILL");
  member?.kill("SIGKILL");
  for (const one of [dir, atMember]) rmSync(one, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));

const status = async () => (await (await fetch(`${url}/status`)).json()) as Flyby["status"] & { oldestBlock?: number };
async function open() {
  for (const end = Date.now() + 1_800_000; Date.now() < end; await sleep(50)) {
    const flyby = await openFlyby(url).catch(() => undefined);
    if (flyby) return flyby;
  }
  throw new Error("The session did not come back");
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;
const PARTS = { events: "chain/events", index: "chain/indexer", "copies of the index": "index-*", state: "chain/ramdb", signatures: "journal*", "packed blocks": "blocks" };
const sizeOf = (what: string, cwd = dir) => Number(execFileSync("sh", ["-c", `du -scB1 ${what} 2>/dev/null | tail -1 | cut -f1`], { cwd, encoding: "utf8" }));
async function look(when: string) {
  const { block, oldestBlock = 1 } = await status();
  const parts = Object.entries(PARTS).map(([name, at]) => `${name} ${mb(sizeOf(at))}`);
  if (member) parts.push(`and the member's folder ${mb(sizeOf(".", atMember))}`);
  say(`${when}: block ${block}, the oldest ${oldestBlock}, ${mb(sizeOf("."))} in all: ${parts.join(", ")}`);
}

launch();
let flyby = await open();
const token = engineAddress(flyby.status.tokens[0]!.engine);
const seeds = Array.from({ length: crowd }, () => randomBytes(32));
const addresses = seeds.map((seed) => flyby.wallet(seed).account.address);
const { transfer, getBalanceOf } = ERC20.v0_1;
const balance = async (addr: ContractAddress) => (await getBalanceOf.view({ client: flyby.client, address: token, args: { addr } })).value;
// A new session's faucet brings its own first. The first token is XLM, which it gives only if asked.
for (const address of addresses) {
  for (const end = Date.now() + 300_000; !(await balance(address)); await sleep(2000)) {
    if (Date.now() > end) throw new Error("The faucet gives nothing");
    await flyby.faucet(address, undefined, undefined, 100);
  }
}
const total = async () => (await Promise.all(addresses.map(balance))).reduce((a, b) => a + b, 0n);
// Of these nothing is left in the session's blocks later on.
const [friend, sender] = [Keypair.random().publicKey(), Keypair.random()];
for (const one of [friend, sender.publicKey()]) await friendbot(NETWORKS.local, one);
const hub = openHub(NETWORKS.local, flyby.status.hub, sender);
const { operator } = flyby.status, { stellar } = flyby.status.tokens[0]!;
const exit = (await run(flyby.wallet(seeds[0]!), FlybyToken.v0_1.exit.invocation(token, gas(), { to: toEngine(friend), amount: 3n * TOKEN }))).receipt;
const first = await balance(addresses[1]!);
(await (await hub.deposit({ from: sender.publicKey(), operator, token: stellar, player: addresses[1]!, amount: 5n * TOKEN })).signAndSend()).result.unwrap();
while ((await balance(addresses[1]!)) !== first + 5n * TOKEN) await sleep(200);
await flyby.paidOut(token, exit);
const paid = async () => (await hub.paid({ operator, token: stellar, player: addresses[0]!, to: friend })).result;
assert.equal(await paid(), 3n * TOKEN);
const had = await total();
assert(had > 0n);

let isPlaying = true;
let times: number[] = [];
const players = seeds.map(async (seed, i) => {
  while (isPlaying) {
    const now = flyby;
    const wallet = now.wallet(seed);
    while (isPlaying && now === flyby) {
      const at = performance.now();
      const to = addresses[(i + 1 + Math.floor(Math.random() * (crowd - 1))) % crowd]!;
      await run(wallet, transfer.invocation(token, gas(), { receiver: to, amount: BigInt(1 + Math.floor(Math.random() * 1000)) }), undefined, 3000)
        .then(() => times.push(performance.now() - at), () => sleep(100));
    }
  }
});
function calls(when: string) {
  const all = times.sort((a, b) => a - b);
  times = [];
  const at = (share: number) => all[Math.floor((all.length - 1) * share)]?.toFixed(0);
  say(`${when}: ${all.length} calls, the median ${at(0.5)} ms, 99 of 100 within ${at(0.99)}, the longest ${at(1)}`);
}
/** Until a player's next call has run. */
async function back(when: string, ...more: string[]) {
  await kill();
  const from = Date.now();
  launch(...more);
  flyby = await open();
  times = [];
  while (!times.length) await sleep(20);
  say(`${when}: a call ran ${((Date.now() - from) / 1000).toFixed(1)} s after the start`);
}

await look("New");
for (let i = 0; i < minutes; i += 5) {
  await sleep(Math.min(5, minutes - i) * 60_000);
  calls("Playing");
  await look("With all blocks");
}
if (quiet) {
  while (!existsSync(quiet)) await sleep(1000);
  await look("At the start of the quiet part");
}
before = undefined;
await back(BEFORE ? "Killed and updated, with all blocks" : "Killed, with all blocks");
times = [];
await sleep(60_000);
calls("Playing");
await back("Killed, and told to let old ones go", ...KEEP);
times = [];
const { block: goal } = await status();
while (((await status()).oldestBlock ?? 1) < 2) await sleep(500);
calls("While the first old blocks were packed");
while (((await status()).oldestBlock ?? 1) < goal) await sleep(1000);
calls("Until all of before were gone");
await look("Without old blocks");
await sleep(180_000);
await look("Three minutes later");
await back("Killed, without old blocks", ...KEEP);
times = [];
await sleep(60_000);
calls("Playing");

const { block: past } = await status();
await assert.rejects(
  flyby.client.getEvents({ filters: [{ addresses: [token] }], limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: exit.blockHeight } } }),
  (e) => Number(oldestKept(e)) <= past,
);
await flyby.paidOut(token, exit);
assert.equal(await paid(), 3n * TOKEN);
say("The session says that it has no word of the first cash-out any more, and Stellar still has it, once");

let checked = "";
for (let hour = 1; hour <= Number(HOURS); hour++) {
  if (hour === 2 && !CALM) {
    member = spawn(process.execPath, ["gateway/src/member-main.ts", "--session", url, "--dir", atMember, "--port", String(port + 1), "--recent", ...KEEP], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    for (const out of [member.stdout!, member.stderr!]) out.on("data", (text) => {
      checked = String(text).trim().split("\n").at(-1)!;
      appendFileSync(`${dir}/member.log`, text);
    });
    member.once("exit", (code) => {
      say(`The member stopped with ${code}: ${checked}`);
      process.exitCode = 1;
    });
  }
  if (hour % 2 === 0 && !CALM) await back("Killed", ...KEEP);
  times = [];
  await sleep(3_600_000);
  calls(`Hour ${hour}`);
  await look(`After hour ${hour}`);
  if (member) say(`The member's last word: ${checked}`);
}

const state = existsSync(join(dir, "chain/ramdb")) && await fetch(`${url}/state`);
say(state && state.ok ? `The state is one file of ${mb((await state.arrayBuffer()).byteLength)}` : "The engine has written down no state yet");
isPlaying = false;
await Promise.all(players);
// A call that was given up can still run for a moment.
await sleep(5000);
assert.equal(await total(), had);
say(`All ${had} units are there`);
const gone = new Promise((done) => gateway!.once("exit", done));
gateway!.kill("SIGINT");
await gone;
process.exit();
