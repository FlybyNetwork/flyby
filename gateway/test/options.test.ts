// What the gateway makes of its options. It stops before it starts anything.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const main = join(import.meta.dirname, "../src/main.ts");
const dir = join(tmpdir(), `flyby-options-${process.pid}`);
const said = (...options: string[]) => spawnSync("node", [main, "--dir", dir, "--port", "9671", ...options], { encoding: "utf8", timeout: 60_000 }).stderr;

test("a price is asked for by its name, never as one exchange's pair", () => {
  for (const wrong of ["ETH/USD=ethusdt", "ETH/BTC", "ETHUSD", "eth/USD"]) assert.match(said(`--feed=${wrong}`), /Write a feed as ETH\/USD, not/, wrong);
  assert.match(said("--feed=XLM/USD"), /Every session has XLM\/USD already/);
  // This is taken, and the limit names no token of ours.
  assert.match(said("--feed=ETH/USD", "--cap=EUR=0"), /This session has no EUR/);
});

test("limits and the number to take over are read as they are written, or refused", () => {
  for (const wrong of ["XLM", "XLM=", "XLM=1.5", "XLM=-1", "xlm=5", "XLM=5,XLM=6", "XLM=1e6"]) assert.match(said("--cap", wrong), /Write a limit as XLM=5000000, not/, wrong);
  // The first is taken, and the second names no token of ours.
  assert.match(said("--cap=XLM=5000000", "--cap=EUR=0"), /This session has no EUR/);
  for (const wrong of ["", "x", "1.5", "-1"]) assert.match(said(`--take-over=${wrong}`), /the number from the message/, wrong);
  assert.match(said("--take-over=12", "--cap=EUR=1"), /This session has no EUR/);
  assert(!existsSync(join(dir, "keys.json")));
});

test("a wrong option is refused before an engine is looked for", () => {
  const installs = (...options: string[]) => {
    const text = spawnSync(process.execPath, [main, "--dir", dir, "--port", "9671", ...options], { encoding: "utf8", timeout: 60_000, env: { PATH: "/nowhere", FLYBY_ENGINE: join(dir, "nowhere") } });
    return text.stdout + text.stderr;
  };
  for (const [wrong, why] of [[["--cap=EUR=0"], /This session has no EUR/], [["--keep-hours=x"], /Give --keep-hours a number of hours/], [["--council=http://one:1,http://two:1", "--threshold=9"], /it is from 3 to 3, not 9/]] as const) {
    const all = installs(...wrong);
    assert.match(all, why);
    assert.doesNotMatch(all, /installing|FLYBY_ENGINE/);
  }
});
