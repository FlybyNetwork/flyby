import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import type { App } from "./launch.ts";
import { address } from "./pretend.ts";

const code = (path: string) => readFileSync(new URL(`../contracts/${path}`, import.meta.url));
const built = createHash("sha256").update(code("engine/dice.rv32a")).update(code("stellar/flyby_dice.wasm")).digest("hex");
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
/** What the hub says of the one record. */
let held: { operator: number; engine_app: Uint8Array } | undefined;
const openHub = () => ({ record: async () => ({ result: held }) });
mock.module("./stale.ts", { namedExports: { isStale: () => stale } });
mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby, openHub, uploadCode: async () => Buffer.alloc(32), deploy: async () => canDeploy ? address(3) : Promise.reject(new Error("no session")), lasting: async () => {} } });
const { launch } = await import("./launch.ts");

/** Runs the setup of an app whose contracts are on Stellar and on the session already. */
async function again(saved: object, result: () => unknown = () => null, ...flags: string[]) {
  return set(saved, {}, result, ...flags);
}
async function set(saved: object, more: object, result: () => unknown, ...flags: string[]) {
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
      join: async () => ({ signAndSend: async () => ({ get result() { return result(); } }) }),
      ...more,
    } as unknown as App<Home>);
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    process.argv = args;
    Object.assign(saved, JSON.parse(readFileSync(file, "utf8")));
    rmSync(dir, { recursive: true });
  }
}

test("a page is told whether its contracts are older than the ones it would be built for", async () => {
  const at = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, tokens: flyby.status.tokens, home: HOME, app: toBase58(address(1)) };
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
async function moved(hub: string, joins: unknown[] = [], more: object = {}, then: (again: (...flags: string[]) => Promise<void>) => Promise<void> = (again) => again("--keep-stellar")) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const out = join(dir, "app.json");
  writeFileSync(join(dir, "app-before.json"), JSON.stringify({ stellar: "33".repeat(32), engine: "44".repeat(32), hash: built, home: HOME, app: toBase58(address(1)), funded: true, joined: true }));
  writeFileSync(out, JSON.stringify({ hub, home: HOME }));
  const args = process.argv;
  mock.method(process, "exit", () => { throw new Error("exit"); });
  class Home {}
  const run = async (...flags: string[]) => {
    process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, ...flags];
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: () => ({}),
      deploy: () => { throw new Error("a new contract on Stellar"); },
      join: async (_: Home, to: unknown) => (joins.push(to), { signAndSend: async () => ({ result: null }) }),
      ...more,
    } as unknown as App<Home>);
  };
  try {
    await then(run);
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
  const replaced = await again({ hash: "of other code", joined: true }, undefined, "--keep-stellar");
  assert.deepEqual([replaced.home, replaced.app, replaced.old], [HOME, toBase58(address(3)), undefined]);
});

test("a session without one of the app's tokens is told before anything is kept or deployed", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  const poor = { initialize: (_: unknown, { token }: { token: (symbol: string) => unknown }) => token("TESTUSD") }, ends: string[] = [];
  const { saved: kept } = await moved(HOME, [], poor, async (again) => {
    for (const flags of [["--keep-stellar"], [], ["--replace"]]) await again(...flags).catch((e: Error) => ends.push(e.message));
  });
  assert.deepEqual([ends, said, kept.home, kept.hash], [["exit", "exit", "exit"], Array(3).fill("This session has no TESTUSD"), undefined, undefined]);
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  const saved = { hash: "of other code", joined: true };
  await assert.rejects(set(saved, poor, () => null, "--replace"), /^Error: exit$/);
  assert.equal(saved.hash, "of other code");
});

test("a file that only says which contract to keep doesn't bind a setup without --keep-stellar", async (t) => {
  held = { operator: 2, engine_app: address(1) };
  t.after(() => { held = undefined; });
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  const more = { record: "table", deploy: () => { throw new Error("a new contract on Stellar"); } };
  await assert.rejects(set({ app: undefined, joined: undefined }, more, () => null), /^Error: a new contract on Stellar$/);
});

test("a contract that goes by another hub can't be kept", async () => {
  await assert.rejects(moved(`C${"B".repeat(55)}`), /exit/);
});

test("a contract on Stellar whose only record is still lent to another one is not kept, and nothing is deployed", async (t) => {
  canDeploy = true;
  t.after(() => { held = undefined; });
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  const only = { record: "table" }, joins: unknown[] = [];
  // To the session it was on before, and to a contract of this one that was replaced.
  for (const operator of [2, 1]) {
    held = { operator, engine_app: address(1) };
    await assert.rejects(moved(HOME, joins, only), /exit/);
    assert.match(said.pop()!, /still on the session of operator \d, with \w+, .*Nothing was deployed\. Have the owner call close/);
  }
  // What was refused changes nothing, so both contracts can still be new, as it says.
  const ends: string[] = [];
  await moved(HOME, joins, only, async (again) => {
    for (const flags of [["--keep-stellar"], [], ["--replace"]]) await again(...flags).catch((e: Error) => ends.push(e.message));
  });
  assert.deepEqual(ends, ["exit", "a new contract on Stellar", "a new contract on Stellar"]);
  said.length = 0;
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  const saved = { hash: "of other code", joined: true };
  await assert.rejects(set(saved, only, () => null, "--keep-stellar"), /exit/);
  assert.match(said.pop()!, /is still on the session, with/);
  assert.deepEqual([saved.hash, (saved as { app?: string }).app], ["of other code", toBase58(address(1))]);
  assert.deepEqual(joins, []);
  // Where it is with the contract that goes on, nothing is in the way, and nothing is lent again.
  const never = () => { throw new Error("joined"); };
  assert.equal((await set({ hash: built }, only, never)).app, toBase58(address(1)));
  assert.equal((await set({ hash: "of other code" }, only, never)).old, true);
  held = undefined;
  await moved(HOME, joins, only);
  assert.equal(joins.length, 1);
});
