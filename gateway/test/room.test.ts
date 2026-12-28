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
import { engineAddress, type Flyby, openFlyby } from "@flyby/sdk";
import { startHost as startEngulf } from "../../apps/engulf/host/host.ts";
import { Cell } from "../../apps/engulf/src/game.ts";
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
before(() => open());
after(async () => {
  await close();
  rmSync(dir, { recursive: true, force: true });
});

for (const [name, start] of [["Engulf", startEngulf], ["Holdfast", startHoldfast]] as const) {
  test(`${name} opens its room once`, async () => {
    const file = join(dir, `${name}.json`);
    const once = async () => {
      const told: unknown[] = [];
      const { app, home, bots, stop } = await start(flyby, file, ({ kind }) => told.push(kind));
      await stop();
      return { app, home, bots, told };
    };
    const first = await once();
    // Engulf's computers have money of their own.
    const [more, kept] = name === "Engulf" ? [["stocked"], ["pocketed"]] : [[], []];
    assert.deepEqual(first.told, ["deployed", "deployed", "opened", ...more]);
    // A host that runs somewhere has a file with these names in it.
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(saved).sort(), ["app", ...kept, "bots", "engine", "funded", "hash", "home", "stellar"].sort());
    assert.deepEqual(await once(), { ...first, told: [] });
    // Holdfast goes to a new arena if this differs, so what only Engulf's page needs must not be in it.
    const sum = createHash("sha256");
    for (const its of name === "Holdfast" ? ["engine/holdfast.rv32a"] : ["engine/engulf.rv32a", "stellar/flyby_standings.wasm"])
      sum.update(readFileSync(new URL(`../../contracts/${its}`, import.meta.url)));
    assert.equal(saved.hash, sum.digest("hex"));
  });
}

test("a host that starts while the room is on its way home opens it again, if the session goes on", async () => {
  const file = join(dir, "Engulf.json"), told: unknown[] = [];
  assert.ok(await closeRoom(flyby, JSON.parse(readFileSync(file, "utf8")) as Room));
  const { app, stop } = await startEngulf(flyby, file, ({ kind }) => told.push(kind));
  stop();
  assert.deepEqual(told, ["opened"]);
  const cell = new Cell(flyby, app, new Uint8Array(32).fill(6));
  await assert.rejects(cell.enter(0), (e: Error) => e.message !== "WrongRoom");
});

test("Engulf's room goes home from a session that closes, and nobody gets into it any more", async () => {
  await close();
  await open("--closing");
  const once = async () => {
    const told: unknown[] = [];
    const { app, stop } = await startEngulf(flyby, join(dir, "Engulf.json"), ({ kind }) => told.push(kind));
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
