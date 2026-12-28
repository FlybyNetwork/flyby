// The games that keep a room on Stellar set themselves up once, and find it all again on every later start.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type Flyby, openFlyby } from "@flyby/sdk";
import { startHost as startEngulf } from "../../apps/engulf/host/host.ts";
import { startHost as startHoldfast } from "../../apps/holdfast/host/host.ts";

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const gateway = spawn("node", [join(import.meta.dirname, "../src/main.ts"), "--dir", dir, "--port", "9642"], { stdio: "ignore" });
let flyby: Flyby;

before(async () => {
  for (const end = Date.now() + 180_000; !flyby; await sleep(200)) {
    flyby = (await openFlyby("http://127.0.0.1:9642").catch((e) => {
      if (Date.now() > end || gateway.exitCode !== null) throw e;
    }))!;
  }
});
after(async () => {
  if (gateway.exitCode === null) {
    const gone = new Promise((done) => gateway.once("exit", done));
    gateway.kill("SIGINT");
    await gone;
  }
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
    const [more, kept] = name === "Engulf" ? [["stocked"], ["approved", "pocketed"]] : [[], []];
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
