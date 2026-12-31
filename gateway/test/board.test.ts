// The shared board on real chains: deployed as its page does, played by three visitors at once, saved by its timer, sent home, lent again and moved to a new contract.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes about two minutes.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { engineAddress, gas, NETWORKS, openFlyby, readOptions, run, until } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/board/index.js";
import { Board } from "../../apps/board/src/board.ts";
import { fund } from "../../apps/storage.ts";

const root = join(import.meta.dirname, "../..");
const URL = "http://127.0.0.1:9636";
const KEY = new TextEncoder().encode("board");

test("everybody plays on one board, and Stellar gets every round, also after it went home", { timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-")), out = join(dir, "app.json");
  const gateway = spawn("node", [join(root, "gateway/src/main.ts"), "--dir", dir, "--port", "9636"], { stdio: ["ignore", "ignore", "inherit"] });
  const gone = new Promise((done) => gateway.once("exit", done));
  t.after(async () => {
    gateway.kill();
    await gone;
    rmSync(dir, { recursive: true, force: true });
  });
  while (!(await openFlyby(URL).catch(() => undefined))) {
    assert.equal(gateway.exitCode, null, "the gateway stopped");
    await sleep(100);
  }
  const deploy = (...more: string[]) => promisify(execFile)("node", ["deploy.ts", "--gateway", URL, "--dir", join(dir, "app"), "--out", out, ...more], { cwd: join(root, "apps/board") });
  await deploy();
  const contracts = JSON.parse(readFileSync(out, "utf8"));
  const flyby = await openFlyby(URL, { expect: contracts });
  let app = engineAddress(contracts.app);
  const home = new Home({ ...readOptions(NETWORKS.local), contractId: contracts.home });
  const look = async (delegation: bigint) => (await Board.v0_1.board.view({ client: flyby.client, address: app, args: { delegation } })).value;
  /** The number of the lock, once the session has the board. */
  const lent = async () => {
    let number = 0n;
    await until(500, async () => {
      number = (await flyby.record(contracts.home, KEY))?.delegation ?? 0n;
      return !!number && !!(await look(number));
    });
    return number;
  };
  const first = await lent();
  const visitors = [0, 1, 2].map(() => flyby.wallet(randomBytes(32)));
  await Promise.all(visitors.map(({ account }) => fund(flyby, account.address)));
  const lead = Number((await look(first))!.lead);
  /** All of them press for one side, five at a time each, until the round is over. */
  const win = (delegation: bigint, round: bigint, blue: boolean) => Promise.all(visitors.flatMap((visitor) => Array.from({ length: 5 }, async () => {
    for (let n = 0; n < lead && (await look(delegation))!.round === round; n++) await run(visitor, Board.v0_1.press.invocation(app, gas(), { delegation, round, blue }));
  })));
  const rounds = async () => {
    const { red, blue, even } = (await home.rounds()).result.unwrap();
    return [red, blue, even];
  };

  await win(first, 1n, true);
  await until(100, async () => (await look(first))!.round === 2n);
  // Too soon after the first one to be saved at once, and nobody calls again after it.
  await win(first, 2n, false);
  await until(100, async () => (await look(first))!.round === 3n);
  const { red, blue, red_rounds, blue_rounds, ms_left } = (await look(first))!;
  assert.deepEqual([red, blue, red_rounds, blue_rounds, ms_left], [0n, 0n, 1n, 1n, null]);
  await until(500, async () => (await rounds()).join() === "1,1,0");

  // A round that was started and left alone ends by its time.
  await run(visitors[0]!, Board.v0_1.press.invocation(app, gas(), { delegation: first, round: 3n, blue: true }));
  await until(500, async () => (await rounds()).join() === "1,2,0");

  await deploy("--stop");
  await until(500, async () => (await look(first)) === null);
  assert.deepEqual(await rounds(), [1, 2, 0]);
  await deploy("--go-on");
  const second = await lent();
  assert.ok(second > first);
  assert.equal((await look(second))!.round, 4n);
  await win(second, 4n, true);
  await until(500, async () => (await rounds()).join() === "1,3,0");

  // A new contract on the session goes on from what Stellar has.
  const kept = readdirSync(join(dir, "app")).filter((file) => /^app-\w+\.json$/.test(file)).map((file) => join(dir, "app", file));
  assert.equal(kept.length, 1);
  // As after a new build.
  writeFileSync(kept[0]!, JSON.stringify({ ...JSON.parse(readFileSync(kept[0]!, "utf8")), code: "older", hash: "older" }));
  await deploy("--keep-stellar");
  const renewed = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual([renewed.home === contracts.home, renewed.app === contracts.app], [true, false]);
  app = engineAddress(renewed.app);
  const { round, blue_rounds: wins } = (await look(await lent()))!;
  assert.deepEqual([round, wins], [5n, 3n]);
});
