import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import * as game from "./game.ts";

const MINUTE = 60_000;
const [ana, ben] = [1, 2].map((n) => toBase58(new Uint8Array(32).fill(n) as never)) as [string, string];
const app = toBase58(new Uint8Array(32).fill(9) as never);
const flyby = { url: "", wallet: () => ({ account: { address: new Uint8Array(32) } }) } as unknown as sdk.Flyby;

/** The arena as the session has it, and what the bots were given to play there. */
let arena: { round: game.Round; kills: number[] };
let players: game.Shooter[];
let report: (event: Record<string, unknown>) => void;
let on: Required<Pick<game.Watcher, "round" | "connected">>;
let stopped: boolean;
let answer: () => Promise<unknown>;
let lines: string[];
const match = {
  get round() { return arena.round; },
  now: () => performance.now(),
  contested: () => arena.kills.some((n) => n > 0),
  scores: () => arena.kills.map((kills, n) => ({ name: [ana, ben][n], kills })),
};
mock.module("@flyby/sdk", { namedExports: { ...sdk, refusal: (e: { refused?: boolean }) => !!e.refused } });
mock.module(new URL("../page/bots/play.ts", import.meta.url).href, {
  namedExports: {
    play: async (_flyby: unknown, _app: string, ...given: unknown[]) => {
      [players, report, , on] = given as [typeof players, typeof report, unknown, typeof on];
      return { match, stop: () => void (stopped = true) };
    },
  },
});
let landed: (win: { name: string; wins: number }) => string | undefined;
mock.module(new URL("../page/src/link/kept.ts", import.meta.url).href, {
  namedExports: { landed: async (_flyby: unknown, _home: string, win: { name: string; wins: number }) => landed(win) },
});
let table: () => { name: string; wins: number }[];
mock.module(new URL("game.ts", import.meta.url).href, { namedExports: { ...game, best: async () => ({ winners: table() }) } });
mock.method(game.Shooter.prototype, "step", () => answer());
mock.method(game.Shooter.prototype, "fire", () => answer());
const { hold, playRound, summary, winOnStellar } = await import("../host/round.ts");

/** The contract opens a round 8 seconds before it starts, with nobody's kills in it. */
const open = (number: number, left = 6 * MINUTE + 8000) => {
  arena = { round: { number, starts: performance.now() + left - 6 * MINUTE, ends: performance.now() + left }, kills: [0, 0] };
};
const ends = (winner?: string, played = true) => {
  open(arena.round.number + 1);
  on.round(winner, 1, played);
};
/** Whether it is over yet. */
async function begin() {
  let result: Awaited<ReturnType<typeof playRound>> | undefined, error: Error | undefined;
  const done = playRound(flyby, app, ["01", "02"], (line) => void lines.push(line)).then((r) => void (result = r), (e) => void (error = e));
  await new Promise(setImmediate);
  return { isOver: () => stopped, done: async () => (await done, error ?? result!) };
}
const winnerOf = (result: unknown) => (result as { winner?: string }).winner;

beforeEach(() => {
  open(1, 6 * MINUTE - 5000);
  [stopped, lines, answer] = [false, [], async () => {}];
});

test("a new arena's first round counts, though it began before the bots came", async () => {
  const { done } = await begin();
  ends(ana);
  assert.equal(winnerOf(await done()), ana);
});

test("the winner of a round that was over or on before the bots came is not theirs", async () => {
  for (const [left, kills] of [[-MINUTE, 7], [5.5 * MINUTE, 1], [MINUTE, 0]] as const) {
    open(4, left);
    arena.kills = [kills, 0];
    [stopped, lines] = [false, []];
    const { isOver, done } = await begin();
    assert.match(lines[0]!, /The one after it counts/);
    await players[0]!.step(0, 0, [], 0, 0, 0, 0);
    ends(ana);
    await new Promise(setImmediate);
    assert(!isOver());
    assert.match(lines[1]!, /They play until one has 20 kills/);
    await players[0]!.step(0, 0, [], 0, 0, 0, 0);
    ends(ben);
    const result = await done();
    assert.equal(winnerOf(result), ben);
    assert.equal((result as { said: { steps: { taken: number } } }).said.steps.taken, 1, "calls of the round before don't count");
  }
});

test("after a round without a winner they play another", async () => {
  const { isOver, done } = await begin();
  ends(undefined);
  await new Promise(setImmediate);
  assert(!isOver());
  assert(lines.some((line) => line.includes("two were level")));
  ends(ben);
  assert.equal(winnerOf(await done()), ben);
});

test("a round that ended while the connection was down is noticed, and another played", async () => {
  const { isOver, done } = await begin();
  on.connected();
  assert.equal(lines.length, 1, "nothing ended");
  open(2);
  on.connected();
  await new Promise(setImmediate);
  assert(!isOver());
  assert.match(lines[1]!, /connection was lost/);
  ends(ben);
  assert.equal(winnerOf(await done()), ben);
});

test("it says why the bots can't get on, and ends if that lasts", async (t) => {
  let ahead = 0;
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + ahead);
  const tick = () => new Promise((done) => setTimeout(done, 1100));
  const { isOver, done } = await begin();
  report({ kind: "retrying", why: "the session is full" });
  ahead += 20_000;
  await tick();
  assert(lines.some((line) => line.includes("can't get on: the session is full")));
  // One that is taken shows that it goes on.
  await players[0]!.step(0, 0, [], 0, 0, 0, 0);
  ahead += 80_000;
  await tick();
  assert(!isOver());
  report({ kind: "lost", why: "no answer" });
  await tick();
  assert.match(String(await done()), /The match can't go on: no answer/);
  assert(stopped);
});

test("the bots get a minute to end a round, also one that was over long before they came", async (t) => {
  let ahead = 0;
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + ahead);
  const tick = () => new Promise((done) => setTimeout(done, 1100));
  open(4, -20 * MINUTE);
  const { isOver, done } = await begin();
  await tick();
  ahead += 50_000;
  await tick();
  assert(!isOver());
  ahead += 10_000;
  assert.match(String(await done()), /did not end the round/);
});

test("the bots are held by one run at a time, and by none that was killed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "held-")), file = join(dir, "match.pid");
  t.after(() => rmSync(dir, { recursive: true }));
  assert(hold(file));
  assert(!hold(file));
  writeFileSync(file, String(spawnSync(process.execPath, ["-e", ""]).pid));
  assert(hold(file));
  assert(!hold(file));
});

test("the summary counts what became of the calls, and says in words why some were refused", async () => {
  const { done } = await begin();
  const says = async (what: "step" | "fire", why?: string, refused = true) => {
    answer = async () => { if (why) throw Object.assign(new Error(why), { refused }); };
    const call = what === "step" ? players[0]!.step(0, 0, [], 0, 0, 0, 0) : players[1]!.fire(1, [], { x: 0, y: 0, z: 0 }, 0, 0);
    // The bots see each answer too.
    await (why ? assert.rejects(call, { message: why }) : call);
  };
  for (const why of [undefined, undefined, "BadStep"]) await says("step", why);
  for (const why of [undefined, "NotReady", "Down", "Down"]) await says("fire", why);
  await says("fire", "timeout", false);
  arena.kills = [20, 4];
  on.round(ana, 1, true);
  assert.deepEqual(summary((await done()) as Awaited<ReturnType<typeof playRound>>).split("\n").slice(3), [
    "The contract checked 3 steps and refused 1:",
    "  1 went further than a player can, or through something solid",
    "The contract checked 4 shots and refused 3:",
    "  2 came from a player who had just been killed",
    "  1 came faster than the gun fires, or while it was empty or reloading",
    "A refused step or shot changes nothing in the match.",
    "1 more got no answer in time.",
  ]);
});

test("the link is to the winner's newest win, and one failed request does not lose it", async () => {
  let asked = 0;
  table = () => {
    if (!asked++) throw new Error("503");
    return [{ name: ben, wins: 9 }, { name: ana, wins: 3 }];
  };
  const wins: unknown[] = [];
  landed = (win) => (wins.push(win), wins.length > 1 ? "tx" : undefined);
  assert.equal(await winOnStellar(flyby, app, "home", ana), "tx");
  assert.deepEqual(wins, [{ name: ana, wins: 3 }, { name: ana, wins: 3 }]);
});
