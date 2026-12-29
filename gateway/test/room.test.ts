// The games that keep a room on Stellar set themselves up once, and find it all again on every later start.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, type Flyby, NETWORKS, openFlyby, readOptions } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/standings/index.js";
import { startHost as startOutgrow } from "../../apps/outgrow/host/host.ts";
import { Outgrow } from "../../apps/outgrow/src/outgrow.ts";
import { best, Cell } from "../../apps/outgrow/src/game.ts";
import { readRounds } from "../../apps/outgrow/src/rounds.ts";
import { STAKE, STILL } from "../../apps/outgrow/src/rules.ts";
import { closeRoom, type Room } from "../../apps/room.ts";
import { startHost as startHoldfast } from "../../apps/holdfast/host/host.ts";

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
let gateway: ChildProcess, flyby: Flyby;

async function open(...options: string[]) {
  gateway = spawn("node", [join(import.meta.dirname, "../src/main.ts"), "--dir", dir, "--port", "9642", ...options], { stdio: "ignore" });
  for (const end = Date.now() + 180_000; ; await sleep(200)) {
    const opened = await openFlyby("http://127.0.0.1:9642").catch((e) => {
      if (Date.now() > end || gateway.exitCode !== null) throw e;
    });
    if (opened) return void (flyby = opened);
  }
}
async function close() {
  if (gateway.exitCode !== null) return;
  const gone = new Promise((done) => gateway.once("exit", done));
  gateway.kill("SIGINT");
  await gone;
}
// By another name than the one that others are told.
before(() => open("--rpc", NETWORKS.local.rpcUrl.replace("localhost", "127.0.0.1")));
after(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true });
});

test("nobody is told of the operator's own Stellar server", () => {
  assert.equal(flyby.status.network.rpcUrl, NETWORKS.local.rpcUrl);
});

for (const [name, start] of [["Outgrow", startOutgrow], ["Holdfast", startHoldfast]] as const) {
  test(`${name} opens its room once`, async () => {
    const file = join(dir, `${name}.json`);
    const once = async () => {
      const told: unknown[] = [];
      const { stop, ...game } = await start(flyby, file, ({ kind }) => told.push(kind));
      await stop();
      return { ...game, told };
    };
    const first = await once();
    // Outgrow's computers have money of their own, and its rounds a contract on Stellar.
    const [own, more, kept] = name === "Outgrow" ? [["deployed"], ["stocked"], ["pocketed", "rounds"]] : [[], [], ["since"]];
    assert.deepEqual(first.told, ["deployed", ...own, "deployed", "opened", ...more]);
    // A host that runs somewhere has a file with these names in it.
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(saved).sort(), ["app", ...kept, "bots", "engine", "funded", "hash", "home", "stellar"].sort());
    assert.deepEqual(await once(), { ...first, told: [] });
    // Holdfast goes to a new arena if this differs, so what only Outgrow's page needs must not be in it.
    const sum = createHash("sha256");
    for (const its of name === "Holdfast" ? ["engine/holdfast.rv32a"] : ["engine/outgrow.rv32a", "stellar/flyby_standings.wasm", "stellar/flyby_outgrow.wasm"])
      sum.update(readFileSync(new URL(`../../contracts/${its}`, import.meta.url)));
    assert.equal(saved.hash, sum.digest("hex"));
  });
}

test("Stellar has each round of Outgrow once it is over, its numbers add up, and a bot that wins one gets no place in the standings", async () => {
  const { app, home, rounds, bots } = JSON.parse(readFileSync(join(dir, "Outgrow.json"), "utf8"));
  const read = () => readRounds(flyby.status.network, rounds);
  assert.deepEqual(await read(), []);
  const person = new Cell(flyby, app, new Uint8Array(32).fill(5)), bot = new Cell(flyby, app, Buffer.from(bots[0], "hex"));
  for (const { address, wallet } of [person, bot]) {
    assert.ok(await flyby.faucet(address, undefined, undefined, 20), "the session has XLM to give");
    await flyby.approve(wallet, engineAddress(flyby.status.tokens[0]!.engine), engineAddress(app), 1_000_000_000n);
  }
  const until = async (what: string, is: () => Promise<boolean | undefined>) => {
    for (const end = Date.now() + 60_000; !(await is()); await sleep(200)) assert.ok(Date.now() < end, what);
  };
  const at = { client: flyby.client, address: engineAddress(app), args: undefined };
  const numbers: number[] = [];
  for (const [n, cell] of [person, person, bot].entries()) {
    const life = n + 1;
    await cell.enter(0);
    // Whoever wants out before the first step has been in no round.
    await until("nobody came in", async () => (await Outgrow.v0_1.sitters.view(at)).value[0]?.is_in);
    await cell.steer({ seat: 0, life }, 1, { ...STILL, leaves: true });
    // Nobody else is there, so the round is over with that.
    await until(`round ${life} is not on Stellar`, async () => (await read())[0]?.number === life);
    const all = await read(), { entries, staked, given, paid, left, best, totals } = all[0]!;
    numbers.unshift(life);
    assert.deepEqual(all.map((round) => round.number), numbers);
    assert.deepEqual([entries, staked, given, paid], [1, BigInt(STAKE), 0n, best]);
    assert.ok(paid > 0n && left === totals.staked - totals.paid && totals.staked === BigInt(life * STAKE));
  }
  assert.deepEqual((await best(flyby, engineAddress(app))).map(({ name }) => name), [person.name]);
  const { result } = await new Standings({ ...readOptions(flyby.status.network), contractId: home }).standings();
  assert.deepEqual(result.unwrap().map(({ player }) => Buffer.from(player).equals(person.address)), [true]);
});

test("a host that starts while the room is on its way home opens it again, if the session goes on", async () => {
  const file = join(dir, "Outgrow.json"), told: unknown[] = [];
  assert.ok(await closeRoom(flyby, JSON.parse(readFileSync(file, "utf8")) as Room));
  const { app, stop } = await startOutgrow(flyby, file, ({ kind }) => told.push(kind));
  stop();
  assert.deepEqual(told, ["opened"]);
  const cell = new Cell(flyby, app, new Uint8Array(32).fill(6));
  await assert.rejects(cell.enter(0), (e: Error) => e.message !== "WrongRoom");
});

test("Outgrow's room goes home from a session that closes, and nobody gets into it any more", async () => {
  await close();
  await open("--closing");
  const once = async () => {
    const told: unknown[] = [];
    const { app, stop } = await startOutgrow(flyby, join(dir, "Outgrow.json"), ({ kind }) => told.push(kind));
    stop();
    return { app, told };
  };
  const { app, told } = await once();
  assert.deepEqual(told, ["closing"]);
  const cell = new Cell(flyby, app, new Uint8Array(32).fill(7));
  await flyby.faucet(cell.address);
  await flyby.approve(cell.wallet, engineAddress(flyby.status.tokens[0]!.engine), engineAddress(app), 1_000_000_000n);
  // It is refused for want of money until the room is gone.
  for (const end = Date.now() + 60_000; ; await sleep(500)) {
    const why = await cell.enter(0).then(() => "in", (e: Error) => e.message);
    if (why === "WrongRoom") break;
    assert.ok(why !== "in" && Date.now() < end, why);
  }
  // A host that starts once more leaves it there.
  assert.deepEqual((await once()).told, []);
});
