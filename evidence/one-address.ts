// Eight players of Holdfast, as busy as the page's own, behind one address. Then two behind each of four, alone and beside a fifth
// address that sends all it can.
// Usage: node evidence/one-address.ts [gateway]
// Needs a session on an engine of ours, started with --behind-proxy, and Holdfast's host beside it, which writes the game's address.

import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { deploy, engineAddress, gas, openFlyby, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Match, Shooter } from "../apps/holdfast/src/game.ts";
import { engineCode } from "../gateway/src/artifacts.ts";

const [url = "http://127.0.0.1:8787", from, isFlood] = process.argv.slice(2);
const SECONDS = 20;
const STEP_MS = 40;
/** Three of five seconds with the trigger held. */
const SHOT_MS = 95;
/** Newest block, asked for now and then instead of before each call of the flood. */
let tip: string | undefined;

const taken = { calls: 0, refused: 0, bytes: 0 };
let counts = false;
const plain = globalThis.fetch;
globalThis.fetch = async (to, init) => {
  const body = String(init?.body ?? "");
  if (tip && isFlood && body.includes('"getChainTip"')) return new Response(JSON.stringify({ ...JSON.parse(tip), id: JSON.parse(body).id }), { headers: { "content-type": "application/json" } });
  const answer = await plain(to, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-forwarded-for": from! } });
  if (counts && answer.status === 429) taken.refused++;
  if (counts && answer.ok && body.includes('"sendTransaction"')) {
    taken.calls++;
    taken.bytes += body.length;
  }
  return answer;
};

async function play() {
  const flyby = await openFlyby(url);
  const { app } = JSON.parse(readFileSync(new URL("../apps/holdfast/public/game.json", import.meta.url), "utf8"));
  const match = new Match({});
  match.follow(flyby, engineAddress(app));
  while (!match.isRead) await sleep(20);
  const seats = new Map<Shooter, number>();
  for (const me of [0, 1].map(() => new Shooter(flyby, app, randomBytes(32)))) {
    await me.fund();
    // Other programs want the same ones, and a bot makes way for each.
    while (!seats.has(me)) {
      for (const n of [...match.free().empty, ...match.free().away]) {
        if (seats.has(me) || [...seats.values()].includes(n)) continue;
        await me.join(n).then(() => seats.set(me, n), () => {});
      }
      await sleep(50);
    }
  }
  process.send!("ready");
  await once(process, "message");
  const times: number[] = [];
  const time = (call: Promise<unknown>) => {
    const began = performance.now();
    call.then(() => times.push(performance.now() - began), () => {});
  };
  const spawning = new Set<Shooter>();
  let ticks = 0;
  counts = true;
  const steps = setInterval(() => {
    ticks++;
    for (const [me, seat] of seats) {
      const fighter = match.fighters.get(seat);
      if (!fighter?.alive && !spawning.has(me)) {
        spawning.add(me);
        void me.spawn(seat).catch(() => {}).then(() => sleep(200)).then(() => spawning.delete(me));
      }
      const { x, y, z } = fighter?.trail.at(-1)?.at ?? { x: 0, y: 0, z: 0 };
      time(me.step(seat, fighter?.told ?? 0, [{ x: x + (ticks % 20 < 10 ? 8 : -8), y, z }], ticks / 10, 0, 0, 0));
    }
  }, STEP_MS);
  const shots = setInterval(() => {
    if ((ticks * STEP_MS) % 5000 >= 3000) return;
    for (const [me, seat] of seats) {
      const at = match.fighters.get(seat)?.trail.at(-1)?.at;
      if (at) time(me.fire(seat, [at], { x: 15_000, y: 0, z: 0 }, match.now() - 60, 0));
    }
  }, SHOT_MS);
  await sleep(SECONDS * 1000);
  clearInterval(steps);
  clearInterval(shots);
  counts = false;
  await sleep(3000);
  for (const [me, seat] of seats) await me.leave(seat).catch(() => {});
  return { ...taken, times };
}

/** Clashing calls, sent on time whatever becomes of them. */
async function flood() {
  const flyby = await openFlyby(url);
  const seed = randomBytes(32);
  const wallets = Array.from({ length: 100 }, () => flyby.wallet(seed));
  const [me] = wallets;
  await flyby.faucet(me!.account.address);
  const feed = await deploy(me!, engineCode("flyby_feed"), 10n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: me!.account.address }));
  const look = async () => (tip = await (await plain(`${url}/rpc`, { method: "POST", headers: { "x-forwarded-for": from! }, body: '{"jsonrpc":"2.0","id":1,"method":"getChainTip","params":{}}' })).text());
  await look();
  setInterval(() => look().catch(() => {}), 300);
  process.send!("ready");
  await once(process, "message");
  counts = true;
  const began = performance.now();
  for (let n = 0; performance.now() - began < (SECONDS + 2) * 1000; await sleep(5)) {
    for (; n < (performance.now() - began) * 0.45; n++) {
      const price = { price: BigInt(n + 1), seen: 0n, until: 2n ** 64n - 1n };
      void wallets[n % 100]!.execute({ invocation: FlybyFeed.v0_1.push.invocation(feed, gas(), price), gasLimit: gas() }).catch(() => {});
    }
  }
  counts = false;
  return { ...taken, times: [] };
}

type Told = Awaited<ReturnType<typeof play>>;
if (process.send) {
  process.send(await (isFlood ? flood() : play()), () => process.exit());
  await new Promise(() => {});
}

async function round(name: string, froms: string[], beside?: string) {
  const start = async (...args: string[]) => {
    const program = fork(import.meta.filename, [url, ...args]);
    await once(program, "message");
    return program;
  };
  const programs = await Promise.all([...froms.map((one) => start(one)), ...(beside ? [start(beside, "flood")] : [])]);
  const told = await Promise.all(programs.map(async (program) => (program.send("go"), (await once(program, "message"))[0] as Told)));
  const players = told.slice(0, froms.length);
  const sum = (key: "calls" | "refused" | "bytes") => players.reduce((all, one) => all + one[key], 0);
  const times = players.flatMap((one) => one.times).sort((a, b) => a - b);
  const at = (q: number) => times[Math.floor(q * (times.length - 1))]?.toFixed(0);
  console.log(`${name}: ${(sum("calls") / SECONDS).toFixed(0)} calls and ${(sum("bytes") / SECONDS / 1000).toFixed(0)} KB a second taken, ${sum("refused")} requests refused, sign to confirmed: median ${at(0.5)} ms, p99 ${at(0.99)} ms`);
  if (beside) console.log(`  The fifth address: ${(told.at(-1)!.calls / (SECONDS + 2)).toFixed(0)} calls a second taken, ${told.at(-1)!.refused} requests refused`);
}

const four = [1, 2, 3, 4].map((n) => `10.1.1.${n}`);
await round("Eight behind one address", Array(4).fill(four[0]));
await round("Two behind each of four", four);
await round("The same beside a fifth", four, "10.2.2.2");
process.exit();
