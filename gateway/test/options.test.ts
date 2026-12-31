// What the gateway makes of its options. It stops before it starts anything.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const main = join(import.meta.dirname, "../src/main.ts");
const dir = join(tmpdir(), `flyby-options-${process.pid}`);
const said = (...options: string[]) => spawnSync("node", [main, "--dir", dir, ...(options.some((one) => one.startsWith("--port")) ? [] : ["--port", "9671"]), ...options], { encoding: "utf8", timeout: 60_000 }).stderr;

test("a price is asked for by its name, never as one exchange's pair", () => {
  for (const wrong of ["ETH/USD=ethusdt", "ETH/BTC", "ETHUSD", "eth/USD"]) assert.match(said(`--feed=${wrong}`), /Write a feed as ETH\/USD, not/, wrong);
  assert.match(said("--feed=XLM/USD"), /Every session has XLM\/USD already/);
  assert.match(said("--feed=ETH/USD", "--feed=SOL/USD", "--feed=ETH/USD"), /--feed ETH\/USD is given twice/);
  // This is taken, and the limit names no token of ours.
  assert.match(said("--feed=ETH/USD", "--cap=EUR=0"), /This session has no EUR/);
});

test("limits and the number to take over are read as they are written, or refused", () => {
  for (const wrong of ["XLM", "XLM=", "XLM=1.5", "XLM=-1", "xlm=5", "XLM=5,XLM=6", "XLM=1e6"]) assert.match(said("--cap", wrong), /Write a limit as XLM=5000000, not/, wrong);
  // The first is taken, and the second names no token of ours.
  assert.match(said("--cap=XLM=5000000", "--cap=EUR=0"), /This session has no EUR/);
  assert.match(said("--cap=XLM=5000", "--cap=TESTUSD=1", "--cap=XLM=5000000"), /--cap XLM is given twice/);
  for (const wrong of ["x", "1.5", "-1"]) assert.match(said(`--take-over=${wrong}`), /the number from the message/, wrong);
  assert.match(said("--take-over=12", "--cap=EUR=1"), /This session has no EUR/);
  assert(!existsSync(join(dir, "keys.json")));
});

test("a number that is none is refused, and starts no engine that waits for ever", () => {
  for (const name of ["block-ms", "port", "app-fees", "cash-outs"]) {
    for (const wrong of ["x", "0", "-1", "1.5", "1e3"]) assert.match(said(`--${name}=${wrong}`), new RegExp(`Give --${name} a whole number from 1`), `${name} ${wrong}`);
  }
  // It is from 3 to 4 with these, and nothing between the two.
  assert.match(said("--council=http://one:1,http://two:1,http://three:1", "--threshold=3.5"), /Give --threshold a whole number from 1/);
  assert.match(said("--threshold=x"), /Give --threshold a whole number from 1/);
  assert.match(said("--threshold=3"), /Give --threshold only together with --council/);
  // This is taken, and the limit names no token of ours.
  assert.match(said("--block-ms=20", "--cap=EUR=0"), /This session has no EUR/);
});

test("an option that is given twice is refused, as the last would count without a word", () => {
  // With the last alone the session would open with fewer signers than the operator asked for.
  assert.match(said("--council=http://one:1,http://two:1,http://three:1", "--council=http://one:1"), /--council is given twice/);
  for (const [name, one, other] of [["port", "9671", "9672"], ["block-ms", "10", "20"], ["hub", "A", "B"], ["cash-outs", "5", "50"], ["keep-hours", "3", "5"], ["url", "http://a", "http://a"]]) {
    assert.match(said(`--${name}=${one}`, `--${name}`, other!), new RegExp(`--${name} is given twice`));
  }
  assert.match(said("--closing", "--closing"), /--closing is given twice/);
});

test("an option with nothing behind it, as from a variable that isn't set, is refused", () => {
  // Without --hub a first start makes a hub of its own, and without --council nobody else signs.
  for (const name of ["hub", "council", "threshold", "port", "block-ms", "app-fees", "cash-outs", "take-over", "cap", "feed", "url", "rpc", "network"]) {
    assert.match(said(`--${name}=`), new RegExp(`--${name} is given, but empty`), name);
  }
  // The session would open for good with fewer signers than were asked for, or with none.
  for (const list of ["http://one:1,", ",http://one:1", "http://one:1,,http://two:1", "http://one:1, ", ","]) assert.match(said(`--council=${list}`), /One place in the list of --council is empty/, list);
  for (const kept of ["", "0", "24", "0.5"]) assert.match(said(`--keep-hours=${kept}`, "--cap=EUR=0"), /This session has no EUR/, kept);
  assert.match(said("--keep-hours= "), /--keep-hours is given, but empty/);
  for (const wrong of ["0x10", "1e2", "-1", "1.2.3"]) assert.match(said(`--keep-hours=${wrong}`), /Give --keep-hours a number of hours/, wrong);
});

test("the commands for the operator, a council's change and a copy refuse what they would leave out", () => {
  const says = (command: string, ...options: string[]) => spawnSync("node", [join(import.meta.dirname, `../src/${command}-main.ts`), ...options], { encoding: "utf8", timeout: 60_000 });
  for (const [command, why, ...options] of [
    // The last alone would ask for fewer signatures.
    ["change", /--threshold is given twice/, "propose", "--threshold=4", "--threshold=2"], ["change", /Give --threshold a whole number/, "propose", "--dir", dir, "--threshold=x"],
    ["operator", /--operator is given twice/, "cap", "XLM=0", "--operator=1", "--operator=2"],
    // It would be the operator of the session that runs.
    ["operator", /--operator is given, but empty/, "cap", "XLM=0", "--dir", dir, "--operator="], ["operator", /would ignore TESTUSD=0,/, "cap", "XLM=0", "TESTUSD=0", "--dir", dir],
    ["operator", /would ignore XLM,/, "show", "XLM", "--dir", dir],
    // A member has one address.
    ["change", /--add GA is given twice/, "propose", "--add=GA@https://old", "--add=GA@https://new"], ["change", /would ignore GA,/, "propose", "GA", "--dir", dir],
    ["backup", /--dir is given twice/, "restore", join(dir, "copy"), "--dir=a", "--dir=b"], ["backup", /would ignore other,/, "restore", join(dir, "copy"), "other", "--dir", dir],
    // These are for another step or command.
    ["change", /would ignore --add,/, "finish", "--add=GA", "--dir", dir], ["change", /would ignore --threshold,/, "gather", "one", "two", "--threshold=4", "--dir", dir], ["change", /would ignore --anyway,/, "propose", "--anyway", "--dir", dir],
    ["operator", /would ignore --from,/, "pause", "5", "--from=C", "--dir", dir], ["operator", /would ignore --key,/, "rest", "XLM", "--key=owner.json", "--dir", dir],
  ] as const) {
    const { status, stdout, stderr } = says(command, ...options);
    assert.match(stdout + stderr, why);
    assert.notEqual(status, 0);
  }
});

test("a port that no session can have is refused", () => {
  for (const wrong of ["65535", "70000"]) assert.match(said(`--port=${wrong}`), /Give --port a whole number from 1 to 65534/);
  assert.match(said("--port=65534", "--cap=EUR=0"), /This session has no EUR/);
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
