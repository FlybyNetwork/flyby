// Times random numbers from the player's call until the app has the number: a quick one in Counter and a sealed one in Dice.
// Usage: node scripts/draws.ts [times]
// The player's side runs as in a browser that is next to the engine, so a round trip to the session comes on top: one for a quick
// number, three for a sealed one.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ed25519Signer, fixedBytes, toBase58 } from "@thruputchain/client";
import { connect, deploy, fund, gas, NETWORKS, openRpc, openWallet, randomProver, randomSecret, randomSeed, run, TOKEN } from "@flyby/sdk";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { Dice } from "../../apps/dice/src/dice.ts";
import { engineCode } from "../src/artifacts.ts";
import { startNode } from "../src/node.ts";
import { startServices } from "../src/services.ts";
import { whole } from "../src/whole.ts";

const times = Number(process.argv[2] ?? 200);
const home = { case: "Contract", value: [fixedBytes(new Uint8Array(32).fill(7), 32)] } as const;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const operatorKey = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(operatorKey.publicKey.ed25519), port: 9613, blockMs: 10 });
try {
  const client = await connect(node.url);
  const operator = openWallet(client, operatorKey);
  const player = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
  await fund(operator, player.account.address, 1000n * TOKEN);
  const { key, prove } = randomProver(randomBytes(32));
  const drawn = await key;
  const put = (name: string, start?: Parameters<typeof deploy>[3]) => deploy(operator, engineCode(name), 100n * TOKEN, start);
  const port = await put("flyby_port", (at) => FlybyPort.v0_1.initialize.invocation(at, gas(), { operator: operator.account.address }));
  const tasks = await put("flyby_tasks");
  const random = await put("flyby_random", (at) => FlybyRandom.v0_1.initialize.invocation(at, gas(), { key: drawn, stellar: { network: drawn, keys: [] } }));
  const counter = await put("flyby_counter", (at) => Counter.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, random } }));
  const dice = await put("dice", (at) => Dice.v0_1.initialize.invocation(at, gas(), { config: { port, home, random } }));
  for (const [arrival, engineApp, size] of [[1n, counter, 8], [2n, dice, 12]] as const) {
    await run(operator, FlybyPort.v0_1.receive.invocation(port, gas(), {
      arrival, engineApp, app: home, key: new Uint8Array(8), state: new Uint8Array(size), data: player.account.address,
    }));
  }
  const { blockHeight } = await client.getChainTip();
  const stop = await startServices({
    client, wallet: operator, tasks, random, port, key: drawn, prove, stellar: openRpc(NETWORKS.local),
    memos: { read: async () => {}, find: () => undefined }, blockMs: 10,
    owed: { block: String(blockHeight), tasks: [], requests: [] }, save: () => {}, onError: console.error,
  });

  const until = async (is: () => Promise<boolean>) => {
    for (const end = performance.now() + 10_000; !(await is()); ) if (performance.now() > end) throw new Error("No number came");
  };
  const counted = async () => (await whole(() => Counter.v0_1.count.view({ client, address: counter, args: { delegation: 1n } }))).value;
  const quick = async () => {
    const before = await counted();
    await run(player, Counter.v0_1.roll.invocation(counter, gas(), { delegation: 1n, seed: randomSeed() }));
    await until(async () => (await counted()) > before);
  };
  const request = { client, address: random, args: { app: dice, tag: 2n } };
  const sealed = async () => {
    const { secret, hash } = await randomSecret();
    await run(player, Dice.v0_1.roll.invocation(dice, gas(), { delegation: 2n, hash }));
    await until(async () => !!(await whole(() => FlybyRandom.v0_1.sealed.view(request))).value?.answer);
    await run(player, FlybyRandom.v0_1.open.invocation(random, gas(), { app: dice, tag: 2n, place: 0n, secret }));
    if ((await whole(() => Dice.v0_1.play.view({ client, address: dice, args: { delegation: 2n } }))).value?.rolling) throw new Error("Open, but still rolling");
  };
  const took: Record<string, number[]> = { quick: [], sealed: [] };
  // In turns, so what else the machine does slows both alike.
  for (let i = 0; i < times + 5; i++) {
    for (const [name, draw] of Object.entries({ quick, sealed })) {
      const from = performance.now();
      await draw();
      if (i >= 5) took[name]!.push(performance.now() - from);
    }
  }
  for (const [name, all] of Object.entries(took)) {
    all.sort((a, b) => a - b);
    const at = (q: number) => all[Math.floor(q * (all.length - 1))]!.toFixed(1);
    console.log(`${name}: ${all.length} numbers, median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms`);
  }
  await stop();
} finally {
  await node.stop();
  rmSync(dir, { recursive: true, force: true });
}
