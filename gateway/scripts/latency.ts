// Times signed calls (sign, send, confirmed) and timed tasks against a real node.
// Usage: node scripts/latency.ts [blockMs] [taps] [players] [programs]
// Players all tap at once, each on a record of their own. One program signs only some 400 calls a second,
// so many players need more of them.

import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, fixedBytes, toBase58 } from "@thruputchain/client";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { connect, deploy, engineAddress, fund, gas, NETWORKS, openRpc, openWallet, randomProver, run, TOKEN } from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";
import { engine, startNode } from "../src/node.ts";
import { startServices } from "../src/services.ts";

interface Part {
  url: string;
  counter: string;
  taps: number;
  players: { seed: string; delegation: string }[];
}
async function play({ url, counter, taps, players }: Part) {
  const client = await connect(url);
  const times: number[] = [];
  await Promise.all(players.map(async ({ seed, delegation }) => {
    const wallet = openWallet(client, Ed25519Signer.fromSeed(Buffer.from(seed, "hex")));
    for (let i = 0; i < taps; i++) {
      const from = performance.now();
      await run(wallet, Counter.v0_1.increment.invocation(engineAddress(counter), gas(), { delegation: BigInt(delegation) }));
      times.push(performance.now() - from);
    }
  }));
  return times;
}
if (process.send) {
  process.on("message", async (part: Part) => process.send!(await play(part), () => process.exit()));
  process.send("ready");
  await new Promise(() => {});
}

const blockMs = Number(process.argv[2] ?? 10);
const taps = Number(process.argv[3] ?? 200);
const crowd = Number(process.argv[4] ?? 1);
const programs = Number(process.argv[5] ?? 1);
const home = { case: "Contract", value: [fixedBytes(new Uint8Array(32).fill(7), 32)] } as const;

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const operatorKey = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(operatorKey.publicKey.ed25519), port: 9612, blockMs });
console.log(await engine());
try {
  const client = await connect(node.url);
  const operator = openWallet(client, operatorKey);
  const me = operator.account.address;
  const port = await deploy(operator, engineCode("flyby_port"), 100n * TOKEN, (at) =>
    FlybyPort.v0_1.initialize.invocation(at, gas(), { operator: me }),
  );
  const tasks = await deploy(operator, engineCode("flyby_tasks"), 100n * TOKEN);
  const { key, prove } = randomProver(randomBytes(32));
  const drawn = await key;
  const random = await deploy(operator, engineCode("flyby_random"), 100n * TOKEN, (at) =>
    FlybyRandom.v0_1.initialize.invocation(at, gas(), { key: drawn, stellar: { network: drawn, keys: [] } }),
  );
  const counter = await deploy(operator, engineCode("flyby_counter"), 100n * TOKEN, (at) =>
    Counter.v0_1.initialize.invocation(at, gas(), {
      config: { port, home, tasks, random },
    }),
  );

  const players: { wallet: ReturnType<typeof openWallet>; seed: string; delegation: bigint }[] = [];
  for (let i = 1n; i <= crowd; i++) {
    const seed = randomBytes(32);
    const wallet = openWallet(client, Ed25519Signer.fromSeed(seed));
    await fund(operator, wallet.account.address, 10n * TOKEN);
    await run(
      operator,
      FlybyPort.v0_1.receive.invocation(port, gas(), {
        arrival: i,
        engineApp: counter,
        app: home,
        key: new Uint8Array(new BigUint64Array([i]).buffer),
        state: new Uint8Array(8),
        data: wallet.account.address,
      }),
    );
    players.push({ wallet, seed: seed.toString("hex"), delegation: i });
  }
  const { wallet: player } = players[0]!;

  const parts = Array.from({ length: programs }, (_, n): Part => ({
    url: node.url, counter: toBase58(counter), taps,
    players: players.filter((_, i) => i % programs === n).map(({ seed, delegation }) => ({ seed, delegation: String(delegation) })),
  }));
  const others = programs > 1 ? parts.map(() => fork(import.meta.filename)) : [];
  await Promise.all(others.map((other) => once(other, "message")));
  const start = (await client.getChainTip()).blockHeight;
  const began = performance.now();
  const times = others.length
    ? (await Promise.all(others.map((other, n) => (other.send(parts[n]!), once(other, "message"))))).flatMap(([times]) => times as number[])
    : await play(parts[0]!);
  const seconds = (performance.now() - began) / 1000;
  const rate = Number((await client.getChainTip()).blockHeight - start) / seconds;
  const countOf = async (delegation: bigint): Promise<bigint> => {
    try {
      return (await Counter.v0_1.count.view({ client, address: counter, args: { delegation } })).value;
    } catch (e) {
      // A block landed while the view ran.
      if (!String(e).includes("retry the view")) throw e;
      return countOf(delegation);
    }
  };
  const count = () => countOf(1n);
  for (const { delegation } of players) {
    const counted = await countOf(delegation);
    if (counted !== BigInt(taps)) throw new Error(`Counted ${counted} of ${taps}`);
  }

  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.floor(q * (times.length - 1))]!.toFixed(1);
  console.log(`${times.length} taps by ${crowd} counted, ${(times.length / seconds).toFixed(0)} a second, ${rate.toFixed(0)} blocks/s`);
  console.log(`sign to confirmed: median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms`);

  const stop = await startServices({
    client,
    wallet: operator,
    tasks,
    random,
    port,
    key: drawn,
    prove,
    stellar: openRpc(NETWORKS.local),
    memos: { read: async () => {}, find: () => undefined },
    blockMs,
    owed: { block: String(start), tasks: [], requests: [] },
    save: () => {},
    onError: console.error,
  });
  let goal = BigInt(taps);
  for (const ms of [50n, 100n, 250n]) {
    const times = 3000n / ms;
    const call = Counter.v0_1.countEvery.invocation(counter, gas(), { delegation: 1n, ms, times });
    await run(player, call);
    const from = performance.now();
    goal += times;
    while ((await count()) < goal) {
      if (performance.now() - from > 20_000) throw new Error(`The ${ms} ms timer stalled`);
      await sleep(5);
    }
    const took = performance.now() - from;
    console.log(`${times} ticks every ${ms} ms: one per ${(took / Number(times)).toFixed(1)} ms`);
  }
  await stop();
} finally {
  await node.stop();
  rmSync(dir, { recursive: true, force: true });
}
