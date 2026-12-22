// Times signed calls (sign, send, confirmed) and timed tasks against a real node.
// Usage: node scripts/latency.ts [blockMs] [taps]

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, fixedBytes } from "@thruputchain/client";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { connect, deploy, fund, gas, openWallet, run, TOKEN } from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";
import { startNode } from "../src/node.ts";
import { startServices } from "../src/services.ts";

const blockMs = Number(process.argv[2] ?? 10);
const taps = Number(process.argv[3] ?? 200);
const home = { case: "Contract", value: [fixedBytes(new Uint8Array(32).fill(7), 32)] } as const;

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const operatorKey = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: operatorKey, port: 9612, blockMs });
try {
  const client = await connect(node.url);
  const operator = openWallet(client, operatorKey);
  const me = operator.account.address;
  const port = await deploy(operator, engineCode("flyby_port"), 100n * TOKEN, (at) =>
    FlybyPort.v0_1.initialize.invocation(at, gas(), { operator: me }),
  );
  const tasks = await deploy(operator, engineCode("flyby_tasks"), 100n * TOKEN);
  const zero = fixedBytes(new Uint8Array(32), 32);
  const random = await deploy(operator, engineCode("flyby_random"), 100n * TOKEN, (at) =>
    FlybyRandom.v0_1.initialize.invocation(at, gas(), { operator: me, commitment: zero }),
  );
  const counter = await deploy(operator, engineCode("flyby_counter"), 100n * TOKEN, (at) =>
    Counter.v0_1.initialize.invocation(at, gas(), {
      config: { port, home, tasks, random },
    }),
  );

  const player = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
  await fund(operator, player.account.address, 10n * TOKEN);
  await run(
    operator,
    FlybyPort.v0_1.receive.invocation(port, gas(), {
      arrival: 1n,
      engineApp: counter,
      app: home,
      key: new Uint8Array([1]),
      state: new Uint8Array(8),
      data: player.account.address,
    }),
  );

  const start = (await client.getChainTip()).blockHeight;
  const began = performance.now();
  const times: number[] = [];
  for (let i = 0; i < taps; i++) {
    const from = performance.now();
    await run(player, Counter.v0_1.increment.invocation(counter, gas(), { delegation: 1n }));
    times.push(performance.now() - from);
  }
  const blocks = Number((await client.getChainTip()).blockHeight - start);
  const rate = blocks / ((performance.now() - began) / 1000);
  const ask = { client, address: counter, args: { delegation: 1n } };
  const count = async () => (await Counter.v0_1.count.view(ask)).value;
  const counted = await count();
  if (counted !== BigInt(taps)) throw new Error(`Counted ${counted} of ${taps}`);

  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.floor(q * (times.length - 1))]!.toFixed(1);
  console.log(`${taps} taps counted, ${rate.toFixed(0)} blocks/s`);
  console.log(`sign to confirmed: median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms`);

  const stop = await startServices({
    client,
    wallet: operator,
    tasks,
    random,
    secret: () => zero,
    commitment: () => zero,
    blockMs,
    owed: { block: String(start), tasks: [], requests: [] },
    save: () => {},
    onError: console.error,
  });
  let goal = counted;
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
