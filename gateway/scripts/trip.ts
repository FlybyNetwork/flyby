// Times a call, its receipt and its event straight at the engine and through the gateway, in turns.
// Usage: node scripts/trip.ts [calls] [another gateway folder, to compare]...
// Each gateway is a program of its own in front of one engine, so what else the machine does slows all alike.
// FLYBY_ENGINE is the folder of another build of the engine. A gateway from before those must not be compared on one.
// All of it lives in TMPDIR, which has to be on the disk that a session would use, as each call waits for that.

import { type ChildProcess, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, createWalletClient, Ed25519Signer, toBase58, toHex0x } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type Client, connect, deploy, gas, NETWORKS, openWallet, TOKEN, type Wallet } from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";
import { engine, startNode } from "../src/node.ts";

const BLOCK_MS = 10;
const IDLE_MS = 3000;

if (process.send) {
  const [folder, node, file, port, onDemand] = process.argv.slice(2) as [string, string, string, string, string];
  const { Journal } = await import(join(folder, "src/journal.ts")) as typeof import("../src/journal.ts");
  const { startPace } = await import(join(folder, "src/pace.ts")) as typeof import("../src/pace.ts");
  const { startServer } = await import(join(folder, "src/server.ts")) as typeof import("../src/server.ts");
  // One from before it does not have it.
  const { Callers } = await import(join(folder, "src/callers.ts")).catch(() => ({ Callers: Object })) as typeof import("../src/callers.ts");
  const journal = new Journal(file, node), callers = new Callers();
  journal.heard = (call, own) => callers.heard(call, own);
  await startServer({
    host: "127.0.0.1",
    port: Number(port),
    node,
    journal,
    oldest: () => 1,
    packs: { blocks: async () => [], oldest: async () => undefined }, state: async () => undefined,
    client: await connect(node, { fetch: journal.fetch }),
    pace: startPace(node, BLOCK_MS, console.error, undefined, undefined, onDemand === "true", () => journal.sent),
    behindProxy: true,
    onError: console.error,
    status: { network: NETWORKS.local, hub: "", operator: 0, account: "", port: "", tokens: [], feeds: [], tasks: "", random: "", keys: "", blockMs: BLOCK_MS },
    room: () => ({ freeGb: 42, memory: 0.1 }),
    cashOuts: () => ({ waiting: 0, seconds: 0, failed: 0 }),
    link: () => ({ waiting: 0, seconds: 0, refused: 0, heard: 1 }),
    isLow: () => false,
    isFull: () => false, waits: () => 0,
    waysOut: () => new Map(),
    names: { of: () => ({}), set: async () => "", ban: () => {}, stop: async () => {} },
    callers,
    faucet: async () => {},
    xlmLeft: async () => 0,
  });
  process.on("message", () => process.send!(process.cpuUsage()));
  process.send("ready");
  await new Promise(() => {});
}

const calls = Number(process.argv[2] ?? 100);
const folders = [join(import.meta.dirname, ".."), ...process.argv.slice(3).map((folder) => resolve(folder))];

/** Asks as a stranger, whose limits are checked. */
async function ask(url: string, method: string, params: object) {
  const answer = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "1.1.1.1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const { result, error } = await answer.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}

/** A call that is signed and not sent. */
async function signed(client: Client, { account }: Wallet, feed: ContractAddress, price: bigint) {
  let call: Uint8Array | undefined;
  const onSigned = ({ signedTransaction }: { signedTransaction: Uint8Array }) => {
    call = signedTransaction;
    throw new Error("Not now");
  };
  const invocation = FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: 0n, until: 2n ** 64n - 1n });
  await createWalletClient({ client, account, onSigned }).executeAndWait({ invocation, gasLimit: gas(), expiryBlocks: 300n }).catch(() => {});
  if (!call) throw new Error("The call was not signed");
  return { signedTransaction: toHex0x(call) };
}

async function until<T>(look: () => Promise<T | undefined | null | false>): Promise<T> {
  for (const end = performance.now() + 5000; performance.now() < end; await sleep(1)) {
    const found = await look();
    if (found) return found;
  }
  throw new Error("Nothing came of a call in 5 seconds");
}

async function follow(url: string, feed: ContractAddress, told: (hash: string) => void) {
  const { body } = await fetch(`${url}/events?contract=${toBase58(feed)}`);
  let text = "";
  for await (const part of body!.pipeThrough(new TextDecoderStream())) {
    const events = (text + part).split("\n\n");
    text = events.pop()!;
    for (const event of events) if (event.startsWith("data: ")) for (const { tx } of JSON.parse(event.slice(6))) told(tx);
  }
}

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9614, blockMs: BLOCK_MS });
console.log(await engine());
const gateways: ChildProcess[] = [];
try {
  const client = await connect(node.url);
  const operator = openWallet(client, key);
  const feed = await deploy(operator, engineCode("flyby_feed"), 10n * TOKEN, (at) =>
    FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: operator.account.address }),
  );
  const urls = folders.map((_, i) => `http://127.0.0.1:${9615 + i}`);
  for (const [i, folder] of folders.entries()) {
    const gateway = fork(import.meta.filename, [folder, node.url, join(dir, `journal-${i}.db`), String(9615 + i), String(node.onDemand)], { execArgv: ["--disable-warning=ExperimentalWarning"] });
    gateways.push(gateway);
    await once(gateway, "message");
  }
  /** What percentage of a processor each gateway takes. */
  const load = async () => {
    const used = () => Promise.all(gateways.map(async (gateway) => {
      gateway.send("cpu");
      const [{ user, system }] = await once(gateway, "message");
      return (user + system) / 1000;
    }));
    const before = await used();
    await sleep(IDLE_MS);
    return (await used()).map((ms, i) => (100 * (ms - before[i]!)) / IDLE_MS);
  };
  const alone = await load();

  /** When each gateway told of each call's event. */
  const heard = urls.map(() => new Map<string, number>());
  for (const [i, url] of urls.entries()) follow(url, feed, (hash) => heard[i]!.set(hash, performance.now())).catch(() => {});
  await sleep(300);
  const followed = await load();

  const names = ["engine", "gateway", ...folders.slice(1)];
  const times = names.map(() => ({ taken: [] as number[], call: [] as number[], receipt: [] as number[], stream: [] as number[] }));
  let price = 0n;
  const send = async (url: string) => {
    const call = await signed(client, operator, feed, ++price);
    // At any moment of a block.
    await sleep(Math.random() * 2 * BLOCK_MS);
    const from = performance.now();
    const { transactionHash, receipt } = await ask(url, "sendTransaction", call);
    return { transactionHash, receipt, from, took: performance.now() - from };
  };
  for (let n = 0; n < calls; n++) {
    for (const [way, { taken, call, receipt, stream }] of times.entries()) {
      if (!way) {
        const { transactionHash, from, took } = await send(node.url);
        taken.push(took);
        const blockHeight = String((await client.getChainTip()).blockHeight);
        const filters = [{ addresses: [toBase58(feed)] }];
        const past = () => performance.now() - from;
        await Promise.all([
          until(async () => (await ask(node.url, "getTransactionStatus", { transactionHash })).status === "committed").then(() => call.push(past())),
          until(() => ask(node.url, "getTransactionReceipt", { transactionHash })).then(() => receipt.push(past())),
          until(async () => {
            const { events } = await ask(node.url, "getEvents", { filters, limit: 50, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight } } });
            return events.some((e: { transactionHash: string }) => e.transactionHash === transactionHash);
          }).then(() => stream.push(past())),
        ]);
        continue;
      }
      const url = `${urls[way - 1]}/rpc`;
      const told = ({ transactionHash, from }: Awaited<ReturnType<typeof send>>) =>
        until(async () => heard[way - 1]!.get(transactionHash)).then((at) => stream.push(at - from));
      const plain = await send(url);
      taken.push(plain.took);
      while ((await ask(url, "getTransactionStatus", { transactionHash: plain.transactionHash })).status !== "committed");
      call.push(performance.now() - plain.from);
      await told(plain);
      const whole = await send(`${url}?receipt`);
      // One that took too long comes back without it, and is asked about as a page does.
      if (!whole.receipt) await until(() => ask(url, "getTransactionReceipt", { transactionHash: whole.transactionHash }));
      receipt.push(performance.now() - whole.from);
      await told(whole);
    }
  }
  const at = (list: number[], q: number) => list.sort((a, b) => a - b)[Math.floor(q * (list.length - 1))]!.toFixed(1).padStart(6);
  console.log(`median and 90% in ms, of ${calls} rounds`);
  for (const [i, name] of names.entries()) {
    const line = Object.entries(times[i]!).map(([what, list]) => `${what} ${at(list, 0.5)} ${at(list, 0.9)}`).join("   ");
    const cpu = i ? `   processor ${alone[i - 1]!.toFixed(1)}% idle, ${followed[i - 1]!.toFixed(1)}% followed` : "";
    console.log(`${line}${cpu}   ${name}`);
  }
} finally {
  for (const gateway of gateways) gateway.kill();
  await node.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit();
