// Times signed calls (sign, send, confirmed) through a running gateway, as pages make them.
// Usage: node scripts/crowd.ts [url] [players] [taps] [programs]
// Each player comes from an address of their own, so start the gateway with --behind-proxy.
// One program signs only some 400 calls a second, so many players need more of them.

import { AsyncLocalStorage } from "node:async_hooks";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { Ed25519Signer, fixedBytes, toBase58 } from "@thruputchain/client";
import { Counter, FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { deploy, engineAddress, gas, openFlyby, openWallet, run, TOKEN } from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";

const url = process.argv[2] ?? "http://127.0.0.1:8787";
const [crowd = 1, taps = 200, programs = 1] = process.argv.slice(3).map(Number);

const from = new AsyncLocalStorage<string>();
const plain = globalThis.fetch;
globalThis.fetch = (to, init) => plain(to, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-forwarded-for": from.getStore()! } });
/** Runs as one player, whose number makes their address. */
const as = <T>(n: number, work: () => Promise<T>) => from.run(`10.9.${n >> 8}.${n & 255}`, work);

interface Part {
  counter: string;
  players: { seed: string; n: number }[];
}
async function play({ counter, players }: Part) {
  const times: number[] = [];
  const failed: Record<string, number> = {};
  await Promise.all(players.map(({ seed, n }) => as(n, async () => {
    const wallet = (await openFlyby(url)).wallet(Buffer.from(seed, "hex"));
    for (let i = 0; i < taps; i++) {
      const began = performance.now();
      try {
        await run(wallet, Counter.v0_1.increment.invocation(engineAddress(counter), gas(), { delegation: BigInt(n) }));
        times.push(performance.now() - began);
      } catch (e) {
        const why = String(e).replace(/transaction \w+/, "transaction").slice(0, 120);
        failed[why] = (failed[why] ?? 0) + 1;
      }
    }
  })));
  return { times, failed };
}
if (process.send) {
  process.on("message", async (part: Part) => process.send!(await play(part), () => process.exit()));
  process.send("ready");
  await new Promise(() => {});
}

await as(0, async () => {
  const flyby = await openFlyby(url);
  const { client } = flyby;
  // Whoever opens the counter stands in for the port, so it needs nothing on Stellar.
  const owner = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
  const me = owner.account.address;
  await flyby.faucet(me);
  const home = { case: "Contract", value: [fixedBytes(new Uint8Array(32).fill(7), 32)] } as const;
  const counter = await deploy(owner, engineCode("flyby_counter"), 10n * TOKEN, (at) =>
    Counter.v0_1.initialize.invocation(at, gas(), { config: { port: me, home, tasks: me, random: me } }),
  );
  const players: Part["players"] = [];
  for (let n = 1; n <= crowd; n++) {
    const seed = randomBytes(32);
    const { address } = openWallet(client, Ed25519Signer.fromSeed(seed)).account;
    await as(n, () => flyby.faucet(address));
    await run(owner, FlybyApp.v0_1.flybyReceive.invocation(counter, gas(), {
      delegation: BigInt(n), app: home, key: new Uint8Array(8), state: new Uint8Array(8), data: address,
    }));
    players.push({ seed: seed.toString("hex"), n });
  }
  const parts = Array.from({ length: programs }, (_, p) => ({ counter: toBase58(counter), players: players.filter((_, i) => i % programs === p) }));
  const others = programs > 1 ? parts.map(() => fork(import.meta.filename, process.argv.slice(2))) : [];
  await Promise.all(others.map((other) => once(other, "message")));
  const height = async () => Number((await client.getChainTip()).blockHeight);
  const [start, began] = [await height(), performance.now()];
  const all = others.length
    ? await Promise.all(others.map(async (other, p) => (other.send(parts[p]!), (await once(other, "message"))[0] as Awaited<ReturnType<typeof play>>)))
    : [await play(parts[0]!)];
  const seconds = (performance.now() - began) / 1000;
  const rate = (await height() - start) / seconds;
  const times = all.flatMap((one) => one.times).sort((a, b) => a - b);
  const at = (q: number) => times[Math.floor(q * (times.length - 1))]?.toFixed(1);
  console.log(`${times.length} of ${crowd * taps} taps by ${crowd} players, ${(times.length / seconds).toFixed(0)} a second, ${rate.toFixed(0)} blocks/s`);
  console.log(`sign to confirmed: median ${at(0.5)} ms, p95 ${at(0.95)} ms, worst ${at(1)} ms`);
  for (const { failed } of all) if (Object.keys(failed).length) console.log("not confirmed:", failed);
});
process.exit();
