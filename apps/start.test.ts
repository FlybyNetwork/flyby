// Runs start.ts itself, with small programs in place of the engine, the contracts and the pages.

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ended } from "./bring.ts";
import { CORE, THRUPUT } from "../gateway/src/version.ts";
import { folderIn, listOf } from "../gateway/src/build.ts";

const undo: (() => void)[] = [];
after(() => undo.reverse().forEach((step) => step()));

const isThere = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const noPs = spawnSync("ps", ["-Awwo", "pid=,ppid=,pgid=,args="], { stdio: "ignore" }).status !== 0 && "ps does not work here";
/** A stop has waited for the engine. Without `ps` it can't, and the engine ends soon after. */
const isOver = async (engine: number) => !(await ended([engine], noPs ? 10_000 : 0)).length;
const FAILS = 'throw new Error("no friendbot");';
const READY = 'console.log(\'{"kind":"ready"}\'); setTimeout(() => {}, 60_000);';
const ENGINE = `process.on("SIGINT", () => setTimeout(() => process.exit(), 300)); setTimeout(() => {}, 60_000);`;
/** Runs the engine in a group of its own, and passes a stop on to it, as `thruput` does. */
const RUNS_ENGINE = `const engine = require("child_process").spawn(process.execPath, ["engine.cjs", "--data-dir", process.cwd() + "/data/testnet/chain"], { detached: true, stdio: "ignore" });
require("fs").writeFileSync("engine.pid", String(engine.pid));
process.on("SIGINT", () => { engine.kill("SIGINT"); process.exit(); });
setTimeout(() => {}, 60_000);`;
const GATEWAY = `import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
writeFileSync("engine.txt", process.env.FLYBY_ENGINE);
if (!process.env.FLYBY_ENGINE_SAID) throw new Error("It would say again which engine it is");
writeFileSync("gateway.pid", String(process.pid));
const runner = spawn(process.execPath, ["runner.cjs"], { stdio: "ignore" });
process.on("SIGTERM", () => { runner.kill("SIGINT"); process.exit(); });
while (!existsSync("engine.pid") || !readFileSync("engine.pid", "utf8")) await new Promise((next) => setTimeout(next, 20));
${READY}`;

const freePort = async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => probe.once("listening", done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
};

/** A folder with start.ts, on ports of its own, and what it runs. */
async function folder(files: Record<string, string> = {}, port?: number) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "flyby-start-")));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const text = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const own = new Map([["8787", port ?? await freePort()]]);
  for (const [, one] of text("start.ts").matchAll(/: "(51\d\d)"/g)) own.set(one!, await freePort());
  // All at once, as one of the new numbers can have an old one in it.
  const start = text("start.ts").replace(new RegExp([...own.keys()].join("|"), "g"), (one) => String(own.get(one))).replace("LIMIT_MS = 600_000", "LIMIT_MS = 15_000");
  const setUp = (out: string) => `import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("public", { recursive: true }); writeFileSync("${out}", "{}");`;
  const all: Record<string, string> = {
    "package.json": '{"type":"module"}',
    "start.ts": start,
    "apps/bring.ts": text("apps/bring.ts").replace("PAUSE_MS = 5000", "PAUSE_MS = 50"),
    "apps/preview.ts": 'export const APPS = [["dice", "Dice", "1"], ["auction", "Auction", "2"], ["budget", "Budget", "3"], ["predict", "Predict", "4"]];',
    ".tools/bin/thruput": `#!/bin/sh\necho "thruput ${THRUPUT} (test)"\n`,
    "node_modules/vite/bin/vite.js": 'console.log("ready in 1 ms"); setTimeout(() => {}, 60_000);',
    "gateway/src/main.ts": GATEWAY,
    "gateway/src/node.ts": "export const checkForCouncil = () => {};",
    "gateway/runner.cjs": RUNS_ENGINE,
    "gateway/engine.cjs": ENGINE,
    "gateway/data/testnet/session.json": "{}",
    "apps/starter/deploy.ts": setUp("public/counter.json"),
    "apps/oracle/deploy.ts": setUp("public/oracle.json"),
    "apps/dice/deploy.ts": setUp("public/app.json"),
    "apps/budget/deploy.ts": setUp("public/app.json"),
    "apps/auction/deploy.ts": setUp("public/app.json"),
    "apps/auction/house/main.ts": READY,
    "apps/budget/shop/main.ts": READY,
    "apps/dice/table/main.ts": READY,
    "site/package.json": '{"type":"module"}',
    ...files,
  };
  mkdirSync(join(dir, "live"));
  for (const [path, what] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), what);
  }
  chmodSync(join(dir, ".tools/bin/thruput"), 0o755);
  for (const path of ["apps/orphaned.ts", "apps/reason.ts", "apps/tapline/keeper/older.ts", "apps/failed.ts", "gateway/src/build.ts", "gateway/src/install.ts", "gateway/src/options.ts", "gateway/src/ports.ts", "gateway/src/text.ts", "gateway/src/version.ts", "live/members.ts"]) cpSync(new URL(`../${path}`, import.meta.url), join(dir, path));
  return dir;
}

/** Where our build of the engine goes, on a system that has one. */
const ours = folderIn(".tools");
/** Starts it, and gives what it says. */
function run(dir: string, ...args: string[]) {
  return runAny(dir, "--release", ...args);
}
function runAny(dir: string, ...args: string[]) {
  const child: ChildProcess = spawn(process.execPath, ["start.ts", ...args], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FLYBY_ENGINE: "" } });
  let said = "";
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk) => (said += chunk));
  const over = new Promise<number | null>((done) => child.once("close", done));
  undo.push(() => child.kill("SIGKILL"));
  const until = async (what: string) => {
    while (!said.includes(what)) {
      if (child.exitCode !== null || child.signalCode !== null) assert.fail(`It ended before it said "${what}":\n${said}`);
      await sleep(20);
    }
  };
  return { child, over, until, said: () => said };
}
const pidIn = (dir: string, name: string) => Number(readFileSync(join(dir, "gateway", name), "utf8"));

test("packages that can't be fetched are tried twice, and then it says what to do", async () => {
  const lacks = { "package-lock.json": "{}", "bin/npm": '#!/bin/sh\necho "$@" >> npm-runs\necho "npm error network"\nexit 1\n' };
  const dir = await folder(lacks), runs = () => readFileSync(join(dir, "npm-runs"), "utf8");
  chmodSync(join(dir, "bin/npm"), 0o755);
  const start = () => spawnSync(process.execPath, ["start.ts"], { cwd: dir, encoding: "utf8", env: { ...process.env, FLYBY_ENGINE: "", PATH: `${join(dir, "bin")}:${process.env.PATH}` } });
  const { status, stderr } = start();
  assert.equal(status, 1);
  assert.equal(stderr, "The packages that Flyby needs couldn't be fetched. What npm says above tells why. Check that this computer is online and reaches registry.npmjs.org, then start again.\n");
  assert.equal(runs(), "ci\nci\n");
  writeFileSync(join(dir, "bin/npm"), "#!/bin/sh\necho again >> npm-runs\nkill -INT $$\n");
  assert.equal(start().status, 130);
  assert.equal(runs(), "ci\nci\nagain\n");
});

test("an oracle and an app that cannot be set up are left out in one line each, and the rest starts and stops", { timeout: 60_000 }, async () => {
  const dir = await folder({ "apps/oracle/deploy.ts": FAILS, "apps/dice/deploy.ts": FAILS, "apps/auction/house/main.ts": FAILS });
  const { child, over, until, said } = run(dir, "--apps", "site,dice,auction,budget");
  await until("Ctrl-C stops everything");
  // The list does not wait for the oracle.
  await until("The oracle is left out");
  assert.doesNotMatch(said(), /^\s+at |throw new/m);
  for (const [title, what, where] of [["The oracle", "oracle setup failed", "cd site"], ["Dice", "dice setup failed", "cd apps/dice"], ["Auction", "auction stopped", "cd apps/auction"]]) {
    const lines = said().split("\n").filter((line) => line.startsWith(`${title} is left out`));
    assert.equal(lines.length, 1, title);
    assert.ok(lines[0]!.includes(`${what} (1): no friendbot.`) && lines[0]!.includes(where!) === (title !== "The oracle"), lines[0]);
  }
  assert.match(said(), /\nFlyby +http.*\nBudget +http.*\nGateway +http:\/\/127\.0\.0\.1:\d+\/status\nLeft out, for the reasons above: (?=.*Dice)(?=.*Auction).*\nCtrl-C/);
  assert.doesNotMatch(said(), /^(Dice|Auction) +http/m);
  // The oracle is tried again by itself, and only something new is said of that.
  const ofOracle = () => said().split("\n").filter((line) => line.includes("oracle setup failed")).length;
  await sleep(2000);
  assert.equal(ofOracle(), 2);
  writeFileSync(join(dir, "apps/oracle/deploy.ts"), 'throw new Error("no room");');
  await until("oracle setup failed (1): no room. Trying again");
  assert.equal(ofOracle(), 3);
  // A run that works can have something to say too, and the next has the same.
  writeFileSync(join(dir, "apps/oracle/deploy.ts"), 'console.error("The guard is not done");');
  await until("The oracle is set up now");
  const engine = pidIn(dir, "engine.pid");
  child.kill("SIGTERM");
  assert.equal(await over, 0);
  assert.match(said(), /Stopped/);
  assert.ok(await isOver(engine));
});

test("without the site's own setup everything stops", { timeout: 60_000 }, async () => {
  const dir = await folder({ "apps/starter/deploy.ts": FAILS });
  const { over, said } = run(dir, "--apps", "site,budget");
  assert.equal(await over, 1);
  assert.match(said(), /site setup failed \(1\)\n/);
  assert.ok(await isOver(pidIn(dir, "engine.pid")));
});

test("a port is taken whichever address another project holds it at", { timeout: 60_000 }, async () => {
  const addresses = ["::", "0.0.0.0", "::1", "127.0.0.1"];
  const names = ["dice", "auction", "predict", "budget"];
  const dir = await folder();
  const text = readFileSync(join(dir, "start.ts"), "utf8");
  const portOf = (name: string) => Number(new RegExp(`${name}: "(\\d+)"`).exec(text)![1]);
  for (const [i, address] of addresses.entries()) {
    const other = createServer().listen(portOf(names[i]!), address);
    undo.push(() => other.close());
    await new Promise((done) => other.once("listening", done));
  }
  const { child, over, until, said } = run(dir, "--apps", ["site", ...names].join());
  await until("Ctrl-C stops everything");
  assert.match(said(), /\nFlyby +http.*\nGateway +http.*\nLeft out, for the reasons above: Dice, Auction, Predict, Budget\nCtrl-C/);
  for (const name of names) assert.ok(said().includes(`port ${portOf(name)} is in use`), name);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
  // The site's own is needed.
  const other = createServer().listen(portOf("site"));
  undo.push(() => other.close());
  const second = run(dir, "--apps", "site");
  assert.equal(await second.over, 1);
  assert.match(second.said(), new RegExp(`^Port ${portOf("site")} is in use, and site needs it`));
});

test("an app whose program ends during the start is left out, and the site doesn't wait for the oracle", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "apps/auction/house/main.ts": `${READY} setTimeout(() => { throw new Error("no more bids"); }, 200);`,
    // Longer than the auction's program runs.
    "apps/budget/deploy.ts": 'import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("public"); writeFileSync("public/app.json", "{}"); setTimeout(() => {}, 4000);',
    "apps/oracle/deploy.ts": "setTimeout(() => {}, 60_000);",
  });
  const { child, over, until, said } = run(dir, "--apps", "site,auction,budget");
  await until("Ctrl-C stops everything");
  assert.match(said(), /auction stopped \(1\): no more bids\. Everything else goes on/);
  assert.match(said(), /\nFlyby +http.*\nBudget +http.*\nGateway +http.*\nLeft out, for the reasons above: Auction\nCtrl-C/);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("an app whose program ends once all is up has its page ended too, and the rest stays", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "apps/auction/house/main.ts": `import { writeFileSync } from "node:fs"; writeFileSync("house.pid", String(process.pid)); ${READY}`,
    "node_modules/vite/bin/vite.js": 'import { writeFileSync } from "node:fs"; writeFileSync("page.pid", String(process.pid)); console.log("ready in 1 ms"); setTimeout(() => {}, 60_000);',
  });
  const pid = (path: string) => Number(readFileSync(join(dir, path), "utf8"));
  const { child, over, until } = run(dir, "--apps", "auction,budget");
  await until("Ctrl-C stops everything");
  process.kill(pid("apps/auction/house.pid"), "SIGKILL");
  await until("auction stopped (null). Everything else goes on");
  while (isThere(pid("apps/auction/page.pid"))) await sleep(20);
  assert.ok(isThere(pid("apps/budget/page.pid")));
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("an oracle that fails after the list is told of as before it, and what its runs say is wrong comes once", { timeout: 60_000 }, async () => {
  const late = (then: string) => `import { appendFileSync } from "node:fs"; import { existsSync } from "node:fs"; while (!existsSync("listed")) await new Promise((next) => setTimeout(next, 20)); appendFileSync("runs", "."); ${then}`;
  const dir = await folder({ "apps/oracle/deploy.ts": late(FAILS) });
  const { child, over, until, said } = run(dir, "--apps", "site");
  await until("Ctrl-C stops everything");
  assert.doesNotMatch(said(), /oracle/);
  writeFileSync(join(dir, "site/listed"), "");
  await until("The oracle is left out");
  const runs = () => readFileSync(join(dir, "site/runs"), "utf8").length;
  assert.ok(runs() >= 3);
  writeFileSync(join(dir, "apps/oracle/deploy.ts"), late('console.error("The guard is not done");'));
  await until("The oracle is set up now");
  assert.equal(said().split("The guard is not done").length, 2);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("a run of the oracle that works says once what is wrong", { timeout: 60_000 }, async () => {
  const dir = await folder({ "apps/oracle/deploy.ts": 'import { appendFileSync } from "node:fs"; appendFileSync("runs", "."); console.error("The guard is not done");' });
  const { child, over, until, said } = run(dir, "--apps", "site");
  await until("Ctrl-C stops everything");
  const runs = () => (existsSync(join(dir, "site/runs")) ? readFileSync(join(dir, "site/runs"), "utf8").length : 0);
  while (runs() < 2) await sleep(20);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
  assert.equal(said().split("The guard is not done").length, 2);
});

test("the site never has the oracle of an earlier session, and keeps that of its own", { timeout: 60_000 }, async () => {
  for (const [old, stays] of [['{"hub":"COLD","home":"C1"}', false], ['{"home":"C1"}', false], ["{", false], ['{"hub":"CHUB","home":"C1"}', true]] as const) {
    const dir = await folder({ "gateway/data/testnet/session.json": '{"hub":"CHUB"}', "site/public/oracle.json": old, "apps/oracle/deploy.ts": "setTimeout(() => {}, 60_000);" });
    const { child, over, until } = run(dir, "--apps", "site");
    await until("Ctrl-C stops everything");
    assert.equal(existsSync(join(dir, "site/public/oracle.json")), stays, old);
    child.kill("SIGTERM");
    assert.equal(await over, 0);
  }
});

for (const [what, written, own, before, now] of [
  ["takes the list of friends' market makers that the operator wrote, not the repository's", '["F"]', "[]", "[]", '["F"]'],
  ["names no friend whom the operator has taken out", undefined, "[]", '["F"]', "[]"],
  ["takes the repository's list if the operator wrote none", undefined, '["F"]', "[]", '["F"]'],
  ["goes on without the operator's list if it has a mistake", '["F"', '["G"]', "[]", '["G"]'],
  ["goes on without the operator's list if it isn't a list of texts", '["F", 1]', '["G"]', "[]", '["G"]'],
  ["goes on without the operator's list if it isn't a list", '"F"', '["G"]', "[]", '["G"]'],
  // Nobody can read a folder as a file, not even root.
  ["goes on without the operator's list if it can't be read", null, '["G"]', "[]", '["G"]'],
] as const) test(`a new build of Exchange ${what}`, { timeout: 60_000 }, async () => {
  const dir = await folder({
    "apps/exchange/maker/main.ts": READY,
    "apps/exchange/public/market.json": '{"app":"A"}',
    "apps/exchange/public/friends.json": own,
    ...(written === null && { "apps/exchange/data/friends.json/x": "" }),
    ...(written && { "apps/exchange/data/friends.json": written }),
    "dist/exchange/index.html": "before",
    "dist/exchange/assets/old.js": "",
    "dist/exchange/friends.json": before,
    "node_modules/vite/bin/vite.js": 'import { cpSync, writeFileSync } from "node:fs"; const out = process.argv[process.argv.indexOf("--outDir") + 1]; cpSync("public", out, { recursive: true }); writeFileSync(`${out}/index.html`, "after");',
  });
  const { child, over, until, said } = run(dir, "--live", "--apps", "site,exchange");
  await until("Live: the pages are in dist/");
  assert.equal(said().split("friends.json cannot be used").length - 1, what.startsWith("goes on") ? 1 : 0);
  assert.deepEqual(["index.html", "market.json", "friends.json"].map((file) => readFileSync(join(dir, "dist/exchange", file), "utf8")), ["after", '{"app":"A"}', now]);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("a new build of the site keeps every SDK file that was released", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "dist/site/index.html": "before",
    "dist/site/assets/old.js": "",
    "dist/site/flyby-sdk-11111111.tgz": "only served",
    "dist/site/flyby-sdk.tgz": "older",
    "site/data/flyby-sdk-22222222.tgz": "only kept",
    "site/data/flyby-sdk.tgz": "newest",
    "node_modules/vite/bin/vite.js": 'import { mkdirSync, writeFileSync } from "node:fs"; const out = process.argv[process.argv.indexOf("--outDir") + 1]; mkdirSync(out, { recursive: true }); writeFileSync(`${out}/index.html`, "after");',
  });
  const { child, over } = run(dir, "--live", "--apps", "site");
  const page = join(dir, "dist/site/index.html");
  while (!existsSync(page) || readFileSync(page, "utf8") !== "after") await sleep(20);
  const files = Object.fromEntries(["flyby-sdk-11111111.tgz", "flyby-sdk-22222222.tgz", "flyby-sdk.tgz"].map((file) => [file, readFileSync(join(dir, "dist/site", file), "utf8")]));
  assert.deepEqual(files, { "flyby-sdk-11111111.tgz": "only served", "flyby-sdk-22222222.tgz": "only kept", "flyby-sdk.tgz": "newest" });
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("an app that is left out is not kept up, and one that is up is", { timeout: 60_000 }, async () => {
  const counts = 'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"; mkdirSync("public", { recursive: true }); writeFileSync("public/app.json", "{}"); appendFileSync("runs", "1");';
  const dir = await folder({ "apps/auction/deploy.ts": counts, "apps/auction/house/main.ts": FAILS, "apps/dice/deploy.ts": counts });
  const start = join(dir, "start.ts");
  writeFileSync(start, readFileSync(start, "utf8").replace("sleep(1_200_000);\n      if", "sleep(300);\n      if"));
  const { child, over, until } = run(dir, "--apps", "site,dice,auction");
  await until("Ctrl-C stops everything");
  const runs = (app: string) => readFileSync(join(dir, "apps", app, "runs"), "utf8").length;
  // One may be going on.
  await sleep(1000);
  const [dice, auction] = [runs("dice"), runs("auction")];
  while (runs("dice") < dice + 3) await sleep(20);
  assert.equal(runs("auction"), auction);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("on a server a page is only told of a contract that it was made for", { timeout: 60_000 }, async () => {
  const says = (its: object) => `import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("public", { recursive: true }); writeFileSync("public/app.json", '${JSON.stringify(its)}');`;
  const dir = await folder({
    // The same older contract, one that this code's page fits, and an older one that came in between.
    "apps/dice/deploy.ts": says({ app: "A", old: true, stopped: true }), "apps/auction/deploy.ts": says({ app: "B" }), "apps/budget/deploy.ts": says({ app: "B", old: true }),
    ...Object.fromEntries(["dice", "auction", "budget"].flatMap((name) => [[`dist/${name}/app.json`, '{"app":"A"}'], [`dist/${name}/index.html`, "before"], [`dist/${name}/assets/before.js`, ""]])),
    "node_modules/vite/bin/vite.js": 'import { cpSync, mkdirSync, writeFileSync } from "node:fs"; const to = process.argv[process.argv.indexOf("--outDir") + 1]; mkdirSync(`${to}/assets`, { recursive: true }); cpSync("public", to, { recursive: true }); writeFileSync(`${to}/index.html`, "new");',
  });
  const { child, over, until, said } = run(dir, "--live", "--apps", "site,dice,auction,budget");
  await until("Live: the pages are in dist/");
  const up = (name: string) => [readFileSync(join(dir, "dist", name, "index.html"), "utf8"), JSON.parse(readFileSync(join(dir, "dist", name, "app.json"), "utf8"))];
  assert.deepEqual(["dice", "auction", "budget"].map(up), [["before", { app: "A", old: true, stopped: true }], ["new", { app: "B" }], ["before", { app: "A" }]]);
  assert.match(said(), /budget: the page that is up is for another contract/);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("a start on a session with a Tapline market that only an older version can end touches nothing", { timeout: 60_000 }, async () => {
  const market = (its: object) => JSON.stringify({ app: "A", hash: "00", mostLost: 2500, funded: true, ...its });
  const files = { "gateway/data/testnet/session.json": '{"port":"P"}', "apps/tapline/keeper/main.ts": READY, "dist/tapline/index.html": "before", "dist/tapline/assets/before.js": "", "apps/tapline/public/market.json": "{}", "node_modules/vite/bin/vite.js": 'import { mkdirSync, writeFileSync } from "node:fs"; const to = process.argv[process.argv.indexOf("--outDir") + 1]; mkdirSync(`${to}/assets`, { recursive: true }); writeFileSync(`${to}/index.html`, "new");' };
  const old = await folder({ ...files, "apps/tapline/data/testnet/market-P.json": market({}) });
  const first = run(old, "--live", "--apps", "site,tapline");
  assert.equal(await first.over, 1);
  assert.match(first.said(), /^This session has a Tapline market that another version made .*Go back to it and end the session with it.* its other apps stand still too, and nobody can withdraw/);
  assert.deepEqual([existsSync(join(old, "gateway/gateway.pid")), readFileSync(join(old, "dist/tapline/index.html"), "utf8")], [false, "before"]);

  // One of an earlier session holds nothing up.
  const dir = await folder({ ...files, "apps/tapline/data/testnet/market-Q.json": market({}), "apps/tapline/data/testnet/market-P.json": market({ layout: 1 }) });
  const { child, over, until } = run(dir, "--live", "--apps", "site,tapline");
  await until("Live: the pages are in dist/");
  assert.equal(readFileSync(join(dir, "dist/tapline/index.html"), "utf8"), "new");
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("while one app never gets ready, the others are kept up and a session that hangs is started again", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "gateway/src/main.ts": GATEWAY.replace(READY, `import { createServer } from "node:http";
let block = 0;
createServer((_, answer) => { if (!existsSync("hangs")) block++; answer.end(JSON.stringify({ block })); }).listen(8787, "127.0.0.1");
${READY}`),
    "apps/budget/shop/main.ts": "setTimeout(() => {}, 60_000);",
    "apps/dice/deploy.ts": 'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"; mkdirSync("public", { recursive: true }); writeFileSync("public/app.json", "{}"); appendFileSync("runs", "1");',
    "node_modules/vite/bin/vite.js": 'import { mkdirSync } from "node:fs"; mkdirSync(`${process.argv[process.argv.indexOf("--outDir") + 1]}/assets`, { recursive: true });',
  });
  const start = join(dir, "start.ts"), main = join(dir, "gateway/src/main.ts");
  const text = readFileSync(start, "utf8");
  writeFileSync(main, readFileSync(main, "utf8").replace("8787", /127\.0\.0\.1:(\d+)\/status/.exec(text)![1]!));
  writeFileSync(start, text.replace("sleep(1_200_000);\n      if", "sleep(300);\n      if").replace("sleep(30_000)", "sleep(200)"));
  const { over, said } = run(dir, "--live", "--apps", "site,dice,budget");
  const runs = join(dir, "apps/dice/runs");
  while (!existsSync(runs) || readFileSync(runs, "utf8").length < 4) await sleep(20);
  assert.doesNotMatch(said(), /has made no block/);
  writeFileSync(join(dir, "gateway/hangs"), "");
  assert.equal(await over, 1);
  assert.match(said(), /The session has made no block for three minutes/);
  assert.doesNotMatch(said(), /Live: the pages/);
});

test("on a server an app that hangs before it is ready is started again, and then all is up", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "apps/budget/shop/main.ts": `import { appendFileSync, readFileSync } from "node:fs"; appendFileSync("runs", "1"); if (readFileSync("runs", "utf8").length > 1) console.log('{"kind":"ready"}'); setTimeout(() => {}, 60_000);`,
    "node_modules/vite/bin/vite.js": 'import { mkdirSync } from "node:fs"; mkdirSync(`${process.argv[process.argv.indexOf("--outDir") + 1]}/assets`, { recursive: true });',
  });
  const start = join(dir, "start.ts");
  writeFileSync(start, readFileSync(start, "utf8").replace("LIVE_LIMIT_MS = 3_600_000", "LIVE_LIMIT_MS = 3000"));
  const { child, until, over, said } = run(dir, "--live", "--apps", "site,budget");
  await until("Live: the pages");
  assert.match(said(), /budget was not ready after 0\.05 minutes/);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("the pages are told which apps a start leaves out, and those of a server never", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "node_modules/vite/bin/vite.js": 'import { mkdirSync, writeFileSync } from "node:fs"; writeFileSync("told", process.env.VITE_LEFT_OUT ?? "nothing"); const at = process.argv.indexOf("--outDir"); if (at > 0) { mkdirSync(process.argv[at + 1], { recursive: true }); writeFileSync(`${process.argv[at + 1]}/index.html`, ""); } else { console.log("ready in 1 ms"); setTimeout(() => {}, 60_000); }',
  });
  const told = async (up: string, ...args: string[]) => {
    const { child, over, until } = run(dir, ...args);
    await until(up);
    child.kill("SIGTERM");
    assert.equal(await over, 0);
    return ["site", "apps/budget"].map((page) => readFileSync(join(dir, page, "told"), "utf8"));
  };
  const names = [...readFileSync(join(dir, "start.ts"), "utf8").matchAll(/\b(\w+): "\d+"/g)].map(([, name]) => name!);
  const rest = names.filter((name) => !["site", "budget", "dice"].includes(name)).join();
  assert.equal(rest.split(",").length, 9);
  // Dice runs elsewhere, and what was set before counts for nothing.
  Object.assign(process.env, { VITE_DICE: "https://dice.test", VITE_LEFT_OUT: "budget" });
  try {
    assert.deepEqual(await told("Ctrl-C stops everything", "--apps", "site,budget"), [rest, rest]);
    assert.deepEqual(await told("Live: the pages are in dist/", "--live", "--apps", "site,budget"), ["nothing", "nothing"]);
    assert.equal((await told("Ctrl-C stops everything", "--apps", "budget"))[1], `site,${rest}`);
    // One that was asked for and can't come up is a fault, and no choice of who started it.
    const taken = Number(/auction: "(\d+)"/.exec(readFileSync(join(dir, "start.ts"), "utf8"))![1]);
    const other = createServer().listen(taken);
    undo.push(() => other.close());
    await new Promise((done) => other.once("listening", done));
    assert.deepEqual(await told("Left out, for the reasons above: Auction", "--apps", "site,budget,auction"), Array(2).fill(rest.replace("auction,", "")));
  } finally {
    delete process.env.VITE_DICE;
    delete process.env.VITE_LEFT_OUT;
  }
});

test("an app whose port is taken, one that never gets ready and one without a page are left out, with their programs", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "apps/auction/house/main.ts": 'console.error("Stellar does not answer"); setTimeout(() => {}, 60_000);',
    "apps/predict/deploy.ts": 'import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("public"); writeFileSync("public/app.json", "{}");',
    "apps/predict/house/main.ts": `import { writeFileSync } from "node:fs"; writeFileSync("house.pid", String(process.pid)); ${READY}`,
    "node_modules/vite/bin/vite.js": 'if (process.cwd().endsWith("predict")) { console.error("Error: No room\\n    at a"); process.exit(1); } console.log("ready in 1 ms"); setTimeout(() => {}, 60_000);',
  });
  const [, taken] = /dice: "(\d+)"/.exec(readFileSync(join(dir, "start.ts"), "utf8"))!;
  // As Vite serves another project, at the address that a browser may ask first for localhost.
  const other = createServer().listen(Number(taken), "::1");
  undo.push(() => other.close());
  await new Promise((done) => other.once("listening", done));
  const { child, over, until, said } = run(dir, "--apps", "site,dice,auction,predict,budget");
  await until("Ctrl-C stops everything");
  assert.match(said(), new RegExp(`Dice is left out, and everything else goes on: port ${taken} is in use\\. Stop what uses it`));
  assert.match(said(), /Auction is left out.*: auction was not ready after 0\.25 minutes: Stellar does not answer\. To see/);
  assert.match(said(), /Predict is left out.*: predict page stopped \(1\): No room\. To see/);
  assert.match(said(), /\nFlyby +http.*\nBudget +http.*\nGateway +http.*\nLeft out, for the reasons above: Dice, /);
  // It is told to end as the page fails, and nobody waits for it. If it does not, the test runs out of time.
  while (isThere(Number(readFileSync(join(dir, "apps/predict/house.pid"), "utf8")))) await sleep(20);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("a gateway that was killed has its engine ended by the stop", { timeout: 60_000, skip: noPs }, async () => {
  const dir = await folder();
  const { over, until, said } = run(dir, "--apps", "budget");
  await until("Ctrl-C stops everything");
  process.kill(pidIn(dir, "gateway.pid"), "SIGKILL");
  assert.equal(await over, 1);
  assert.match(said(), /Stopped/);
  assert.ok(!isThere(pidIn(dir, "engine.pid")));
});

test("an engine whose runner was killed is ended by the stop too", { timeout: 60_000, skip: noPs }, async () => {
  const dir = await folder({ "gateway/src/main.ts": GATEWAY.replace("process.on(", 'runner.on("exit", () => process.exit(1));\nprocess.on(') });
  const { over, until, said } = run(dir, "--apps", "budget");
  await until("Ctrl-C stops everything");
  const engine = pidIn(dir, "engine.pid");
  const runner = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(engine)], { encoding: "utf8" }));
  process.kill(runner, "SIGKILL");
  assert.equal(await over, 1);
  assert.match(said(), /Stopped/);
  assert.ok(!isThere(engine));
});

const MEMBER = `import { existsSync } from "node:fs";
if (existsSync(process.argv[process.argv.indexOf("--dir") + 1] + "/bad")) throw new Error("seen.db is missing");
if (existsSync(process.argv[process.argv.indexOf("--dir") + 1] + "/slow")) {
  console.log("starting");
  await new Promise((next) => setTimeout(next, 60_000));
}
${READY}`;
/** A session whose council has two members here, the first of which refuses to start. */
async function council(threshold: number) {
  const ports = [await freePort(), await freePort()];
  const dir = await folder({
    "gateway/src/member-main.ts": MEMBER,
    "gateway/data/testnet/session.json": JSON.stringify({ council: { threshold, members: ports.map((port) => ({ url: `http://127.0.0.1:${port}/` })) } }),
    [`gateway/data/member-testnet-${ports[0]}/bad`]: "",
  });
  const start = join(dir, "start.ts");
  writeFileSync(start, readFileSync(start, "utf8").replace("8790 + 2 * i", `[${ports}, 1, 2, 3][i]!`));
  return { dir, bad: join(dir, `gateway/data/member-testnet-${ports[0]}/bad`), name: `member ${ports[0]}`, other: ports[1] };
}

test("a member that refuses to start holds up no session that has enough others", { timeout: 60_000 }, async () => {
  const { dir, bad, name } = await council(2);
  const { child, over, until, said } = run(dir, "--apps", "budget");
  await until("Ctrl-C stops everything");
  assert.match(said(), new RegExp(`seen\\.db is missing[^]*${name} did not start, for the reason above.*the others are enough[^]*Opening a session`));
  assert.doesNotMatch(said(), new RegExp(`${name}: .*ready`));
  rmSync(bad);
  await until(`${name}: {"kind":"ready"}`);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("a session waits for a member that it can't do without", { timeout: 60_000 }, async () => {
  const { dir, bad, name } = await council(3);
  const { child, over, until, said } = run(dir, "--apps", "budget");
  await until(`${name} did not start, for the reason above, and is tried again every few seconds. The session waits for it`);
  await sleep(500);
  assert.doesNotMatch(said(), /Opening a session/);
  rmSync(bad);
  await until("Ctrl-C stops everything");
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("fewer members than the session has are left to the session to refuse", { timeout: 60_000 }, async () => {
  const { dir, bad, name } = await council(3);
  const { child, over, until } = run(dir, "--council", "1", "--apps", "budget");
  await until(`${name} did not start`);
  rmSync(bad);
  await until("Opening a session");
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});

test("a stop while a member starts opens nothing any more", { timeout: 60_000 }, async () => {
  const { dir, bad, name, other } = await council(2);
  rmSync(bad);
  mkdirSync(join(dir, `gateway/data/member-testnet-${other}/slow`), { recursive: true });
  const { child, over, until, said } = run(dir, "--apps", "budget");
  await until(`${name}: {"kind":"ready"}`);
  await until(`member ${other}: starting`);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
  assert.doesNotMatch(said(), /did not start|Opening a session/);
});

test("a start beside a session that is still opening says so, and starts nothing", { timeout: 60_000 }, async () => {
  const dir = await folder();
  const lock = new DatabaseSync(join(dir, "gateway/data/testnet/lock.db"));
  undo.push(() => lock.close());
  lock.exec("BEGIN EXCLUSIVE");
  const { over, said } = run(dir, "--apps", "budget");
  assert.equal(await over, 1);
  assert.match(said(), /^A session on testnet is opening or ending in this folder already\./);
  assert.ok(!existsSync(join(dir, "gateway/gateway.pid")));
});

test("a start that is turned away says nothing about the engine of the session that runs", { timeout: 60_000 }, async () => {
  const dir = await folder({ "gateway/src/main.ts": 'throw new Error("Another gateway is using this folder");' });
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  undo.push(() => other.kill());
  mkdirSync(join(dir, "gateway/data/testnet/chain"));
  writeFileSync(join(dir, "gateway/data/testnet/chain/hog-devnode.pid"), String(other.pid));
  const began = Date.now();
  const { over, said } = run(dir, "--apps", "budget");
  assert.equal(await over, 1);
  assert.ok(Date.now() - began < 15_000);
  assert.match(said(), /Another gateway is using/);
  assert.doesNotMatch(said(), /still ending/);
  assert.ok(isThere(other.pid!));
});

test("a Node that can't read the code, a Mac that can't run the engine and a full disk are named at once, before anything is installed", { timeout: 60_000 }, async () => {
  const dir = await folder({
    "mac.cjs": 'Object.defineProperty(process, "platform", { value: "darwin" }); Object.defineProperty(process, "arch", { value: "x64" }); const cp = require("child_process"), real = cp.execFileSync; cp.execFileSync = (file, ...rest) => (file === "/usr/sbin/sysctl" ? "0" : real(file, ...rest)); require("module").syncBuiltinESMExports();',
    "disk.cjs": 'const fs = require("fs"); fs.statfsSync = () => ({ bavail: Number(process.env.FREE_GB), bsize: 1e9 }); require("module").syncBuiltinESMExports();',
  });
  cpSync(new URL("../old-node.cjs", import.meta.url), join(dir, "old-node.cjs"));
  rmSync(join(dir, "gateway/data"), { recursive: true });
  const says = (args: string[], env = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: { ...process.env, FLYBY_ENGINE: "", ...env } });
    return [status, stdout + stderr] as const;
  };
  assert.deepEqual(says(["old-node.cjs"]), [0, ""]);
  const [old, why] = says(["--no-experimental-strip-types", "old-node.cjs"]);
  assert.deepEqual([old, /^Flyby needs Node 22\.18, 23\.6 or newer, and this is /.test(why)], [1, true]);
  const [intel, chip] = says(["-r", "./mac.cjs", "start.ts"]);
  assert.deepEqual([intel, /^The engine doesn't run on a Mac with an Intel chip.*docker compose up/.test(chip)], [1, true], chip);
  const [full, disk] = says(["-r", "./disk.cjs", "start.ts"], { FREE_GB: "1" });
  assert.deepEqual([full, /^Only 1 GB of disk are free.*Make room/.test(disk)], [1, true], disk);
  const [both, not] = says(["start.ts", "--release"], { FLYBY_ENGINE: "elsewhere" });
  assert.deepEqual([both, /^--release takes Thruput's release, and FLYBY_ENGINE names .*elsewhere\. Leave one of them out\.$/m.test(not)], [1, true], not);
  // Without another engine on this computer.
  rmSync(join(dir, ".tools"), { recursive: true });
  const [bare, most] = says(["-r", "./disk.cjs", "start.ts", "--release"], { FREE_GB: "4", PATH: "/usr/bin:/bin" });
  assert.deepEqual([bare, /^Only 4 GB of disk are free, and a new session needs 5 to start/.test(most)], [1, true], most);
  // Our build takes far less than building the release.
  const [, less] = says(["-r", "./disk.cjs", "start.ts"], { FREE_GB: "1", PATH: "/usr/bin:/bin" });
  assert.match(less, ours ? /^Only 1 GB .* needs 2 to start/ : /^Only 1 GB .* needs 5 to start/);
  rmSync(join(dir, "node_modules"), { recursive: true });
  const [first, more] = says(["-r", "./disk.cjs", "start.ts", "--release"], { FREE_GB: "4", PATH: "/usr/bin:/bin" });
  assert.deepEqual([first, /^Only 4 GB of disk are free, and a new session needs 5 to start/.test(more)], [1, true], more);
  assert.ok(!existsSync(join(dir, "gateway/gateway.pid")));
});

test("our build of the engine runs once it's there, unless Thruput's release is asked for", { timeout: 60_000, skip: !ours && "There is none for this system" }, async () => {
  // A public session fetches none, and runs one that is there.
  for (const [runs, ...args] of [["(ours) flyby.0"], ["(test)", "--release"], ["(ours) flyby.0", "--live"]] as const) {
    const dir = await folder({
      [`${ours}/thruput`]: `#!/bin/sh\necho "thruput ${THRUPUT} (ours) flyby.0"\n`,
      [`${ours}/hog-devnode`]: `#!/bin/sh\necho hog-devnode ${CORE}\n`,
    });
    for (const name of ["thruput", "hog-devnode"]) chmodSync(join(dir, ours!, name), 0o755);
    writeFileSync(join(dir, ours!, "files.txt"), listOf(join(dir, ours!)));
    const { child, over, said } = runAny(dir, "--apps", "site", ...args);
    // The gateway starts once the engine is there. A public session gets no further without its pages.
    while (!existsSync(join(dir, "gateway/gateway.pid"))) await sleep(20);
    assert.match(said(), new RegExp(`The engine is thruput \\S+ ${runs.replace(/[().]/g, "\\$&")} with hog-devnode \\S+, from \\S+\\. .*(npm start|FLYBY_ENGINE)`));
    assert.equal(readFileSync(join(dir, "gateway/engine.txt"), "utf8"), join(dir, runs === "(test)" ? ".tools/bin" : ours!));
    assert.doesNotMatch(said(), /Fetching|without it/);
    child.kill("SIGINT");
    await over;
  }
});

test("an option that the gateway would refuse is refused before anything is fetched or started", { timeout: 60_000 }, async () => {
  const dir = await folder({ "package-lock.json": "{}" });
  for (const [options, why] of [
    [["--council=3", "--council=1"], /--council is given twice/], [["--cap=XLM=5", "--cap=XLM=6"], /--cap XLM is given twice/], [["--cash-outs="], /--cash-outs is given, but empty/],
    [["--app-fees=x"], /Give --app-fees a whole number from 1/], [["--council=GA,"], /One place in the list of --council is empty/], [["--apps=site,"], /One place in the list of --apps is empty/],
    [["--cap=XLM"], /Write a limit as XLM=5000000, not XLM/], [["--cap=EUR=5"], /This session has no EUR/], [["--keep-hours=x"], /Give --keep-hours a number of hours/],
  ] as const) {
    const it = run(dir, ...options);
    assert.equal(await it.over, 1);
    assert.match(it.said(), why);
    assert.doesNotMatch(it.said(), /npm|Opening a session/);
  }
  // Our servers start with these lines, and most of what they name isn't set.
  for (const file of ["compose.yaml", "region.yaml"]) {
    const [, line] = /^ +command: node start\.ts (.+)$/m.exec(readFileSync(new URL(`../live/${file}`, import.meta.url), "utf8"))!;
    const its = execFileSync("/bin/sh", ["-c", `printf '%s\\n' ${line}`], { encoding: "utf8", env: {} }).trimEnd().split("\n");
    assert(its.includes("--council=") && its.includes("--keep-hours="), file);
    const it = run(dir, ...its, "--cap=EUR=5");
    assert.equal(await it.over, 1);
    assert.match(it.said(), /This session has no EUR/, file);
  }
});

test("a session's file that was cut short is told in words, and nothing starts", { timeout: 60_000 }, async () => {
  const cut = '{"hub":"CHUB","council":{"members":[{"ur';
  const dir = await folder({ "gateway/data/testnet/session.json": cut });
  const { over, said } = run(dir, "--apps", "site");
  assert.equal(await over, 1);
  assert.match(said(), /^\S*session\.json is not complete, so nobody knows which session this is\. Bring back its whole folder .*Delete nothing there\.\n$/);
  const file = join(dir, "gateway/data/testnet/session.json");
  assert.equal(readFileSync(file, "utf8"), cut);
  // One that can't be read is not damaged. A folder in its place can't, by root either.
  rmSync(file);
  mkdirSync(file);
  const second = run(dir, "--apps", "site");
  assert.notEqual(await second.over, 0);
  assert.match(second.said(), /EISDIR/);
  assert.doesNotMatch(second.said(), /Bring back/);
});

test("a start beside a session names it before anything else", { timeout: 60_000 }, async () => {
  const server = createServer((_, res) => res.end(JSON.stringify({ hub: "CHUB", network: { passphrase: "Test SDF Network ; September 2015" } }))).listen(0, "127.0.0.1");
  undo.push(() => server.close());
  await new Promise((done) => server.once("listening", done));
  const dir = await folder({}, (server.address() as AddressInfo).port);
  const { over, said } = run(dir, "--apps", "budget");
  assert.equal(await over, 1);
  assert.match(said(), /^Flyby runs already, with a session on testnet whose hub is CHUB\. Stop it first/);
  assert.ok(!existsSync(join(dir, "gateway/gateway.pid")));
});

test("an app that its setup leaves on another session is left out at once, also on a server", { timeout: 60_000 }, async () => {
  for (const [args, up] of [[[], "Ctrl-C stops everything"], [["--live"], "Live: the pages are in dist/"]] as [string[], string][]) {
    const dir = await folder({
      "apps/dice/deploy.ts": 'import { appendFileSync } from "node:fs"; appendFileSync("runs", "."); console.error("Another session has dice now"); process.exit(3);',
      ...(args.length && { "node_modules/vite/bin/vite.js": 'import { cpSync, mkdirSync, writeFileSync } from "node:fs"; const to = process.argv[process.argv.indexOf("--outDir") + 1]; mkdirSync(`${to}/assets`, { recursive: true }); cpSync("public", to, { recursive: true }); writeFileSync(`${to}/index.html`, "new");' }),
    });
    const { child, over, until, said } = run(dir, ...args, "--apps", "site,dice,budget");
    await until(up);
    assert.match(said(), /Another session has dice now[^]*Dice is left out, and everything else goes on: dice setup left the app where it is, for the reason above/i);
    assert.equal(readFileSync(join(dir, "apps/dice/runs"), "utf8"), ".");
    child.kill("SIGTERM");
    assert.equal(await over, 0);
  }
});

test("the site comes up without its counter while another session has that", { timeout: 60_000 }, async () => {
  const dir = await folder({ "apps/starter/deploy.ts": 'console.error("Another session has the counter now"); process.exit(3);' });
  const { child, over, until, said } = run(dir, "--apps", "site,budget");
  await until("Ctrl-C stops everything");
  assert.match(said(), /Another session has the counter now[^]*The counter on the site is left out: site setup left the app where it is, for the reason above/);
  assert.match(said(), /\nFlyby +http.*\nBudget +http/);
  child.kill("SIGTERM");
  assert.equal(await over, 0);
});
