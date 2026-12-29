// How late a session runs its timers, and how far apart its Bitcoin prices are. Only reads.
// Usage: node evidence/updown-late.mjs https://session.flyby.network [minutes]
import { engineAddress, openFlyby } from "@flyby/sdk";
import { flyby_engine as feeds } from "@flyby/sdk/bindings/flyby_feed.ts";
import { flyby_engine as timers } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { toBase58 } from "@thruputchain/client";
import { past } from "../apps/past.ts";

const MOST = 1500;
const [url, minutes = "90"] = process.argv.slice(2);
const flyby = await openFlyby(url, { background: true });
const { PriceEvent } = feeds.v0_1, { TaskEvent } = timers.v0_1;
const since = Date.now() - Number(minutes) * 60_000, ms = (time) => Number(time / 1_000_000n);
const read = (kind, address, take, isEnough) => past(flyby.client, [kind.filter({ addresses: [engineAddress(address)] })], (event, block) => take(kind.decode(event), Number(block)), isEnough, Infinity);
const prices = (await read(PriceEvent, flyby.status.feeds[0].engine, ({ fields }, block) => ({ block, at: ms(fields.at) }), (seen) => seen.at(-1).at < since)).reverse();
const first = prices[0].block;
const ticks = (await read(TaskEvent, flyby.status.tasks, ({ topics, fields }, block) => ({ block, key: `${toBase58(topics.app)} ${topics.tag ?? fields.tag}`, task: fields.task }), (seen) => seen.at(-1).block < first)).reverse();

/** Runs that a timer had, by the block and when it was due. It ran if it has fewer left, or none. */
const ran = [], waiting = new Map();
for (const { block, key, task } of ticks) {
  const before = waiting.get(key);
  if (before && (!task || task.left < before.left)) ran.push({ block, due: ms(before.due) });
  if (task) waiting.set(key, task);
  else waiting.delete(key);
}
/** Spread over the whole time, as each one asks the session for two blocks. */
const some = ran.filter((_, i) => i % Math.ceil(ran.length / MOST) === 0);
const timeOf = async (height) => ms((await flyby.client.getBlockByHeight({ blockHeight: BigInt(height) })).blockTimepoint);
/** With somebody on a page the session makes a block every 10 ms or so, and else they are further apart. */
const late = { quick: [], slow: [] };
for (let i = 0; i < some.length; i += 4) {
  await Promise.all(some.slice(i, i + 4).map(async ({ block, due }) => {
    const [before, at] = await Promise.all([timeOf(block - 1), timeOf(block)]);
    // One that was cancelled before it was due is no run.
    if (at >= due) late[at - before <= 20 ? "quick" : "slow"].push(at - due);
  }));
}
const say = (what, list) => {
  if (!list.length) return console.log(`${what}: none`);
  const sorted = list.toSorted((a, b) => a - b), part = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  console.log(`${what}: ${list.length}, median ${part(0.5)} ms, 99 of 100 within ${part(0.99)}, at worst ${sorted.at(-1)}`);
};
console.log(`${new Date(prices[0].at).toISOString()} to ${new Date(prices.at(-1).at).toISOString()}`);
for (const [kind, list] of Object.entries(late)) {
  say(`Timers late by, with ${kind} blocks`, list);
  for (const limit of [50, 100, 200]) console.log(`  later than ${limit} ms: ${list.filter((one) => one > limit).length}`);
}
const gaps = prices.slice(1).map(({ at }, i) => at - prices[i].at);
say("Prices, apart by", gaps);
for (const limit of [500, 700, 1000]) console.log(`  more than ${limit} ms: ${gaps.filter((one) => one > limit).length}`);
/** The sample can miss a standstill, so every timer that was due in one is looked at. */
console.log(`Timers that were due while no price came for over two seconds, of ${ran.length} runs in all`);
for (const [i, gap] of gaps.entries()) {
  if (gap <= 2000) continue;
  const from = prices[i].at, those = [];
  for (const { block, due } of ran) if (due >= from && due <= from + gap) those.push(await timeOf(block) - due);
  console.log(`  ${new Date(from).toISOString()}, ${gap} ms: ${those.length ? `late by ${those.sort((a, b) => b - a).join(", ")} ms` : "none"}`);
}
process.exit();
