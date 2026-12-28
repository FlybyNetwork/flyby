// Plays Outgrow's arena as its page does, and prints how long after each turn the contract's step came in which the cell goes that way.
// The page draws a step in its next frame. Its own guess of the cell's way is on the screen before that, and is not what this times.
// Usage: node evidence/steer.ts [page] [gateway] [turns]
// It enters with test XLM of the faucet, so our bots come to play, and gets out at the end.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, openFlyby, TOKEN, until } from "@flyby/sdk";
import { Cell, Game } from "../apps/outgrow/src/game.ts";
import { STAKE, STILL } from "../apps/outgrow/src/rules.ts";

const [page = "http://localhost:5184", gateway = "http://127.0.0.1:8787", turns = "100"] = process.argv.slice(2);
const { app, bots } = await (await fetch(new URL("/game.json", page))).json() as { app: string; bots: string[] };
const flyby = await openFlyby(gateway);
const cell = new Cell(flyby, app, randomBytes(32)), at = engineAddress(app), coin = engineAddress(flyby.status.tokens[0]!.engine);

const sent: { call: number; at: number; ms?: number }[] = [];
const steps: number[] = [];
let isIn = false, company = 0, end = "";
const game = new Game({
  out: ({ name, why }) => void (name === cell.name && (end = why)),
  step: (frame) => {
    const now = performance.now(), seat = game.seatOf(cell.name), mine = frame.players.get(seat);
    isIn = !!mine;
    if (!mine) return;
    steps.push(now);
    company = Math.max(company, frame.players.size);
    // The step says the last eight bits of the call, and one that has a later call goes that way too.
    for (const one of sent) if (one.ms === undefined && ((mine.call - one.call) & 255) < 128) one.ms = now - one.at;
  },
});
const unfollow = game.follow(flyby, at);
await until(50, async () => game.isRead);
if (!game.sitters.some((one) => !one)) {
  console.log("The arena is full. Try again when somebody is out");
  process.exit(1);
}
await flyby.faucet(cell.address, undefined, undefined, 20);
await until(200, async () => (await flyby.balance(coin, cell.address)) >= BigInt(STAKE));
await flyby.approve(cell.wallet, coin, at, 20n * TOKEN);
await cell.enter(game.sitters.findIndex((one) => !one));
await until(20, async () => isIn);
const seat = game.seatOf(cell.name), held = { seat, life: game.sitters[seat]!.life };
let call = 0;
// Until the bots are in, or none come. Who says nothing for so long is taken to want out.
for (let i = 0; i < 20 && isIn && company <= bots.length; i++) {
  await cell.steer(held, ++call, STILL).catch((e) => console.log(`Waiting: ${e}`));
  await sleep(1000);
}

steps.length = 0;
for (let n = 0; n < Number(turns) && isIn; n++) {
  // Round and round where it is, so that it meets as few as it can.
  const way = (++call * 2 * Math.PI) / 5, aim = { x: Math.round(3000 * Math.cos(way)), y: Math.round(3000 * Math.sin(way)) };
  sent.push({ call, at: performance.now() });
  cell.steer(held, call, { ...STILL, aim }).catch((e) => console.log(`Turn ${call}: ${e}`));
  await sleep(300 + Math.random() * 200);
}
await sleep(1000);
const gaps = steps.slice(1).map((step, i) => step - steps[i]!).sort((a, b) => a - b);
if (isIn) {
  await cell.steer(held, ++call, { ...STILL, leaves: true });
  await until(100, async () => !isIn);
} else console.log(`It was out before the last turn: ${{ eaten: "eaten", over: "the round is over" }[end] ?? end}`);
unfollow();
if (!sent.some(({ ms }) => ms !== undefined)) {
  console.log(`${sent.length} turns, none seen in a step, so there is nothing to measure. Try again when a round has just begun`);
  process.exit(1);
}

const all = sent.flatMap(({ ms }) => ms ?? []).map(Math.round), sorted = all.toSorted((a, b) => a - b);
const of = (list: number[], part: number) => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * part))]!);
console.log("each turn, in ms:", ...all);
console.log(`${sent.length} turns, ${all.length} seen in a step, median ${of(sorted, 0.5)} ms, nine of ten within ${of(sorted, 0.9)}, worst ${sorted.at(-1)}`);
console.log(`${gaps.length} gaps between steps: median ${of(gaps, 0.5)} ms, nine of ten within ${of(gaps, 0.9)}, worst ${of(gaps, 1)}`);
console.log(`at most ${company} players in the arena, of them ${game.sitters.filter((s) => s && bots.includes(s.name)).length} bots of ours at the end`);
process.exit(0);
