import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

test("the command keeps the key from an account that an app refused, and stops at an address without an account until it hears --new", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-leave-")), file = join(dir, "way-out.json"), { argv } = process;
  t.after(() => { rmSync(dir, { recursive: true }); process.argv = argv; process.exitCode = undefined; });
  const [refused, passkeys] = [3, 4].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string], person = Keypair.random().publicKey(), hub = StrKey.encodeContract(new Uint8Array(32).fill(1));
  writeFileSync(file, JSON.stringify({ network: sdk.NETWORKS.testnet, hub, operator: 1, tokens: [], key: "07".repeat(32), refused: [refused] }));
  let held = 0n, isOpen = true;
  const calls: { to: string; hasKey: boolean }[] = [];
  t.mock.module("@flyby/sdk", {
    namedExports: {
      ...sdk,
      friendbot: async () => {},
      openRpc: () => ({ getLedgerEntries: async () => ({ entries: isOpen ? [{}] : [] }) }),
      dueTo: async () => [{ token: "XLM", amount: held }],
      leave: async (_: sdk.Left, { seed, to }: sdk.LeaveOptions) => (calls.push({ to, hasKey: !!seed }), { paid: [], failed: [] }),
    },
  });
  for (const how of ["log", "error"] as const) t.mock.method(console, how, () => {});
  t.mock.method(process, "exit", (code: number) => { throw new Error(`exit ${code}`); });
  let runs = 0;
  const run = async (...args: string[]) => {
    process.argv = ["node", "leave.ts", file, "--to", ...args];
    calls.length = 0;
    await import(`../../examples/leave.ts?${runs++}`);
    return calls;
  };
  assert.deepEqual(await run(person), [{ to: person, hasKey: true }]);
  await assert.rejects(run(refused), /exit 1/);
  assert.deepEqual(calls, []);
  held = 5n;
  assert.deepEqual(await run(refused), [{ to: refused, hasKey: false }], "only what the hub holds for it");
  assert.deepEqual(await run(refused, "--mine"), [{ to: refused, hasKey: false }]);
  assert.deepEqual(await run(passkeys), [{ to: passkeys, hasKey: false }]);
  held = 0n;
  // Nobody has checked whose passkey that is.
  await assert.rejects(run(passkeys), /exit 1/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await run(passkeys, "--mine"), [{ to: passkeys, hasKey: true }]);
  isOpen = false;
  await assert.rejects(run(person), /exit 1/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await run(person, "--new"), [{ to: person, hasKey: true }]);
});
