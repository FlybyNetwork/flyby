// Setups of one app on two sessions, in any order and at the same time, with players who bet whenever they can.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import * as sdk from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import type { App } from "./launch.ts";
import { address, toldOf } from "./pretend.ts";

const LEDGER_MS = 5000, HOUR = 720;
const HUB = StrKey.encodeContract(Buffer.alloc(32, 99));
interface Lent { delegation?: bigint; operator: number; engine_app: Uint8Array; rollback_from?: number; goes?: number }
interface Session { runs: boolean; closing: boolean; /** How long it takes to let go of a record. */ takes: number; tells: boolean }
type Flag = "--stop" | "--go-on" | "--replace" | "--keep-stellar" | "--leave-open" | "--out" | `${string}.json`;

/** The same numbers each time for a seed. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

/** Whether Stellar gives no answer about a contract. */
let isDown = false;
/** How often Stellar refuses a call. */
let fails = 0;
let random = dice(1), now = 1e12;
let pauses: { at: number; go: () => void }[] = [];
const pause = (ms: number) => new Promise<void>((go) => void pauses.push({ at: now + ms, go }));
/** Lets the time pass that these wait for. */
async function pass<T>(work: Promise<T>) {
  let isOver = false;
  void work.catch(() => {}).finally(() => { isOver = true; });
  for (;;) {
    for (let i = 0; i < 3; i++) await new Promise(setImmediate);
    if (isOver) return work;
    pauses.sort((a, b) => a.at - b.at);
    const next = pauses.shift();
    if (!next) continue;
    now = Math.max(now, next.at);
    next.go();
  }
}

let sessions: Record<number, Session> = {}, records = new Map<string, Lent>();
/** When the bets in each contract on a session end, whose session that is, and those that nobody may bet in any more. */
let bets = new Map<string, number[]>(), places = new Map<string, number>(), closed = new Set<string>();
let made = 0;
/** The session that each contract without a shared record was told of. */
let told = new Map<string, { operator: number; engine_app: Uint8Array }>();
const WASM = createHash("sha256").update(readFileSync(new URL("../contracts/stellar/flyby_dice.wasm", import.meta.url))).digest("hex");
/** How many records users have lent from a contract to a session. */
let lentOut = new Map<string, number>();
/** What somebody did that they may not. */
let wrong: string[] = [];
const held = (home: string) => {
  const its = records.get(home);
  if (its?.goes && sessions[its.operator]!.runs && now >= its.goes) records.delete(home);
  return records.get(home);
};
/** Somebody bets wherever that can be done. */
function play() {
  for (const home of records.keys()) {
    const its = held(home);
    if (!its || !sessions[its.operator]!.runs || random() < 0.5) continue;
    const app = toBase58(its.engine_app as never);
    if (closed.has(app)) wrong.push(`a bet in ${app}, which was replaced`);
    bets.set(app, [...(bets.get(app) ?? []), now + random() * 60_000]);
  }
}
/** Stellar, or a session, answers after a while. */
const answers = async () => { await pause(random() * 4000); play(); };
const hub = {
  record: async ({ app }: { app: string }) => (await answers(), { result: structuredClone(held(app)) }),
  held: async ({ operator, app }: { operator: number; app: string }) => (await answers(), { result: { records: lentOut.get(`${operator} ${app}`) ?? 0 } }),
  url: async ({ operator }: { operator: number }) => (await answers(), { result: sessions[operator]!.tells ? `http://session-${operator}` : undefined }),
};
const flybyOf = (operator: number) => ({
  url: `http://session-${operator}`, operator,
  status: {
    network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HUB, operator, port: toBase58(address(100 + operator)), closing: sessions[operator]!.closing || undefined,
    tasks: toBase58(address(4)), random: toBase58(address(5)), keys: toBase58(address(9)), tokens: [{ engine: toBase58(address(6)) }], feeds: [{ engine: toBase58(address(7)) }],
  },
  faucet: answers,
  hasRoom: answers,
  arrived: async () => (await answers(), true),
  client: { getBalance: async () => (await answers(), { rawBalance: random() < 0.2 ? 0n : 1000n * sdk.TOKEN }) },
  wallet: () => ({ operator, account: { address: address(2) } }),
});
// Mocks of these would end with the first test.
Date.now = () => now;
globalThis.fetch = (async (url: string) => {
  await answers();
  const operator = Number(/session-(\d)\/status/.exec(url)![1]);
  if (!sessions[operator]!.runs) throw new Error("Nobody answers");
  return Response.json({ operator });
}) as typeof fetch;
mock.module("node:timers/promises", { namedExports: { setTimeout: pause } });
mock.module("./stale.ts", { namedExports: { isStale: () => false } });
mock.module("./owed.ts", { namedExports: { leftIn: async (flyby: ReturnType<typeof flybyOf>, _owes: object, app: string) => {
  await answers();
  assert.equal(places.get(app), flyby.operator, "each session knows its own contracts only");
  const open = (bets.get(app) ?? []).filter((end) => end > now).length;
  return open ? `${open} bets are open` : undefined;
} } });
mock.module("@flyby/sdk", { namedExports: {
  ...sdk, uploadCode: async () => "hash", lasting: async () => {}, openHub: () => hub, openRpc: () => ({ getSACBalance: async () => ({}), getLatestLedger: async () => (await answers(), { sequence: Math.floor(now / LEDGER_MS) }), getContractData: async (home: string) => { await answers(); if (isDown) throw new Error("fetch failed"); return toldOf(WASM, told.get(home)); } }),
  openFlyby: async (url: string) => {
    const operator = Number(url.at(-1));
    if (!sessions[operator]!.runs) throw new Error("Nobody answers");
    return flybyOf(operator);
  },
  deploy: async ({ operator }: { operator: number }) => {
    await answers();
    const app = new Uint8Array(32).fill(1).with(0, 50 + ++made % 200).with(1, Math.floor(made / 200));
    places.set(toBase58(app as never), operator);
    return app;
  },
} });
mock.module("./renew.ts", { namedExports: { renew: async () => {}, renewed: answers } });
const { launch } = await import("./launch.ts");

/** One computer with the files of both sessions. Without `shares`, each user of the app has a record, as in the counter. */
function world(t: TestContext, seed: number, shares = true, holds = shares, joins = true) {
  random = dice(seed);
  [now, pauses, made, fails, isDown] = [1e12, [], 0, 0, false];
  lentOut = new Map();
  [told, records, bets, places, closed, wrong] = [new Map(), new Map(), new Map(), new Map(), new Set(), []];
  sessions = Object.fromEntries([1, 2, 3].map((operator) => [operator, { runs: true, closing: false, takes: 5000, tells: true }]));
  const dir = mkdtempSync(join(tmpdir(), "launch-order-")), out = join(dir, "page/app.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fileOf = (operator: number) => join(dir, `app-${toBase58(address(100 + operator))}.json`);
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  t.mock.method(console, "error", (text: string) => void said.push(text));
  let code: number | undefined;
  t.mock.method(process, "exit", (its: number) => { code = its; throw new Error("exit"); });
  const read = (file: string) => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const running = new Map<number, number>();
  async function setUp(operator: number, ...flags: Flag[]) {
    running.set(operator, (running.get(operator) ?? 0) + 1);
    const takes = flags.includes("--keep-stellar"), before = read(fileOf(operator)).app, elsewhere = read(fileOf(3 - operator)), isMove = !before || read(fileOf(operator)).moved || !elsewhere.moved;
    // It may go on with the one it has.
    if (takes) closed.delete(before);
    class Home {
      id: string;
      constructor({ contractId }: { contractId: string }) { this.id = contractId; }
      call = (work: () => void) => ({ signAndSend: async () => {
        await answers();
        if (random() < fails) throw new Error("Stellar is busy");
        work();
        await answers();
        return { result: null };
      } });
      close = async () => this.call(() => {
        const its = held(this.id);
        if (!its) throw new Error("NotLent");
        if (its.operator !== operator && !takes) wrong.push(`${operator} closed the app of ${its.operator}`);
        its.rollback_from ??= Math.floor(now / LEDGER_MS) + HOUR;
        its.goes ??= now + sessions[its.operator]!.takes * random();
      });
      open = async (to: Lent) => this.call(() => {
        if (held(this.id)) throw new Error("AlreadyLent");
        records.set(this.id, { ...to, delegation: BigInt(++made) });
      });
      set_session = async (to: Lent) => this.call(() => void told.set(this.id, to));
      rollback = async () => this.call(() => {
        const its = held(this.id);
        if (!its) throw new Error("NotLent");
        if (now / LEDGER_MS < its.rollback_from!) throw new Error("TooEarly");
        if (sessions[its.operator]!.runs) wrong.push(`the app was taken back from ${its.operator}, which runs`);
        records.delete(this.id);
      });
    }
    const args = process.argv;
    process.argv = ["node", "deploy.ts", "--gateway", `http://session-${operator}`, "--dir", dir, "--out", out, ...flags];
    const going = launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: () => ({}), owes: holds ? async () => ({ parts: [] }) : undefined,
      deploy: async () => ({ signAndSend: async () => (await answers(), { result: { options: { contractId: StrKey.encodeContract(Buffer.alloc(32, 200 + ++made % 50)) } } }) }),
      join: !joins ? undefined : (home: Home, to: Lent) => shares ? home.open(to) : home.set_session(to),
      lends: shares ? { key: "table", close: (home: Home) => home.close(), rollback: (home: Home) => home.rollback() } : undefined,
    } as unknown as App<Home>);
    process.argv = args;
    const isDone = await going.then(() => true, (e: Error) => (e.message === "exit" || said.push(String(e)), false));
    running.set(operator, running.get(operator)! - 1);
    const [saved, page] = [read(fileOf(operator)), read(out)];
    const its = saved.home && held(saved.home);
    // One that has just lent it tells the page once the session has it.
    if (page.stopped && !running.get(page.operator) && its && its.operator === page.operator && toBase58(its.engine_app) === page.app) wrong.push(`the page of ${page.operator} says stopped, and it takes bets`);
    if (isDone && flags.includes("--stop") && its?.operator === operator) wrong.push(`${operator} said that it stopped, and it takes bets`);
    if (isDone && !flags.includes("--leave-open")) {
      // Those that it replaced, not the setup that it waited for, and the one on the session that it moved from.
      const gone = [saved.app !== before && (takes || flags.includes("--replace")) && before, takes && isMove && elsewhere.home === saved.home && elsewhere.app].filter(Boolean) as string[];
      for (const app of gone) {
        if ((bets.get(app) ?? []).some((end) => end > now)) wrong.push(`${app} was left with bets in it`);
        closed.add(app);
      }
    }
    return isDone;
  }
  const run = (operator: number, ...flags: Flag[]) => { code = undefined; return pass(setUp(operator, ...flags)); };
  /** `npm run dev`: whether it opens a page, new or not. */
  const dev = async (operator: number, ...flags: Flag[]) => (await run(operator, "--replace", ...flags)) || code === 3;
  const wait = (ms: number) => { now += ms; play(); };
  return {
    said, setUp, run, dev, wait, fileOf, out,
    /** Until those who bet on the session before have their money. */
    move: async (operator: number) => {
      for (let i = 0; !(await run(operator, "--keep-stellar")); i++) assert(i < 5, said.slice(-5).join("\n")), wait(60_000);
    },
    saved: (operator: number) => read(fileOf(operator)), page: () => read(out),
    /** Whose session takes bets now. */
    where: () => { play(); return [...records.keys()].map(held).filter((one) => !!one && !one.rollback_from).map((one) => one!.operator); },
    /** Its file says nothing of a move, as a copy from before. */
    forget: (operator: number) => { const { moved, lent, ...its } = read(fileOf(operator)); assert(moved > 0); writeFileSync(fileOf(operator), JSON.stringify({ ...its, lent: true })); },
    /** Its contracts are changed and built. */
    change: (operator: number) => { const its = read(fileOf(operator)); if (its.app) writeFileSync(fileOf(operator), JSON.stringify({ ...its, hash: "of other code", code: "of other code" })); },
  };
}

test("an app that moved to another session stays there, however often the old one's setup is run again, also while that one ends", async (t) => {
  const { run, dev, where, wait, said, page, move, forget } = world(t, 7);
  await run(1);
  assert.deepEqual(where(), [1]);
  await move(2);
  assert.deepEqual(where(), [2]);
  for (const closing of [false, true]) {
    sessions[1]!.closing = closing;
    for (let i = 0; i < 3; i++) {
      wait(1_200_000);
      assert(await run(1));
      // Its page's file is the other session's now.
      assert.deepEqual([where(), page().operator, page().stopped], [[2], 2, undefined]);
      await run(2);
      assert.deepEqual([where(), page().stopped], [[2], undefined]);
    }
  }
  assert(said.some((line) => /Another session has dice now/.test(line)));
  assert(!(await run(1, "--go-on")), "it doesn't");
  // Nor from one whose files were copied before the move, or that stops.
  forget(1);
  await run(1);
  assert.deepEqual(where(), [2]);
  // Also while its record is home, as that one was stopped.
  forget(1);
  sessions[1]!.closing = false;
  assert(await run(2, "--stop"));
  for (const setsUp of [run, dev]) {
    assert(await setsUp(1));
    assert.deepEqual([where(), page().stopped], [[], true]);
  }
  assert(said.some((line) => /another session may have had it last/.test(line)), said.slice(-9).join("\n"));
  await run(2, "--go-on");
  assert.deepEqual(where(), [2]);
  assert(await run(1, "--stop"));
  assert.deepEqual([where(), wrong], [[2], []]);
  // Told so, it takes it back.
  await move(1);
  await run(2);
  assert.deepEqual(where(), [], "it was stopped");
  await run(1, "--go-on");
  assert.deepEqual([where(), wrong], [[1], []], said.slice(-12).join("\n"));

});

test("a contract without a shared record knows the session that it was moved to last, however the setups take turns", async (t) => {
  for (let seed = 1; seed < 10; seed++) {
    const { setUp, run, change, saved, said } = world(t, seed, false);
    await run(1);
    const { home } = saved(1);
    const did: string[] = [];
    const knows = (at: number) => {
      const its = told.get(home)!;
      assert.deepEqual([saved(at).home, its.operator, toBase58(its.engine_app as never)], [home, at, saved(at).app], `seed ${seed}: ${did.join(", ")}\n${said.slice(-8).join("\n")}`);
    };
    for (const at of [2, 1, 2]) {
      did.push(`${at} --keep-stellar`);
      assert(await run(at, "--keep-stellar"));
      for (let i = 0; i < 4; i++) {
        const operator = random() < 0.5 ? 1 : 2;
        if (random() < 0.4) change(operator);
        // `npm run dev`, or the setup that comes every 20 minutes.
        const flags: Flag[] = random() < 0.5 && saved(operator).kept ? ["--replace"] : [];
        did.push(`${operator} ${flags.join(" ")}`);
        await pass(Promise.all([setUp(operator, ...flags), setUp(3 - operator)]));
        knows(at);
      }
    }
  }
});

test("a contract without a shared record stays with the session that Stellar names, whatever a copied file or a refused move says", async (t) => {
  const { run, saved, page, change, said, forget } = world(t, 7, false, true);
  await run(1);
  const { home } = saved(1);
  const knows = () => { const its = told.get(home)!; return [its.operator, toBase58(its.engine_app as never)]; };
  assert(await run(2, "--keep-stellar"));
  forget(1);
  change(1);
  assert(await run(1));
  assert.deepEqual(knows(), [2, saved(2).app]);
  forget(1);
  // Somebody uses the old one while this one is made.
  const told_ = told.set.bind(told), was = saved(2).app;
  told.set = (...its) => (bets.set(was, [now + 60_000]), told_(...its));
  assert(await run(1, "--keep-stellar"));
  told.set = told_;
  assert(said.includes(`In ${was}, on session 2: 1 bets are open`));
  assert(await run(2));
  assert.deepEqual(knows(), [1, saved(1).app]);
  // Players still have something there.
  bets.set(saved(1).app, [now + 600_000]);
  assert(!(await run(2, "--keep-stellar")));
  assert.match(said.at(-1)!, /1 bets are open/);
  assert.equal(saved(1).moved, undefined);
  now += 3_600_000;
  change(1);
  const { app } = saved(1);
  assert(await run(1, "--replace"));
  assert.notEqual(saved(1).app, app);
  assert.deepEqual([knows(), page().app], [[1, saved(1).app], saved(1).app]);
});

test("from a session that is gone an app is taken back after an hour, and from one that runs never", async (t) => {
  const { run, where, wait, said } = world(t, 3);
  await run(1);
  wait(60_000);
  sessions[1]!.runs = false;
  assert(!(await run(2, "--keep-stellar")));
  assert.match(said.join("\n"), /doesn't answer\. Run this again in (59|58|57|56) minutes, which takes it back/);
  wait(3_600_000);
  assert(!(await run(2, "--keep-stellar")), "nobody can tell what is left there");
  assert.match(said.at(-1)!, /Nobody can tell.*--leave-open$/);
  await run(2, "--keep-stellar", "--leave-open");
  assert.deepEqual([where(), wrong], [[2], []]);
  // This one runs, but doesn't let go of it.
  sessions[1]!.runs = true;
  sessions[2]!.takes = Infinity;
  assert(!(await run(1, "--keep-stellar")));
  wait(7_200_000);
  assert(!(await run(1, "--keep-stellar")));
  assert.match(said.join("\n"), /hasn't let go of it yet/);
  assert.deepEqual(wrong, []);
});

test("a move that comes while the old session's setup lends the record finds the bets there", async (t) => {
  for (let seed = 5; seed < 12; seed++) {
    const { setUp, run, move } = world(t, seed);
    await pass(Promise.all([setUp(1), pause(seed * 500).then(() => setUp(2, "--keep-stellar"))]));
    await move(2);
    assert.deepEqual(wrong, [], `seed ${seed}`);
  }
});

test("a session that said nowhere where it runs is found where its setup found it", async (t) => {
  const { run, where, said, move } = world(t, 4);
  sessions[1]!.tells = false;
  await run(1);
  await move(2);
  assert.deepEqual([where(), wrong, said.filter((line) => /Nobody can tell/.test(line))], [[2], [], []]);
});

test("a stop is only told once it's true, and holds over a move", async (t) => {
  const { run, where, page, said, move } = world(t, 5);
  await run(1);
  sessions[1]!.takes = Infinity;
  assert(!(await run(1, "--stop")));
  assert.match(said.at(-1)!, /was asked to stop, but bets may still be taken/);
  assert.equal(page().stopped, undefined);
  records.values().next().value!.goes = now;
  assert(await run(1));
  assert.deepEqual([where(), page().stopped], [[], true]);
  await move(2);
  assert.deepEqual([where(), page().stopped], [[], true]);
  await run(2, "--go-on");
  assert.deepEqual([where(), page().stopped, wrong], [[2], undefined, []]);
});

test("--go-on fails if another session's setup takes the app while it waits, and otherwise the app goes on here", async (t) => {
  const ends = new Set<string>();
  for (let seed = 1; seed <= 12; seed++) {
    const { run, setUp, where, page, saved, said, change } = world(t, seed);
    await run(1);
    // Its record is home, and the move to the other session ends before that one has it. The next setup there goes on with it.
    records.clear();
    bets.clear();
    fails = 1;
    assert(!(await run(2, "--keep-stellar")));
    fails = 0;
    assert(saved(2).app && !saved(2).lent);
    const theirs = seed % 4 ? [pause(random() * 60_000).then(() => setUp(2))] : [];
    const [isDone] = await pass(Promise.all([pause(random() * 60_000).then(() => setUp(1, "--go-on")), ...theirs]));
    if (!isDone) assert(said.some((line) => line.startsWith("Another session has dice now, so it doesn't go on here.")), said.join("\n"));
    assert.deepEqual([where(), page().operator, wrong], [[isDone ? 1 : 2], isDone ? 1 : 2, []], `seed ${seed}\n${said.join("\n")}`);
    ends.add(`${theirs.length} ${isDone}`);
    if (isDone) continue;
    // All goes on in the session that took it.
    for (const [flag, at] of [[undefined, [2]], ["--stop", []], [undefined, []], ["--go-on", [2]], [undefined, [2]]] as const) {
      assert(await run(2, ...(flag ? [flag] : [])));
      assert.deepEqual([where(), wrong], [at, []], `seed ${seed}, then ${flag}`);
    }
    // Nobody bets while it's replaced.
    bets.clear();
    random = () => 0;
    change(2);
    assert(await run(2, "--replace"));
    assert.deepEqual([where(), saved(2).lent], [[2], true]);
  }
  // Alone it always works, and beside another one both can come first.
  assert.deepEqual([...ends].sort(), ["0 true", "1 false", "1 true"]);
});

test("in any order, and with setups at the same time, nobody bets where they may not, and the app goes on where it's told to", async (t) => {
  const until = Number(process.env.RUNS ?? 25);
  for (let seed = Number(process.env.SEED ?? 1), last = seed + until; seed < last; seed++) {
    const { setUp, run, where, change, wait, saved, said } = world(t, seed);
    fails = 0.1;
    const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
    const did: string[] = [];
    /** Which session is to have it, whether it has to be told so again as that was refused, and which contracts on Stellar are to take no bets. */
    let at = 1, isRefused = false;
    const stopped = new Map<string, "yes" | "maybe">();
    await run(1);
    for (let i = 0; i < 12; i++) {
      const operator = pick([1, 1, 2]), other = 3 - operator;
      const flags = pick<Flag[]>([[], [], ["--stop"], ["--go-on"], ["--replace"], ["--replace", "--leave-open"], ["--keep-stellar"], ["--keep-stellar", "--leave-open"]]);
      // It has the app only after a move.
      if (!saved(operator).app && !flags.includes("--keep-stellar")) continue;
      if (random() < 0.3) change(operator);
      did.push(`${operator} ${flags.join(" ")}`);
      sessions[operator]!.takes = pick([5000, 5000, 60_000, 300_000]);
      const { home } = saved(operator);
      // The one that is told something, and those that come every 20 minutes.
      const all = [setUp(operator, ...flags), ...[operator, other].filter((one) => saved(one).app && random() < 0.6).map((one) => pause(random() * 30_000).then(() => setUp(one)))];
      const [isDone] = await pass(Promise.all(all));
      if (flags.includes("--keep-stellar") || (flags.includes("--go-on") && saved(operator).stopped === false)) [at, isRefused] = [operator, !isDone];
      // With a new one on Stellar, which a move that never came about knows nothing of.
      if (saved(operator).home !== home && flags.includes("--replace")) {
        if (operator === at || !saved(other).app) [at, isRefused] = [operator, false];
        if (stopped.has(home)) stopped.set(home, "maybe");
      }
      // It may not have got to the other one yet, and then a stop goes along. Of one that it left, only if it goes back there.
      if (flags.includes("--stop")) stopped.set(home, operator === at || !saved(at).app || saved(at).moved ? "yes" : stopped.get(home) ?? "maybe");
      if (flags.includes("--go-on") && saved(operator).stopped === false) saved(other).stopped ? stopped.set(home, "maybe") : stopped.delete(home);
      assert.deepEqual(wrong, [], `seed ${seed}: ${did.join(", ")}\n${said.slice(-12).join("\n")}`);
      if (random() < 0.5) wait(random() * 1_200_000);
    }
    // A move or a replacement that was refused is done again, and time passes.
    for (const operator of [1, 2]) sessions[operator]!.takes = 5000;
    fails = 0;
    wait(600_000);
    for (let i = 0; i < 3 && saved(at).replacing; i++) await run(at, "--replace"), wait(600_000);
    for (let i = 0; i < 3 && isRefused; i++) {
      isRefused = !(await run(at, "--keep-stellar"));
      // Another contract there goes on taking bets until it's told not to.
      if (isRefused && said.at(-1)!.includes("which the page shows")) await run(3 - at, "--stop");
      wait(600_000);
    }
    for (const operator of [1, 2, 1, 2]) if (saved(operator).app) await run(operator), wait(600_000);
    const its = saved(at);
    const now = its.home && held(its.home);
    const expected: unknown[] = { yes: [undefined], maybe: [undefined, at], no: [at] }[stopped.get(its.home) ?? "no"];
    assert(expected.includes(now?.operator) && !wrong.length, `seed ${seed}: ${did.join(", ")}; ${JSON.stringify([saved(1), saved(2)].map(({ stellar, engine, before, ...rest }) => rest))}\n${said.slice(-20).join("\n")}`);
  }
});

test("a move that's refused is refused for the same bets the next time, whichever of the sessions before is asked about", async (t) => {
  const { run, move, wait, forget, saved, fileOf, said } = world(t, 5);
  await run(1);
  await move(2);
  // Neither file says which of the two had it last, as before a setup wrote that down.
  forget(1);
  utimesSync(fileOf(1), 1000, 1000);
  bets.set(saved(2).app, [now + 200_000]);
  for (let i = 0; i < 3; i++) {
    const before = said.length;
    assert.equal(await run(3, "--keep-stellar"), false);
    assert.match(said.slice(before).join("\n"), new RegExp(`Not moving dice here from ${saved(2).app} on session 2\\. \\d+ bets are open`));
  }
  wait(300_000);
  assert.equal(await run(3, "--keep-stellar"), true);
  assert.deepEqual(saved(3).before.map(({ app }: { app: string }) => app), [saved(2).app]);
});

test("while Stellar doesn't answer, the session before leaves the page's file as it is, and one that is wrong is put right by the session that has the app", async (t) => {
  for (const shares of [true, false]) {
    const { run, move, page, saved, out } = world(t, 9, shares);
    await run(1);
    await move(2);
    isDown = true;
    assert.equal(await run(1), true);
    isDown = false;
    assert.deepEqual([page().operator, page().app], [2, saved(2).app]);
    writeFileSync(out, JSON.stringify({ ...page(), operator: 1, app: saved(1).app }));
    await run(1);
    await run(2);
    assert.deepEqual([page().operator, page().app, page().stopped], [2, saved(2).app, undefined]);
  }
});

/** The counter, a budget, and one like it that is told of its session. */
const KINDS = { counter: [false, false], budget: [false, true, false], stream: [false, true] } as const;

test("what users have in the contract on the session before keeps it on the page, unless told to leave it there, and then it's told where", async (t) => {
  for (const [name, kind] of Object.entries(KINDS)) for (const what of ["records", "money"] as const) {
    if (what === "money" && !kind[1]) continue;
    const { run, dev, saved, page, said, change } = world(t, 11, ...kind);
    await run(1);
    const { home, app } = saved(1);
    if (what === "records") lentOut.set(`1 ${home}`, 3);
    else bets.set(app, [now + 1e9]);
    const says = what === "records" ? new RegExp(`3 records of ${home} are still on session 1`) : /1 bets are open/;
    // npm run dev opens the page of the counter, to bring them home.
    assert.equal(await dev(2), !kind[1], name);
    assert.equal(await run(2, "--replace"), false, "whoever puts it online doesn't go on");
    assert.match(said.at(-1)!, says);
    assert.match(said.at(-1)!, /--replace --leave-open(\. This is its page\.)?$/);
    assert.equal(await run(2), false, "start.ts goes on without it");
    assert.deepEqual([page().app, saved(2).app, saved(2).home], [app, undefined, undefined]);
    said.length = 0;
    assert(await run(2, "--replace", "--leave-open"));
    assert(said.some((line) => says.test(line) && line.endsWith(`The page showed ${home} on Stellar and ${app} on session 1 until now.`)), said.join("\n"));
    assert.deepEqual([page().app, saved(2).before], [saved(2).app, [{ home, app, operator: 1 }]]);
    // The same the other way round, with a setup that has its contracts already.
    if (what === "money") bets.set(saved(2).app, [now + 1e9]);
    else lentOut.set(`2 ${saved(2).home}`, 1);
    assert.equal(await run(1), false);
    assert(said.at(-1)!.includes(`Until then nobody pays for what this session's own contracts store, ${home} on Stellar and ${app} on the session, and a restart doesn't start their program. An app's folder`));
    assert.match(said.at(-1)!, /An app's folder belongs to one session at a time, and one beside it needs a copy of the project\. To leave/);
    assert.deepEqual([page().app, saved(1).app], [saved(2).app, app]);
    assert(await run(2));
    // What another session has says nothing of the contract that is replaced on this one.
    bets.clear();
    lentOut.delete(`2 ${saved(2).home}`);
    change(2);
    const before = saved(2).app;
    assert(await run(2, "--replace"));
    assert.notEqual(page().app, before);
  }
});

test("a new session takes one step where nobody has anything left, also if the one before has ended", async (t) => {
  for (const [name, kind] of Object.entries(KINDS)) for (const runs of [true, false]) {
    const { run, saved, page, said } = world(t, 12, ...kind);
    await run(1);
    sessions[1]!.runs = runs;
    assert(await run(2, "--replace"), `${name}\n${said.join("\n")}`);
    assert.deepEqual([page().operator, page().app], [2, saved(2).app]);
    // Whether there was money in it nobody can tell any more.
    assert.equal(said.some((line) => /its session doesn't answer\. That stays there\. The page showed/.test(line)), !runs && kind[1]);
    assert.equal(saved(2).before?.length, !runs && kind[1] ? 1 : undefined);
  }
});

test("an app that has moved leaves the page's file to the session it's on, whatever is run on the one before, until it's moved back", async (t) => {
  for (const [name, kind] of Object.entries(KINDS)) {
    const { run, dev, saved, page, said, change, move } = world(t, 13, ...kind);
    await run(1);
    await move(2);
    const home = saved(1).home, leaves = async () => {
      for (const setsUp of [run, dev, (at: number) => dev(at, "--leave-open")]) {
        const { app } = saved(1);
        assert(await setsUp(1));
        assert.deepEqual([page().operator, page().app, saved(1).app, saved(1).home], [2, saved(2).app, app, home], name);
      }
    };
    await leaves();
    change(1);
    // Those on the session that it left don't count here, nor the other way round.
    lentOut.set(`1 ${home}`, 3);
    await leaves();
    // Both contracts are new there.
    change(2);
    assert(await run(2, "--replace", "--leave-open"));
    assert.notEqual(page().home, home);
    await leaves();
    for (const what of kind[1] ? ["money", "records"] : ["records"]) {
      if (what === "money") bets.set(saved(2).app, [now + 1e9]);
      else bets.clear(), lentOut.set(`2 ${saved(2).home}`, 3);
      assert.equal(await run(1, "--keep-stellar"), false);
      assert.match(said.at(-1)!, what === "money" ? /which the page shows\. 1 bets are open/ : new RegExp(`3 records of ${saved(2).home} are still on session 2`));
      assert.equal(page().app, saved(2).app);
    }
    assert(await run(1, "--keep-stellar", "--leave-open"));
    assert(said.some((line) => line.includes(`3 records of ${home} are still on session 1`)));
    assert.deepEqual([page().operator, page().app, page().home], [1, saved(1).app, home]);
    assert(await run(1));
  }
});

test("npm run dev replaces no contract on the session while records are lent to it, also if the one on Stellar was kept, and --keep-stellar tells of them", async (t) => {
  const { run, dev, saved, page, said, change } = world(t, 14, false);
  await run(1);
  await run(1, "--keep-stellar");
  const { home, app } = saved(1);
  lentOut.set(`1 ${home}`, 3);
  change(1);
  assert(await dev(1));
  assert.deepEqual([page().app, saved(1).app], [app, app]);
  // Not --replace, which would make a new one on Stellar too.
  assert.match(said.at(-1)!, /3 records of .* To leave it to them there, .*page\/app\.json --keep-stellar --leave-open\. This is its page\.$/);
  said.length = 0;
  assert(await run(1, "--keep-stellar"));
  assert.notEqual(page().app, app);
  assert(said.some((line) => line.includes(`3 records of ${home}`)));
});

test("a third session's setup also asks for the records that a move left on the first", async (t) => {
  for (const [name, kind] of Object.entries(KINDS)) {
    const { run, saved, page, said, move } = world(t, 15, ...kind);
    await run(1);
    const { home, app } = saved(1);
    lentOut.set(`1 ${home}`, 3);
    await move(2);
    assert.deepEqual(saved(2).before, [{ hash: saved(1).hash, home, app, operator: 1 }]);
    lentOut.set(`2 ${home}`, 1);
    assert.equal(await run(3), false, name);
    assert.match(said.at(-1)!, new RegExp(`A record of ${home} is still on session 2\\. 3 records of ${home} are still on session 1`));
    lentOut.delete(`2 ${home}`);
    assert.equal(await run(3), false);
    assert.deepEqual([page().home, saved(3).home], [home, undefined]);
    said.length = 0;
    assert(await run(3, "--leave-open"));
    assert(said.some((line) => line.startsWith(`3 records of ${home} are still on session 1. That stays there.`)));
    assert.deepEqual([page().app, saved(3).before], [saved(3).app, [{ home, app: saved(2).app, operator: 2 }]]);
  }
});

test("after a move back that the session's own old contract holds up, --go-on lets bets in there again", async (t) => {
  const { run, wait, where, page, saved, said, change, move } = world(t, 16);
  await run(1);
  await move(2);
  bets.set(saved(1).app, [now + 1e9]);
  change(1);
  // Those who bet on the session before come first.
  for (let i = 0; i < 5 && !said.at(-1)!.startsWith("Not replacing"); i++) assert.equal(await run(1, "--keep-stellar"), false), wait(600_000);
  assert.match(said.at(-1)!, /^Not replacing .* or with --go-on instead/);
  // Nobody can bet, and the page says so.
  assert.deepEqual([where(), page().app, page().stopped], [[], saved(1).app, true]);
  assert(await run(1, "--go-on"));
  assert.deepEqual([where(), page().stopped, wrong], [[1], undefined, []]);
});

test("a session whose page shows another one's contracts stops its bets, and the page stays", async (t) => {
  const { run, where, page, saved, said, fileOf, wait } = world(t, 17);
  await run(1);
  const { app } = saved(1);
  assert(await run(2, "--replace", "--leave-open"), said.at(-1));
  bets.set(saved(2).app, [now + 1e9]);
  bets.set(app, []);
  assert.deepEqual(where().sort(), [1, 2]);
  assert(await run(1, "--stop"), said.at(-1));
  wait(600_000);
  assert.deepEqual([where(), page().app, page().stopped, saved(1).app, saved(1).stopped], [[2], saved(2).app, undefined, app, true]);
  assert(await run(1, "--go-on", "--out", `${dirname(fileOf(1))}/own/other.json`), said.at(-1));
  assert.deepEqual([where().sort(), page().app, wrong], [[1, 2], saved(2).app, []]);
});

test("a move back that the session's own old contract holds up leaves the page with the other session", async (t) => {
  for (const kind of [KINDS.budget, KINDS.stream]) {
    const { run, dev, saved, page, said, change, move } = world(t, 16, ...kind);
    await run(1);
    const { home, app } = saved(1);
    await move(2);
    bets.set(app, [now + 1e9]);
    change(1);
    const stays = () => assert.deepEqual([page().operator, page().app, page().old], [2, saved(2).app, undefined]);
    assert.equal(await run(1, "--keep-stellar"), false);
    assert.match(said.at(-1)!, /^Not replacing .* 1 bets are open/);
    stays();
    // Without `join` nothing on Stellar says whose the app is.
    if (kind === KINDS.stream) for (const setsUp of [run, dev]) {
      assert(await setsUp(1));
      stays();
      assert.equal(told.get(home)!.operator, 2);
    }
    bets.clear();
    assert(await run(1, "--keep-stellar"));
    assert.notEqual(saved(1).app, app);
    assert(await run(2));
    assert.deepEqual([page().operator, page().app, saved(1).moved], [1, saved(1).app, undefined]);
  }
});

test("a contract that the page leaves is written down, also if this session's own old one then holds the setup up", async (t) => {
  const { run, saved, page, change } = world(t, 18, ...KINDS.budget);
  await run(1);
  assert(await run(2, "--replace", "--leave-open"));
  bets.set(saved(1).app, [now + 1e9]);
  sessions[2]!.runs = false;
  change(1);
  assert.equal(await run(1, "--replace"), false);
  assert.equal(page().app, saved(1).app);
  assert.deepEqual(saved(1).before, [{ home: saved(2).home, app: saved(2).app, operator: 2 }]);
});
