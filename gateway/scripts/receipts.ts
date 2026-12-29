// Whether a withdrawal that ran can lose its receipt in a crash, so that a page would call it unsent: withdraws, kills the gateway and its
// engine hard some time after the block, starts them again, and compares the receipts with the balances.
// It can't show a power cut: what the system had not written to the disk yet outlives a kill.
// FLYBY_ENGINE=<folder> node gateway/scripts/receipts.ts [--rounds 10] [--port 9787]

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { blocksIn, engineAddress, friendbot, gas, NETWORKS, openFlyby, openWallet, toEngine } from "@flyby/sdk";
import { FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { blockHeight, Ed25519Signer, toBase58 } from "@thruputchain/client";

const { values } = parseArgs({ options: { rounds: { type: "string", default: "10" }, port: { type: "string", default: "9787" } } });
const url = `http://127.0.0.1:${values.port}`;
const dir = mkdtempSync(join(tmpdir(), "flyby-receipts-"));
const SUM = 100n;
/** So long after its block the last withdrawal of a round is followed by the kill. */
const AFTER_MS = [0, 5, 30, 150, 500, 1500, 4000, 9000, 18_000, 30_000];

interface Sent { hash: Uint8Array; by: number; until: bigint; signed: number; answered?: number; block?: bigint }

let gateway: ChildProcess | undefined, starts = 0;
async function start() {
  const log = join(dir, `gateway-${++starts}.log`), out = openSync(log, "a");
  const child = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts"), "--network", "local", "--dir", join(dir, "session"), "--port", values.port], { stdio: ["ignore", out, out] });
  gateway = child;
  for (const end = Date.now() + 600_000; !readFileSync(log, "utf8").includes('"kind":"ready"'); await sleep(50)) {
    if (child.exitCode !== null || Date.now() > end) throw new Error(`The gateway did not start: ${log}`);
  }
}
/** A program and all that it started. */
function family(pid: number): number[] {
  let children: number[] = [];
  try {
    children = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {}
  return [pid, ...children.flatMap(family)];
}
/** All at once, by the pids of what this script started. */
async function kill() {
  if (!gateway || gateway.exitCode !== null || gateway.signalCode !== null) return;
  const pids = family(gateway.pid!), gone = new Promise((done) => gateway!.once("exit", done));
  execFileSync("kill", ["-9", ...pids.map(String)]);
  await gone;
  for (const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } }; pids.some(alive); ) await sleep(20);
  return pids.length;
}

const engine = execFileSync(process.env.FLYBY_ENGINE ? join(process.env.FLYBY_ENGINE, "thruput") : join(import.meta.dirname, "../../.tools/bin/thruput"), ["--version"], { encoding: "utf8" }).trim();
console.log(`engine: ${engine}\ndata: ${dir}`);
let isBad = false;
try {
  await start();
  const seeds = Array.from({ length: 4 }, () => randomBytes(32));
  let flyby = await openFlyby(url);
  const token = engineAddress(flyby.status.tokens[0]!.engine), payee = Keypair.random().publicKey();
  await friendbot(NETWORKS.local, payee);
  const players = seeds.map((seed) => flyby.wallet(seed).account.address);
  for (const player of players) await flyby.faucet(player, undefined, undefined, 10);
  const balances = async () => Promise.all(players.map(async (player) => (await flyby.balance(token, player))));
  for (const end = Date.now() + 120_000; (await balances()).some((sum) => !sum); await sleep(500)) if (Date.now() > end) throw new Error("No test XLM came");
  const first = await balances(), all: Sent[] = [];

  /** One withdrawal, as the panel makes it. */
  async function withdraw(by: number) {
    const { client, status } = flyby, wallet = openWallet(client, Ed25519Signer.fromSeed(seeds[by]!), status.blockMs);
    const until = (await client.getChainTip()).blockHeight + blocksIn(300n, status.blockMs);
    let sent: Sent | undefined;
    const { receipt } = await wallet.executeAndWait({ invocation: FlybyToken.v0_1.exit.invocation(token, gas(), { to: toEngine(payee), amount: SUM }), gasLimit: gas(200_000_000n), blockExpiryHeight: blockHeight(until) } as never, {
      timeoutMs: 20_000,
      onSigned: (hash) => void all.push((sent = { hash, by, until, signed: Date.now() })),
    });
    Object.assign(sent!, { answered: Date.now(), block: receipt.blockHeight });
    return sent!;
  }

  for (let round = 0; round < Number(values.rounds); round++) {
    const from = all.length, after = AFTER_MS[round % AFTER_MS.length]!;
    // The others go on until the kill, so that some calls are cut off at every point.
    let isOn = true;
    const others = [1, 2, 3].map(async (by) => { while (isOn) await withdraw(by).catch(() => sleep(20)); });
    await sleep(1000);
    const last = await withdraw(0);
    await sleep(after);
    const tip = (await flyby.client.getChainTip()).blockHeight, killed = Date.now();
    const programs = await kill();
    isOn = false;
    await Promise.all(others);
    await start();
    flyby = await openFlyby(url);
    const { client } = flyby, mine = all.slice(from), up = Date.now();
    const filters = [{ addresses: [token] }], anchor = { kind: "atHeight", blockHeight: blockHeight(1n) } as const;
    const tipAfter = (await client.getChainTip()).blockHeight;
    /** Those that a look called over without a receipt, as the page would. */
    const over = new Set<Sent>(), found = new Set<Sent>();
    for (const end = Date.now() + 240_000; ; await sleep(100)) {
      const { latestIndexedBlockHeight: seen } = await client.getEvents({ filters, limit: 1, start: { order: "ascending", anchor } });
      await Promise.all(mine.filter((one) => !found.has(one)).map(async (one) => {
        const receipt = await client.getTransactionReceipt({ transactionHash: one.hash as never });
        if (receipt) found.add(one);
        else if (seen > one.until) over.add(one);
      }));
      if (mine.every((one) => found.has(one) || over.has(one))) break;
      if (Date.now() > end) throw new Error("The index does not get past the last block of the calls");
    }
    // Every withdrawal that ran took the same sum, so what is missing says how many did.
    const now = await balances(), ran = players.map((_, by) => (first[by]! - now[by]!) / SUM);
    const receipts = await Promise.all(players.map(async (_, by) => (await Promise.all(all.filter((one) => one.by === by)
      .map((one) => client.getTransactionReceipt({ transactionHash: one.hash as never })))).filter((receipt) => receipt?.execution && "result" in receipt.execution && receipt.execution.result === "return").length));
    const lost = players.map((_, by) => Number(ran[by]) - receipts[by]!), late = [...over].filter((one) => found.has(one));
    const undone = mine.filter((one) => one.answered && !found.has(one));
    if (lost.some(Boolean) || late.length) isBad = true;
    console.log(`round ${round + 1}: killed ${programs} programs ${killed - last.answered!} ms after the answer for block ${last.block}, newest block ${tip} before and ${tipAfter} after, up again after ${up - killed} ms`);
    console.log(`  this round: ${mine.length} signed, ${mine.filter((one) => one.answered).length} answered, ${found.size} with a receipt after, ${over.size} called unsent, ${undone.length} answered but gone after`);
    console.log(`  the last one: receipt ${found.has(last) ? "there" : "GONE"}. Withdrawals that ran, by balance: ${ran}. By receipt: ${receipts}${lost.some(Boolean) ? "  <<< THEY DIFFER" : ""}${late.length ? `  <<< ${late.length} CALLED UNSENT TOO EARLY` : ""}`);
    for (const one of mine.slice(-6)) {
      console.log(`    ${toBase58(one.hash)} signed ${one.signed - killed} ms, ${one.answered ? `answered ${one.answered - killed} ms, block ${one.block}` : "no answer"}, after: ${found.has(one) ? "receipt" : "none"}`);
    }
  }
  console.log(isBad ? "BAD: a page could call one unsent that went out" : "GOOD: receipts and balances agree in every round, and none was called unsent that went out");
} finally {
  await kill();
}
process.exit(isBad ? 1 : 0);
