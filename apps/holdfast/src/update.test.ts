import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";

/** What was put on Stellar, by the hash of its code, and what is looked after there. */
const deployed: string[] = [];
let looksAfter: string[] = [];
const hashOf = (...code: Uint8Array[]) => createHash("sha256").update(Buffer.concat(code)).digest("hex");
const address = (n: number) => new Uint8Array(32).fill(n) as never;
const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
let made = 1;
mock.module("@flyby/sdk", { namedExports: {
  ...sdk, lasting: async () => {}, deploy: async () => address(++made), uploadCode: async (_net: object, _key: object, wasm: Uint8Array) => hashOf(wasm),
  openHub: () => ({ record: async () => ({ result: { delegation: 1n } }) }),
} });
mock.module("@flyby/sdk/bindings/stellar/standings/index.js", { namedExports: { Client: class {
  static deploy = async (_args: object, { wasmHash }: { wasmHash: string }) => ({ signAndSend: async () => ({ result: { options: { contractId: contract(deployed.push(wasmHash)) } } }) });
} } });
mock.module("../../renew.ts", { namedExports: { keepRenewed: (work: () => void) => (work(), () => {}), renew: (_net: object, _payer: object, contracts: string[]) => void (looksAfter = contracts) } });
mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: true }));
const { openArena } = await import("../host/arena.ts");
const { startHost } = await import("../host/host.ts");

const code = (path: string) => readFileSync(new URL(`../../../contracts/${path}`, import.meta.url));
const OLD = toBase58(address(7));
const [arena, standings] = [code("engine/holdfast.rv32a"), code("stellar/flyby_standings.wasm")];

test("an arena keeps its winners when only the standings' contract was built anew, and a version before opens it too", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "update-")), file = join(dir, "host.json"), key = "11".repeat(32);
  t.after(() => rmSync(dir, { recursive: true }));
  const flyby = {
    client: {}, faucet: async () => {}, wallet: () => ({ account: { address: address(9) } }),
    status: { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: "HUB", operator: 1, port: toBase58(address(8)) },
  } as unknown as sdk.Flyby;
  const kinds: unknown[] = [];
  const open = () => openArena(file, (report) => startHost(flyby, file, report), ({ kind }) => void kinds.push(kind));
  const room = { stellar: key, engine: key, bots: [], funded: true };

  // As versions before write it, whatever standings it came with.
  writeFileSync(file, JSON.stringify({ ...room, home: contract(0), app: OLD, hash: hashOf(arena) }));
  const { home, app } = await open();
  assert.deepEqual([home, app, looksAfter, kinds, deployed], [contract(0), OLD, [contract(0)], [], []]);
  assert.ok(!existsSync(`${file}.${OLD}`));

  // One that is opened now is written the same way.
  writeFileSync(file, JSON.stringify(room));
  assert.equal((await open()).home, contract(1));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).hash, hashOf(arena));
  assert.deepEqual(deployed, [hashOf(standings)]);
});
