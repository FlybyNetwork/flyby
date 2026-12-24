// Times a full arena against a real node: every player walks and shoots at once.
// Usage: node scripts/crowd.ts [players] [seconds] [steps a second] [blockMs]

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer, fixedBytes, toBase58 } from "@thruputchain/client";
import { connect, deploy, fund, gas, openWallet, run, TOKEN } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { engineCode } from "../../../gateway/src/artifacts.ts";
import { startNode } from "../../../gateway/src/node.ts";
import { Potshot } from "../src/potshot.ts";

const [crowd = 8, seconds = 10, rate = 20, blockMs = 10] = process.argv.slice(2).map(Number);
const home = { case: "Contract", value: [fixedBytes(new Uint8Array(32).fill(7), 32)] } as const;
const { join: sit, spawn, step, fire, reload, fighters } = Potshot.v0_1;

/** The engine's bindings take every number as a bigint. */
const wide = (value: any): any =>
  typeof value === "number" ? BigInt(value)
  : Array.isArray(value) ? value.map(wide)
  : value && value.constructor === Object ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wide(v)]))
  : value;
const narrow = (value: any): any =>
  typeof value === "bigint" ? Number(value)
  : Array.isArray(value) ? value.map(narrow)
  : value && value.constructor === Object ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, narrow(v)]))
  : value;

interface Seen {
  seat: number; alive: boolean; kills: number; deaths: number;
  pose: { at: { x: number; y: number; z: number } };
}

const dir = mkdtempSync(join(tmpdir(), "potshot-"));
const key = Ed25519Signer.fromSeed(randomBytes(32));
const node = await startNode({ dir, operator: toBase58(key.publicKey.ed25519), port: 9617, blockMs });
try {
  const client = await connect(node.url);
  const operator = openWallet(client, key);
  const port = await deploy(operator, engineCode("flyby_port"), 100n * TOKEN, (at) =>
    FlybyPort.v0_1.initialize.invocation(at, gas(), { operator: operator.account.address }));
  const game = await deploy(operator, engineCode("potshot"), 100n * TOKEN, (at) =>
    Potshot.v0_1.initialize.invocation(at, gas(), { config: { port, home } }));
  await run(operator, FlybyPort.v0_1.receive.invocation(port, gas(), {
    arrival: 1n, engineApp: game, app: home, key: new TextEncoder().encode("room"),
    state: new Uint8Array(), data: new Uint8Array(),
  }));

  const wallets = await Promise.all(Array.from({ length: crowd }, async () => {
    const wallet = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
    return wallet;
  }));
  for (const [seat, wallet] of wallets.entries()) {
    await fund(operator, wallet.account.address, 10n * TOKEN);
    await run(wallet, sit.invocation(game, gas(), wide({ seat })), sit);
    await run(wallet, spawn.invocation(game, gas(), wide({ seat })), spawn);
  }
  const refused = new Map<string, number>();
  const look = async () => {
    for (;;) {
      try {
        return narrow((await fighters.view({ client, address: game, args: undefined })).value) as Seen[];
      } catch (e) {
        // A block landed while the view ran.
        const why = `look: ${String(e).slice(0, 140)}`;
        refused.set(why, (refused.get(why) ?? 0) + 1);
        if (refused.get(why)! > 200) throw e;
      }
    }
  };
  let seen = await look();

  const times: Record<string, number[]> = { step: [], fire: [] };
  const spent: Record<string, bigint[]> = { step: [], fire: [] };
  const until = performance.now() + seconds * 1000;
  const first = (await client.getChainTip()).blockHeight;

  const watch = (async () => {
    while (performance.now() < until) {
      seen = await look();
      await sleep(50);
    }
  })();
  const send = (seat: number, name: string, method: any, args: object) => {
    const from = performance.now();
    return run(wallets[seat]!, method.invocation(game, gas(), wide({ seat, ...args })), method).then((sent) => {
      times[name]?.push(performance.now() - from);
      spent[name]?.push(sent.receipt.gasUsed);
      return "";
    }, (e: Error) => {
      const why = `${name}: ${e.message.slice(0, 60)}`;
      refused.set(why, (refused.get(why) ?? 0) + 1);
      return e.message;
    });
  };
  const play = async (seat: number) => {
    let { at } = seen.find((f) => f.seat === seat)!.pose;
    let down = false;
    // One step at a time, back and forth beside where they started, where nothing stands.
    const walk = async () => {
      let way = 1;
      for (let last = performance.now(); performance.now() < until; ) {
        await sleep(1000 / rate);
        if (down) {
          await sleep(500);
          if (await send(seat, "spawn", spawn, {})) continue;
          at = (await look()).find((f) => f.seat === seat)!.pose.at;
          down = false;
        }
        const now = performance.now();
        const far = Math.min(300, Math.round((now - last) * 0.5));
        last = now;
        if (Math.abs(at.y) < 1000) way = -1;
        if (Math.abs(at.y) > 1600) way = 1;
        const to = { ...at, y: at.y - Math.sign(at.y || 1) * way * far };
        const why = await send(seat, "step", step, { path: [to], yaw: 0, pitch: 0 });
        if (!why) at = to;
        else if (why === "Down") down = true;
      }
    };
    const shots: Promise<unknown>[] = [];
    const shoot = async () => {
      for (let left = 30; performance.now() < until; await sleep(115)) {
        if (down) left = 30;
        else if (left-- > 0) {
          const target = seen.find((f) => f.seat !== seat && f.alive)?.pose.at ?? { x: 0, y: 0, z: 0 };
          const ray = { x: (target.x - at.x) * 2, y: (target.y - at.y) * 2, z: (target.z + 100 - at.z - 162) * 2 };
          shots.push(send(seat, "fire", fire, { at, ray, seen: Date.now() - 50 }));
        } else {
          await send(seat, "reload", reload, {});
          await sleep(1500);
          left = 30;
        }
      }
    };
    await Promise.all([walk(), shoot()]);
    await Promise.all(shots);
  };
  await Promise.all(wallets.map((_, seat) => play(seat)));
  await watch;

  const blocks = Number((await client.getChainTip()).blockHeight - first);
  console.log(`${crowd} players, ${(blocks / seconds).toFixed(0)} blocks a second`);
  for (const [name, all] of Object.entries(times)) {
    all.sort((a, b) => a - b);
    const at = (q: number) => all[Math.floor(q * (all.length - 1))]?.toFixed(0);
    const gasUsed = spent[name]!.sort((a, b) => Number(a - b));
    console.log(`${name}: ${(all.length / seconds).toFixed(0)} a second, median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms, gas ${gasUsed[gasUsed.length >> 1] ?? "?"}`);
  }
  console.log("refused:", Object.fromEntries(refused));
  for (const f of await look()) console.log(`seat ${f.seat}: ${f.kills} kills, ${f.deaths} deaths`);
} finally {
  await node.stop();
  rmSync(dir, { recursive: true, force: true });
}
