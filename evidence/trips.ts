// Locks a counter and brings it home, as the page flyby.network/fly/ does, and times both as its visitor waits for them.
// Usage: node evidence/trips.ts [rounds] [gateway] [site]
// Only for Stellar's test network. The account is new, and its key is thrown away. A round in which anything fails is printed and not counted.

import { setTimeout as sleep } from "node:timers/promises";
import { openFlyby } from "@flyby/sdk";
import { Trip } from "../apps/starter/src/trip.ts";

const [rounds = "20", gateway = "https://session.flyby.network", site = "https://flyby.network"] = process.argv.slice(2);
const flyby = await openFlyby(gateway);
const contracts = await (await fetch(`${site}/counter.json`)).json();
const trip = new Trip(flyby, contracts);
await trip.prepare();
console.log(`${new Date().toISOString()}, ${gateway}, hub ${flyby.status.hub}, counter ${contracts.home}`);

const times: Record<"lock" | "home", number[]> = { lock: [], home: [] };
/** Ledgers close every five seconds, and people press at any moment between two. */
async function timed(work: () => Promise<unknown>) {
  await sleep(Math.random() * 5000);
  const from = performance.now();
  await work();
  return (performance.now() - from) / 1000;
}
for (let round = 1; round <= Number(rounds); round++) {
  try {
    const lock = await timed(() => trip.handOver());
    await trip.add();
    const home = await timed(() => trip.bringHome());
    trip.delegation = undefined;
    times.lock.push(lock);
    times.home.push(home);
    console.log(`${String(round).padStart(3)}. locked in ${lock.toFixed(1)} s, home in ${home.toFixed(1)} s`);
  } catch (e) {
    console.log(`${String(round).padStart(3)}. failed: ${e instanceof Error ? e.message : e}`);
    await trip.bringHome().catch(() => {});
    trip.delegation = undefined;
  }
}

console.log(`\n${times.lock.length} of ${rounds} rounds counted`);
for (const [name, all] of Object.entries(times)) {
  all.sort((a, b) => a - b);
  const at = (part: number) => all[Math.max(0, Math.ceil(part * all.length) - 1)]?.toFixed(1);
  console.log(`${name.padEnd(4)}: least ${at(0)} s, median ${at(0.5)}, nine of ten within ${at(0.9)}, most ${at(1)}`);
}
process.exit(times.lock.length === Number(rounds) ? 0 : 1);
