import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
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
let stale = false;
let canDeploy = false;
mock.module("./stale.ts", { namedExports: { isStale: () => stale } });
mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby, deploy: async () => canDeploy ? address(3) : Promise.reject(new Error("no session")), lasting: async () => {}, uploadCode: async () => new Uint8Array(32) } });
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
  assert.deepEqual(await again({ hash: built, joined: true }), at);
  assert.deepEqual(await again({ hash: "of other code", joined: true }), { ...at, old: true });
});

test("an app is joined only once Stellar has done it", async () => {
  const saved: { hash: string; joined?: boolean } = { hash: built };
  await assert.rejects(again(saved, () => { throw new Error("Transaction failed!"); }), /Transaction failed/);
  assert.equal(saved.joined, undefined);
  await again(saved);
  assert.equal(saved.joined, true);
});

test("a contract changed after its build never goes out, and one that is out stays in use", async (t) => {
  stale = true;
  t.after(() => { stale = false; });
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  await again({ hash: built, joined: true });
  for (const [saved, ...flags] of [[{ app: undefined }], [{ hash: built, joined: true }, "--replace"]] as [object, ...string[]][]) {
    await assert.rejects(again(saved, undefined, ...flags), /^Error: exit$/);
    assert.equal(said.pop(), "The contracts of dice were changed after they were built. Build them first: npm run contracts -- dice");
  }
});

test("a deployment says that it takes a while, and a start with nothing to deploy doesn't", async (t) => {
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  await again({ hash: built, joined: true });
  assert.equal(said.filter((line) => line.startsWith("Deploying")).length, 0);
  await assert.rejects(again({ hash: built, app: undefined }));
  assert.equal(said.at(-1), "Deploying dice to the session and Stellar, which takes about 20 seconds");
});

/** Sets an app up on this session that was on another one before, whose hub was `hub`. */
async function moved(hub: string, joins: unknown[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const out = join(dir, "app.json");
  writeFileSync(join(dir, "app-before.json"), JSON.stringify({ stellar: "33".repeat(32), engine: "44".repeat(32), hash: built, home: HOME, app: toBase58(address(1)), funded: true, joined: true }));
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
  const replaced = await again({ code: "of other code", wasm: hashOf(stellar), joined: true }, undefined, "--keep-stellar");
  assert.deepEqual([replaced.home, replaced.app, replaced.old], [HOME, toBase58(address(3)), undefined]);
});

test("a contract that goes by another hub can't be kept", async () => {
  await assert.rejects(moved(`C${"B".repeat(55)}`), /exit/);
});

test("a changed contract on Stellar that stayed counts as old, and --replace still deploys it", async () => {
  canDeploy = true;
  const other = StrKey.encodeContract(Buffer.alloc(32, 9));
  const deploy = async () => ({ signAndSend: async () => ({ result: { options: { contractId: other } } }) });
  // A file from before says only that something changed.
  for (const saved of [{ code: "before", wasm: "before", hash: "before", joined: true }, { hash: "before", joined: true }]) {
    const kept = await again(saved, undefined, "--keep-stellar");
    assert.deepEqual([kept.home, kept.app, kept.old], [HOME, toBase58(address(3)), true]);
    assert.notEqual((saved as { hash: string }).hash, built);
    assert.equal((await again(saved)).old, true);
    const page = await set(saved, { deploy, join: async () => ({ signAndSend: async () => ({ result: null }) }) }, "--replace");
    assert.deepEqual([page.home, page.old, (saved as { hash: string }).hash], [other, undefined, built]);
  }
});

test("a contract on Stellar can't stay while its only record is with the old one on the session", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  let joins = 0;
  const join = async () => (joins++, { signAndSend: async () => ({ result: null }) });
  const saved = { code: "before", wasm: hashOf(stellar), joined: true, app: toBase58(address(1)) };
  const elsewhere = async () => { throw new Error("Another session has this record: open it with `findSession`"); };
  for (const joined of [async () => true, elsewhere]) {
    await assert.rejects(set(saved, { join, joined }, "--keep-stellar"), /^Error: exit$/);
    assert.match(said.pop()!, /still on a session\. Bring it home first/);
    assert.deepEqual([saved.app, saved.code], [toBase58(address(1)), "before"]);
  }
  await set(saved, { join, joined: async () => false }, "--keep-stellar");
  assert.deepEqual([saved.app, joins], [toBase58(address(3)), 1]);
});
