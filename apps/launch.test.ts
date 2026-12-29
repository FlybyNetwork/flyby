import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { StrKey, xdr } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import type { App } from "./launch.ts";
import { address } from "./pretend.ts";

const code = (path: string) => readFileSync(new URL(`../contracts/${path}`, import.meta.url));
const hashOf = (...files: string[]) => createHash("sha256").update(Buffer.concat(files.map(code))).digest("hex");
const [session, stellar] = ["engine/dice.rv32a", "stellar/flyby_dice.wasm"];
const built = hashOf(session, stellar);
const PORT = toBase58(address(8));
const HOME = "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI";

const flyby = {
  status: {
    network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, port: PORT,
    tasks: toBase58(address(4)), random: toBase58(address(5)), tokens: [{ engine: toBase58(address(6)) }], feeds: [{ engine: toBase58(address(7)) }],
  },
  faucet: async () => {},
  client: { getBalance: async () => ({ rawBalance: 1000n * sdk.TOKEN }) },
  wallet: () => ({ account: { address: address(2) } }),
};
/** What Stellar has of the contract there: its code, and the contract on the session that it knows. Nothing if it is gone. */
let there: { wasm: string; app?: number } | undefined;
const instance = ({ wasm, app }: { wasm: string; app?: number }) => ({ val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: {
  executable: { type: "contractExecutableWasm", wasmHash: { toBytes: () => Buffer.from(wasm, "hex") } },
  storage: app === undefined ? null : [{ val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(1), xdr.ScVal.scvBytes(address(app))]) }],
} } } } });
beforeEach(() => { there = { wasm: hashOf(stellar), app: 1 }; });
let isDown = false;
let stale = false;
let canDeploy = false;
mock.module("./stale.ts", { namedExports: { isStale: () => stale } });
mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby, deploy: async () => canDeploy ? address(3) : Promise.reject(new Error("no session")), lasting: async () => {}, uploadCode: async () => new Uint8Array(32), openRpc: () => ({ getContractData: async () => there ? instance(there) : Promise.reject(isDown ? new Error("fetch failed") : { code: 404 }) }) } });
const { launch } = await import("./launch.ts");

/** Runs the setup of an app whose contracts are on Stellar and on the session already. */
async function again(saved: object, result: () => unknown = () => null, ...flags: string[]) {
  return set(saved, { join: async () => ({ signAndSend: async () => ({ get result() { return result(); } }) }) }, ...flags);
}
async function set(saved: object, app: object, ...flags: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const [file, out] = [join(dir, `app-${PORT}.json`), join(dir, "app.json")];
  const seeds = { stellar: "11".repeat(32), engine: "22".repeat(32) };
  writeFileSync(file, JSON.stringify({ ...seeds, home: HOME, app: toBase58(address(1)), funded: true, ...saved }));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, ...flags];
  class Home {}
  try {
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: () => ({}),
      ...app,
    } as unknown as App<Home>);
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    process.argv = args;
    Object.assign(saved, JSON.parse(readFileSync(file, "utf8")));
    rmSync(dir, { recursive: true });
  }
}

test("a page is told whether its contracts are older than the ones it would be built for", async () => {
  const at = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, home: HOME, app: toBase58(address(1)) };
  assert.deepEqual(await again({ hash: built }), at);
  assert.deepEqual(await again({ hash: "of other code" }), { ...at, old: true });
});

test("the contract on Stellar is told of the session unless it says that it knows it, whatever was saved", async () => {
  let joins = 0;
  const result = () => void joins++;
  await again({ hash: built }, result);
  assert.equal(joins, 0);
  // Also after the app was on another session meanwhile.
  for (const app of [undefined, 2]) {
    there = { wasm: hashOf(stellar), app };
    await again({ hash: built }, result);
  }
  assert.equal(joins, 2);
  await assert.rejects(again({ hash: built }, () => { throw new Error("Transaction failed!"); }), /Transaction failed/);
});

test("an app that was set up starts while Stellar doesn't answer, and nothing new does", async (t) => {
  [there, isDown] = [undefined, true];
  t.after(() => { isDown = false; });
  t.mock.method(console, "warn", () => {});
  const page = await again({ hash: built }, () => { throw new Error("joined"); });
  assert.deepEqual([page.home, page.old], [HOME, undefined]);
  for (const saved of [{ hash: "of other code" }, { hash: built, app: undefined }]) await assert.rejects(again(saved), /fetch failed/);
});

test("a contract changed after its build never goes out, and one that is out stays in use", async (t) => {
  stale = true;
  t.after(() => { stale = false; });
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  await again({ hash: built });
  for (const [saved, ...flags] of [[{ app: undefined }], [{ hash: built }, "--replace"]] as [object, ...string[]][]) {
    await assert.rejects(again(saved, undefined, ...flags), /^Error: exit$/);
    assert.equal(said.pop(), "The contracts of dice were changed after they were built. Build them first: npm run contracts -- dice");
  }
});

test("a deployment says that it takes a while, and a start with nothing to deploy doesn't", async (t) => {
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  await again({ hash: built });
  assert.equal(said.filter((line) => line.startsWith("Deploying")).length, 0);
  await assert.rejects(again({ hash: built, app: undefined, home: undefined }));
  assert.equal(said.at(-1), "Deploying dice to the session and Stellar, which takes about 20 seconds");
});

/** Sets an app up on this session that was on another one before, whose hub was `hub`. */
async function moved(hub: string, joins: unknown[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const out = join(dir, "app.json");
  writeFileSync(join(dir, "app-before.json"), JSON.stringify({ stellar: "33".repeat(32), engine: "44".repeat(32), hash: built, home: HOME, app: toBase58(address(1)), funded: true }));
  writeFileSync(out, JSON.stringify({ hub, home: HOME }));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, "--keep-stellar"];
  mock.method(process, "exit", () => { throw new Error("exit"); });
  class Home {}
  try {
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: () => ({}),
      deploy: () => { throw new Error("a new contract on Stellar"); },
      join: async (_: Home, to: unknown) => (joins.push(to), { signAndSend: async () => ({ result: null }) }),
    } as unknown as App<Home>);
    return { page: JSON.parse(readFileSync(out, "utf8")), saved: JSON.parse(readFileSync(join(dir, `app-${PORT}.json`), "utf8")) };
  } finally {
    process.argv = args;
    mock.restoreAll();
    rmSync(dir, { recursive: true });
  }
}

test("a contract on Stellar stays with --keep-stellar, and is told of the new one on the session", async () => {
  canDeploy = true;
  const joins: unknown[] = [];
  const { page, saved } = await moved(HOME, joins);
  assert.deepEqual([page.home, page.app], [HOME, toBase58(address(3))]);
  assert.equal(saved.stellar, "33".repeat(32));
  assert.notEqual(saved.engine, "44".repeat(32));
  assert.deepEqual(joins, [{ operator: 1, engine_app: Buffer.from(address(3)) }]);
  // Also with a file from before, which has one hash for both, and `npm run dev` after it.
  const before = { hash: "of other code" };
  for (const flag of ["--keep-stellar", "--replace"]) {
    const replaced = await again(before, undefined, flag);
    assert.deepEqual([replaced.home, replaced.app, replaced.old], [HOME, toBase58(address(3)), undefined]);
  }
});

test("a contract that goes by another hub can't be kept", async () => {
  await assert.rejects(moved(`C${"B".repeat(55)}`), /exit/);
});

test("a changed contract on Stellar that stayed counts as old, and --replace still deploys it", async () => {
  canDeploy = true;
  const other = StrKey.encodeContract(Buffer.alloc(32, 9));
  const deploy = async () => ({ signAndSend: async () => ({ result: { options: { contractId: other } } }) });
  const saved = { hash: "before" };
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  for (const now of [{ wasm: "00".repeat(32) }, undefined]) {
    there = now;
    const kept = await again(saved, undefined, "--keep-stellar");
    assert.deepEqual([kept.home, kept.app, kept.old], [HOME, toBase58(address(3)), true]);
    assert.notEqual(saved.hash, built);
    assert.equal((await again(saved)).old, true);
    const page = await set(saved, { deploy, join }, "--replace");
    assert.deepEqual([page.home, page.old, saved.hash], [other, undefined, built]);
    Object.assign(saved, { hash: "before", code: "before", home: HOME });
  }
});

test("a contract on Stellar can't stay while its only record is with the old one on the session", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  let joins = 0;
  const join = async () => (joins++, { signAndSend: async () => ({ result: null }) });
  const saved = { code: "before", app: toBase58(address(1)) };
  const elsewhere = async () => { throw new Error("Another session has this record: open it with `findSession`"); };
  for (const joined of [async () => true, elsewhere]) {
    await assert.rejects(set(saved, { join, joined }, "--keep-stellar"), /^Error: exit$/);
    assert.match(said.pop()!, /still on a session\. Bring it home first/);
    assert.deepEqual([saved.app, saved.code], [toBase58(address(1)), "before"]);
  }
  // On a new session a plain start goes on with it, and is refused for the same reason.
  const next = { app: undefined, home: HOME };
  await assert.rejects(set(next, { join, joined: elsewhere }), /^Error: exit$/);
  assert.equal((await set(next, { join, joined: async () => false })).home, HOME);
  joins = 0;
  await set(saved, { join, joined: async () => false }, "--keep-stellar");
  assert.deepEqual([saved.app, joins], [toBase58(address(3)), 1]);
});
