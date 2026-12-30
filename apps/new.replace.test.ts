import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, session, toldOf } from "./pretend.ts";

const root = join(import.meta.dirname, "..");
const { flyby } = session();
// A project asks our live session, unless this says otherwise.
process.env.VITE_GATEWAY = "http://127.0.0.1:1";
/** Which contract on the session is the newest, and how much XLM is in the only budget of the first. */
let [newest, left] = [0, 0n];
/** How many counters the hub has as lent. */
let areLent = 0;
/** The hash of the code that Stellar has. */
let onStellar = "";
const HOME = "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI";
Object.assign(flyby.status, { hub: HOME, account: toBase58(address(3)), feeds: [{ engine: toBase58(address(4)) }], tasks: toBase58(address(4)), keys: toBase58(address(4)) });
Object.assign(flyby, { faucet: async () => {} });
Object.assign(flyby.client, {
  getBalance: async () => ({ rawBalance: 1000n * sdk.TOKEN }),
  getServerLimits: async () => ({ simulationBatch: { maxInvocations: 10 } }),
  getEvents: async ({ filters }: { filters: { addresses: ContractAddress[] }[] }) => ({ events: toBase58(filters[0]!.addresses[0]!) === toBase58(address(21)) ? [{ event: {}, blockHeight: 1n }] : [], nextCursor: null, latestIndexedBlockHeight: 10n ** 12n }),
  readViews: async ({ calls }: { calls: { request: { address: ContractAddress } }[] }) => ({ results: calls.map(({ request }) => {
    const of = toBase58(request.address);
    return { kind: "return", value: of === toBase58(address(21)) ? { over: !left, left } : of === flyby.status.tokens[0]!.engine ? left : 0n };
  }) }),
});
class Home {
  static deploy = async () => ({ signAndSend: async () => ({ result: { options: { contractId: HOME } } }) });
  set_session = async () => ({ signAndSend: async () => ({ result: null }) });
}

/** The session and Stellar as above. pretend.ts takes this away after each test. */
function pretend() {
  mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby, lasting: async () => {}, uploadCode: async (_: unknown, __: unknown, wasm: Buffer) => (onStellar = createHash("sha256").update(wasm).digest("hex"), "hash"), openRpc: () => ({ getSACBalance: async () => ({}), getContractData: async () => toldOf(onStellar), getLedgerEntries: async () => ({ entries: [{}] }) }), openHub: () => ({ held: async () => ({ result: { records: areLent } }) }), deploy: async () => address(20 + ++newest) } });
  for (const name of ["counter", "budget"]) mock.module(`@flyby/sdk/bindings/stellar/${name}/index.js`, { namedExports: { Client: Home } });
}

/** Makes a project and gives what deploys its app, as npm run dev does, after its contracts were built with this code. */
async function project(t: TestContext, from?: string) {
  pretend();
  const out = mkdtempSync(join(tmpdir(), "flyby-replace-"));
  t.after(() => rmSync(out, { recursive: true }));
  execFileSync(process.execPath, ["new.ts", "trial", "--out", out, "--rev", "0".repeat(40), ...(from ? ["--from", from] : [])], { cwd: root });
  symlinkSync(join(root, "node_modules"), join(out, "node_modules"));
  const app = join(out, "apps/trial"), type = from ?? "counter";
  // These two come from the build of its contracts.
  const made = readFileSync(join(root, from ? `apps/${from}/src/${from}.ts` : "sdk/src/bindings/flyby_counter.ts"), "utf8");
  writeFileSync(join(app, "src/trial.ts"), from ? made.replaceAll(`export namespace ${from} `, "export namespace trial ").replaceAll(`export const ${from} `, "export const trial ") : made);
  writeFileSync(join(app, "deploy.ts"), readFileSync(join(app, "deploy.ts"), "utf8").replace("bindings/stellar/trial/", `bindings/stellar/${type}/`));
  for (const side of ["engine", "stellar"]) mkdirSync(join(out, "contracts", side), { recursive: true });
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", (code: number) => { exit = code; throw new Error("exit"); });
  const [cwd, args] = [process.cwd(), process.argv];
  t.after(() => { process.chdir(cwd); process.argv = args; });
  process.chdir(app);
  newest = 0;
  let times = 0, exit = 0;
  const { [`trial`]: its } = from ? await import(pathToFileURL(join(app, "src/trial.ts")).href) : { trial: undefined };
  return {
    said, its, app, code: () => exit,
    /** Gives the address that its page uses then. */
    deploy: async (code: string, ...flags: string[]) => {
      writeFileSync(join(out, "contracts/engine/trial.rv32a"), code);
      writeFileSync(join(out, "contracts/stellar/flyby_trial.wasm"), code);
      exit = 0;
      process.argv = ["node", "deploy.ts", "--replace", ...flags];
      await import(`${pathToFileURL(join(app, "deploy.ts")).href}?${++times}`);
      return JSON.parse(readFileSync(join(app, "public/app.json"), "utf8")).app;
    },
  };
}

test("a new project's counter is replaced each time its contracts change", async (t) => {
  const { deploy, said } = await project(t);
  assert.equal(await deploy("one"), toBase58(address(21)));
  assert.equal(await deploy("two"), toBase58(address(22)));
  assert(said.some((line) => line.startsWith("Replacing ") && line.includes(toBase58(address(21)))));
  assert.equal(await deploy("two"), toBase58(address(22)));
});

test("an app made from a template that holds money looks for it under its own name", async (t) => {
  const { deploy, said, its } = await project(t, "budget");
  t.mock.method(its.v0_1.FundEvent, "decode", () => ({ topics: { budget: 1n }, fields: {} }));
  assert.equal(await deploy("one"), toBase58(address(21)));
  left = 3n * sdk.TOKEN;
  await assert.rejects(deploy("two"), /^Error: exit$/);
  assert.match(said.at(-1)!, /Players still have up to 3\.0000000 XLM there, in 1 place\..* in apps\/trial: node deploy\.ts --replace --leave-open$/);
  left = 0n;
  assert.equal(await deploy("two"), toBase58(address(22)));
});

test("the lines of the guide stop where a contract stays, and npm run dev opens its page", async (t) => {
  const { deploy, app, code } = await project(t);
  t.after(() => { areLent = 0; });
  const guide = readFileSync(join(root, "site/docs/online/index.html"), "utf8");
  const lines = /<pre data-name="In apps\/garden"><code>(node deploy\.ts[^]*?)<\/code>/.exec(guide)![1]!.replaceAll("&amp;", "&");
  assert.equal(lines.split("\n").length, 3);
  const { dev } = JSON.parse(readFileSync(join(app, "package.json"), "utf8")).scripts;
  // Whether the page is made with what the setup ends with, and whether it opens.
  const bin = join(app, "bin");
  mkdirSync(bin);
  mkdirSync(join(app, "data/online"), { recursive: true });
  writeFileSync(join(app, "data/online/app.json"), "{}");
  const does = (what: string) => {
    for (const [name, script] of [["node", `exit ${code()}`], ["npm", "mkdir -p dist"], ["flyby", "exit 0"], ["vite", "touch opened"]] as const) writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    for (const made of ["dist", "opened"]) rmSync(join(app, made), { recursive: true, force: true });
    const { status } = spawnSync("sh", ["-c", what], { cwd: app, env: { PATH: `${bin}:/usr/bin:/bin` } });
    return [status === 0, existsSync(join(app, "dist/app.json")), existsSync(join(app, "opened"))];
  };
  await deploy("one");
  assert.deepEqual([does(lines), does(dev)], [[true, true, false], [true, false, true]]);
  areLent = 1;
  await assert.rejects(deploy("two"), /exit/);
  const online = JSON.parse(readFileSync(join(app, "public/app.json"), "utf8"));
  assert.deepEqual([does(lines), does(dev)], [[false, false, false], [true, false, true]]);
  // On a new session.
  rmSync(join(app, "data/dev"), { recursive: true });
  writeFileSync(join(app, "public/app.json"), JSON.stringify({ ...online, operator: 9 }));
  await assert.rejects(deploy("two"), /exit/);
  assert.deepEqual([does(lines), does(dev)], [[false, false, false], [true, false, true]]);
  areLent = 0;
  await deploy("two");
  assert.deepEqual([does(lines), does(dev)], [[true, true, false], [true, false, true]]);
  // Anything else that goes wrong opens nothing.
  await assert.rejects(deploy("three", "--stop"), /exit/);
  assert.deepEqual([does(lines), does(dev)], [[false, false, false], [false, false, false]]);
});
