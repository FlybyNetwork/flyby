// The gateway is killed without warning, again and again, while people use it.
// Needs a local Stellar network; see NETWORKS.local in the SDK.
// With TRIMS=20, and FLYBY_ENGINE for an engine that can, it also goes on until old blocks went that many times, with a kill
// and a count of all money each time, and then checks the session as a witness does: its first blocks, and all since its newest
// state. After each of them it writes a line to flyby-trims.txt in the folder for temporary files.

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import {
  clientOptions,
  deploy,
  engineAddress,
  type Flyby,
  friendbot,
  gas,
  NETWORKS,
  oldestKept,
  openFlyby,
  openHub,
  openRpc,
  readBacking,
  run,
  toEngine,
  TOKEN,
} from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";
import type { Block } from "../src/journal.ts";
import { Seen, startMember, whole } from "../src/member.ts";
import { XLM_LOW } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { type Compared, ENDS, verdict } from "../src/verdict.ts";
import { witness } from "../src/witness.ts";
import { keysIn, stocked } from "./stocked.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const URL = "http://127.0.0.1:9640";
const main = join(import.meta.dirname, "../src/main.ts");
let gateway: ChildProcess;
let log = "";
let ending = false;
let since = 0;
const TRIMS = Number(process.env.TRIMS ?? 0);
/** Blocks are kept for 36 seconds, and let go in parts of a second and a half. */
const KEEPS = TRIMS ? ["--keep-hours", "0.01"] : [];
/** Some blocks as the session gave them before they went, by height. */
const live = new Map<number, Block>();
/** What the faucet gave to those who only play. */
let given = 0n;

/** What the session gives of its blocks from one on. */
async function givenFrom(height: number) {
  const ask = async (from: number, call = 0): Promise<Block[]> => {
    const answer = await fetch(`${URL}/blocks?from=${from}&call=${call}`);
    assert.equal(answer.status, 200, `block ${from}`);
    return answer.json();
  };
  return whole(await ask(height), ask);
}

/** Like Docker, starts the gateway again whenever it stops. */
function launch() {
  gateway = spawn("node", [main, "--dir", dir, "--port", "9640", ...KEEPS], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const out of [gateway.stdout!, gateway.stderr!]) {
    out.on("data", (d) => (log = (log + d).slice(-4000)));
  }
  gateway.once("exit", () => !ending && launch());
}

async function start(): Promise<Flyby> {
  for (const end = Date.now() + 90_000; Date.now() < end; await sleep(100)) {
    try {
      return await openFlyby(URL);
    } catch {}
  }
  throw new Error(`The gateway did not start:\n${log}`);
}

async function kill(engineToo: boolean) {
  const gone = new Promise((done) => gateway.once("exit", done));
  gateway.kill("SIGKILL");
  if (engineToo) {
    const found = execFileSync("pgrep", ["-f", "--", `--data-dir ${dir}/chain( |$)`], { encoding: "utf8" });
    for (const pid of found.trim().split("\n")) process.kill(Number(pid), "SIGKILL");
  }
  await gone;
}

after(async () => {
  ending = true;
  if (gateway.exitCode === null && gateway.signalCode === null) {
    const gone = new Promise((done) => gateway.once("exit", done));
    gateway.kill("SIGINT");
    await gone;
  }
  rmSync(dir, { recursive: true, force: true });
});

async function until(what: string, met: () => Promise<boolean>, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; !(await met()); await sleep(200)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}:\n${log}`);
  }
}

const held = async ({ client, status }: Flyby, addr: ContractAddress) =>
  (await ERC20.v0_1.getBalanceOf.view({ client, address: engineAddress(status.tokens[0]!.engine), args: { addr } })).value;
const inFaucet = (flyby: Flyby) => held(flyby, flyby.wallet(Buffer.from(keysIn(dir).engine, "hex")).account.address);

test("kills at any moment lose nothing and repeat nothing", async (t) => {
  const alice = Keypair.random();
  const user = alice.publicKey();
  await friendbot(net, user);
  const seed = randomBytes(32);
  since = (await openRpc(net).getLatestLedger()).sequence;
  launch();
  let flyby = await start();
  const { hub: hubId, operator, port, tasks, random, tokens } = flyby.status;
  const token = tokens[0]!;
  const tokenAt = engineAddress(token.engine);
  let wallet = flyby.wallet(seed);
  const me = wallet.account.address;
  await flyby.faucet(me);

  const wasmHash = await uploadCode(net, alice, "flyby_counter");
  const made = await Counter.deploy({ hub: hubId, owner: user }, { ...clientOptions(net, alice), wasmHash });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const counter = new Counter({ ...clientOptions(net, alice), contractId: (await made.signAndSend()).result.options.contractId });
  const game = await deploy(wallet, engineCode("flyby_counter"), 50n * TOKEN, (at) =>
    EngineCounter.v0_1.initialize.invocation(at, gas(), {
      config: {
        port: engineAddress(port),
        home: toEngine(counter.options.contractId),
        tasks: engineAddress(tasks),
        random: engineAddress(random),
      },
    }),
  );
  await (await counter.set_session({ operator, engine_app: Buffer.from(game) })).signAndSend();
  const delegation = (await (await counter.delegate({ user, player: me })).signAndSend()).result.unwrap();

  const hub = openHub(net, hubId, alice);
  let deposited = 0n;
  let playing = true;
  t.after(() => (playing = false));
  const { increment, commit, count } = EngineCounter.v0_1;
  let paused = false;
  let [times, outs] = [0n, 0n];
  const deposits = (async () => {
    while (playing) {
      if (paused) {
        await sleep(50);
        continue;
      }
      // Each has an amount of its own, like each cash-out below, so one that's lost never makes up for one that comes twice. Alice's
      // 10,000 last for hours.
      const args = { from: user, operator, token: token.stellar, player: me, amount: TOKEN / 2n + ++times };
      (await (await hub.deposit(args)).signAndSend()).result.unwrap();
      deposited += args.amount;
    }
  })();
  const play = (async () => {
    // Calls fail while the gateway is away. What did land is read back at the end.
    while (playing) {
      if (paused) await sleep(50);
      else for (const call of [
        increment.invocation(game, gas(), { delegation }),
        commit.invocation(game, gas(), { delegation }),
        FlybyToken.v0_1.exit.invocation(tokenAt, gas(), { to: toEngine(user), amount: TOKEN / 10n + ++outs }),
      ]) {
        await run(wallet, call, undefined, 2000).catch(() => sleep(50));
      }
    }
  })();

  for (const [seconds, engineToo] of [[3, false], [0.7, false], [2, true], [0.3, false], [1.5, true]] as const) {
    await sleep(seconds * 1000);
    await kill(engineToo);
    flyby = await start();
    wallet = flyby.wallet(seed);
  }
  const balance = () => held(flyby, me);
  const pool = async () => (await hub.pool({ operator, token: token.stellar })).result;
  const allThere = () => until("every token accounted for", async () => {
    const [{ deposited: into, paid }, stock] = [await pool(), await stocked(flyby.status, dir, since)];
    // Nobody asked the faucet for any, so all that it brought is still there.
    return into === deposited + stock.amount && (await inFaucet(flyby)) === stock.amount && (await balance()) + paid === deposited;
  }, 180);
  const oldest = async () => (await (await fetch(`${URL}/status`)).json()).oldestBlock as number;
  for (let [i, last] = [0, 1]; i < TRIMS; i++) {
    let now = last;
    await until("old blocks to go", async () => (now = await oldest().catch(() => 0)) > last, 300);
    t.diagnostic(`The oldest block is ${now}`);
    last = now;
    for (let next = now; next < now + 500; next += 1) {
      if (!live.has(next)) for (const block of await givenFrom(next)) live.set(block.height, block);
    }
    await sleep(Math.random() * 3000);
    await kill(i % 2 === 1);
    flyby = await start();
    wallet = flyby.wallet(seed);
    paused = true;
    await allThere();
    const { paid } = await pool();
    appendFileSync(join(tmpdir(), "flyby-trims.txt"), `${new Date().toISOString()} ${dir}: ${i + 1} of ${TRIMS}, the oldest block is ${now}. ${i % 2 ? "Engine and gateway" : "The gateway"} killed. Of ${deposited} in ${times} deposits ${paid} went out, and the player has the rest\n`);
    paused = false;
  }
  const taps = async () =>
    (await count.view({ client: flyby.client, address: game, args: { delegation } })).value;
  await until("some more play", async () => (await taps().catch(() => 0n)) > 20n, 240);
  playing = false;
  await Promise.all([deposits, play]);
  await run(wallet, commit.invocation(game, gas(), { delegation }));

  const engineCount = await taps();
  await until("the last commit", async () => (await counter.count({ user })).result.unwrap() === engineCount);

  await allThere();
  const { paid } = await pool();
  assert(paid > 0n);
  await sleep(3000);
  assert.deepEqual((await pool()).paid, paid);
  assert.equal((await balance()) + paid, deposited);
});

test("old blocks that went can still be checked, from the first one or from a state", { skip: !TRIMS }, async (t) => {
  // The engine writes down its first state after some thousand blocks.
  const hasState = async () => (await fetch(`${URL}/state`)).ok;
  if (!(await hasState())) {
    const flyby = await openFlyby(URL);
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    let playing = true;
    const players = Array.from({ length: 6 }, async () => {
      const wallet = flyby.wallet(randomBytes(32)), { address } = wallet.account;
      await flyby.faucet(address, undefined, undefined, 1);
      given += TOKEN;
      const call = ERC20.v0_1.transfer.invocation(token, gas(), { receiver: address, amount: 1n });
      while (playing) await run(wallet, call, undefined, 3000).catch(() => sleep(100));
    });
    await until("a state", hasState, 1200).finally(() => (playing = false));
    await Promise.all(players);
  }
  const { block: tip, oldestBlock, keepHours, hoursLeft } = await (await fetch(`${URL}/status`)).json();
  assert(oldestBlock > 1);
  assert.deepEqual([keepHours, hoursLeft], [0.01, undefined]);
  for (let next = 1; next < tip; ) {
    const answer = await fetch(`${URL}/blocks?from=${next}`);
    assert.equal(answer.status, 200, `block ${next}`);
    const [first, ...more]: Block[] = await answer.json();
    assert.equal(first!.height, next);
    for (const [i, { height }] of more.entries()) assert.equal(height, next + 1 + i);
    next += 1 + more.length;
  }
  const left = new Set(live.keys());
  assert(left.size > 500);
  for (const height of left) {
    for (const block of await givenFrom(height)) {
      if (left.delete(block.height)) assert.deepEqual(block, live.get(block.height));
    }
  }
  // Somebody whose page was closed all the while asks what became of a call.
  const flyby = await openFlyby(URL);
  // The engine keeps its newest 2048 blocks in any case.
  const gone = Math.min(oldestBlock, tip - 2048) - 1;
  assert(gone > 2);
  for (const blockHeight of [2n, BigInt(gone)]) {
    await assert.rejects(
      flyby.client.getEvents({ filters: [{ addresses: [engineAddress(flyby.status.port)] }], limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight } } }),
      (e) => Number(oldestKept(e)) > gone,
    );
  }
  // The session goes on meanwhile and writes down newer states, so the check that begins with the newest comes first.
  for (const recent of [true, false]) {
    const { block } = await (await fetch(`${URL}/status`)).json();
    const folder = mkdtempSync(join(tmpdir(), "flyby-witness-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    let done: Compared | undefined;
    const began = Date.now();
    await witness({ session: `${URL}/`, dir: folder, port: 9642, stellar: net, upTo: recent ? block - 1 : Math.min(tip - 1, 20_000), recent, say: (text) => t.diagnostic(text), onCompared: (now) => (done = now) }, AbortSignal.timeout(3_600_000));
    t.diagnostic(`${Math.round((Date.now() - began) / 1000)} s: ${verdict(done).text}`);
    assert.equal(verdict(done).code, ENDS.right);
    assert.equal(!!done!.from, recent);
  }
  const folder = mkdtempSync(join(tmpdir(), "flyby-member-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let begun = 0;
  // The second time it goes on in the folder that the first one left.
  for (const recent of [true, false]) {
    const member = await startMember({
      session: `${URL}/`, dir: folder, host: "127.0.0.1", port: 9642, recent, stellar: net,
      report: (event: { kind?: string; block?: number }) => event.kind === "begins" && (begun = event.block!),
      onExit: (why) => t.diagnostic(why),
    });
    try {
      const at = async () => (await (await fetch(`${member.url}status`)).json()) as { state: string; block: number };
      let from = 0;
      await until("a member to watch", async () => begun > 1 && (await at()).state === "watching" && (from = (await at()).block) >= begun, 60);
      await flyby.faucet(flyby.wallet(randomBytes(32)).account.address);
      await until("a member to run more blocks", async () => (await at()).block > from, 60);
    } finally {
      await member.stop();
    }
  }
  // Its folder may have lost something, so it is made again at the same state. Only if that differs too the session is blamed, and it doesn't begin for ever.
  const seen = new Seen(join(folder, "seen.db")), { height } = seen, { fetch: ask } = globalThis;
  seen.close();
  const otherHash = toBase58(randomBytes(32) as Uint8Array as Parameters<typeof toBase58>[0]);
  const altered = t.mock.method(globalThis, "fetch", async (...what: Parameters<typeof fetch>) => {
    const answer = await ask(...what);
    if (!/\/blocks\?/.test(String(what[0])) || !answer.ok) return answer;
    const blocks: Block[] = await answer.json();
    return new Response(JSON.stringify(blocks.map((b) => (b.height > height ? { ...b, storageHash: otherHash } : b))), { headers: { "newest-block": answer.headers.get("newest-block") ?? "" } });
  });
  for (const isOld of [true, false]) {
    let isBlamed = false;
    const member = await startMember({
      session: `${URL}/`, dir: folder, host: "127.0.0.1", port: 9642, recent: true, stellar: net,
      report: (event: { kind?: string }) => (isBlamed ||= event.kind === "disagrees"), onExit: (why) => t.diagnostic(why),
    });
    await until("the difference", async () => !!member.why, 120).finally(() => member.stop());
    assert.match(member.why!, /another state/);
    assert.equal(/may have lost something/.test(member.why!), isOld);
    assert.equal(isBlamed, !isOld);
  }
  altered.mock.restore();
});

test("a kill in the middle of a refill leaves the faucet all that it brought", async () => {
  let flyby = await start();
  let handed = given;
  for (const engineToo of [false, true]) {
    // Until it is caught with a deposit that Stellar has and the session does not.
    for (let caught = false, tries = 0; !caught; tries++) {
      assert(tries < 20, "every refill was over too soon");
      await until("the faucet to have some", async () => (await inFaucet(flyby)) >= 1000n * TOKEN, 150);
      const { times } = await stocked(flyby.status, dir, since);
      let now = await stocked(flyby.status, dir, since);
      for (const end = Date.now() + 180_000; now.times === times; now = await stocked(flyby.status, dir, since)) {
        assert(Date.now() < end, `No refill:\n${log}`);
        if ((await inFaucet(flyby)) < 4500n * TOKEN) continue;
        const who = flyby.wallet(randomBytes(32)).account.address;
        const came = await flyby.faucet(who, undefined, 1, 1000);
        const due = came ? 1000n * TOKEN : 0n;
        // The engine can tell of it a moment later.
        await until("what the faucet said it gave", async () => (await held(flyby, who)) === due);
        handed += due;
      }
      const due = await FlybyPort.v0_1.nextArrival.view({ client: flyby.client, address: engineAddress(flyby.status.port) });
      caught = due.value <= now.last;
      await kill(engineToo);
      flyby = await start();
    }
  }
  assert(handed > given);
  const whole = async () => (await stocked(flyby.status, dir, since)).amount === handed + (await inFaucet(flyby));
  // With this much it orders no more, so nothing is on its way.
  await until("the faucet to be full", async () => (await inFaucet(flyby)) >= XLM_LOW, 400);
  await until("all that came to be handed out or left", whole);
  // Nothing comes twice later either.
  await sleep(5000);
  assert(await whole());
  const [backing] = await readBacking(flyby.status, flyby.client);
  assert.equal(backing!.held, backing!.owed);
});
