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
const HOME = `C${"A".repeat(55)}`;

const flyby = {
  status: { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, port: "port" },
  client: { getBalance: async () => ({ rawBalance: 1000n * sdk.TOKEN }) },
  wallet: () => ({ account: { address: address(2) } }),
};
let stale = false;
mock.module("./stale.ts", { namedExports: { isStale: () => stale } });
mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby } });
const { launch } = await import("./launch.ts");

/** Runs the setup of an app whose contracts are on Stellar and on the session already. */
async function again(saved: object, result: () => unknown = () => null, ...flags: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const [file, out] = [join(dir, "app-port.json"), join(dir, "app.json")];
  const seeds = { stellar: "11".repeat(32), engine: "22".repeat(32) };
  writeFileSync(file, JSON.stringify({ ...seeds, home: HOME, app: toBase58(address(1)), funded: true, ...saved }));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, ...flags];
  class Home {}
  try {
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home,
      join: async () => ({ signAndSend: async () => ({ get result() { return result(); } }) }),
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
