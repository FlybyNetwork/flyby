import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Account, Keypair, MuxedAccount, StrKey } from "@stellar/stellar-sdk";

test("the command keeps the key from an account that an app refused, and stops at an address without an account until it hears --new", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-leave-")), file = join(dir, "way-out.json"), { argv } = process;
  t.after(() => { rmSync(dir, { recursive: true }); process.argv = argv; process.exitCode = undefined; });
  const [refused, passkeys] = [3, 4].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string], person = Keypair.random().publicKey(), hub = StrKey.encodeContract(new Uint8Array(32).fill(1));
  writeFileSync(file, JSON.stringify({ network: sdk.NETWORKS.testnet, hub, operator: 1, tokens: [], key: "07".repeat(32), refused: [refused] }));
  let held = 0n, isOpen = true, says: sdk.Leaving = { paid: [], failed: [] };
  const calls: { to: string; hasKey: boolean }[] = [];
  const { leave } = sdk;
  t.mock.module("@flyby/sdk", {
    namedExports: {
      ...sdk,
      friendbot: async () => {},
      openRpc: () => ({ getLedgerEntries: async () => ({ entries: isOpen ? [{}] : [] }) }),
      dueTo: async () => [{ token: "XLM", amount: held }],
      leave: async (session: sdk.Left, { seed, to }: sdk.LeaveOptions) => {
        if (![person, refused, passkeys].includes(to)) return leave(session, { to, payer: Keypair.random() });
        calls.push({ to, hasKey: !!seed });
        return says;
      },
    },
  });
  const said: string[] = [];
  for (const how of ["log", "error"] as const) t.mock.method(console, how, (text: string) => void said.push(text));
  t.mock.method(process, "exit", (code: number) => { throw new Error(`exit ${code}`); });
  let runs = 0;
  const run = async (...args: string[]) => {
    process.argv = ["node", "leave.ts", file, "--to", ...args];
    calls.length = 0;
    await import(`../../examples/leave.ts?${runs++}`);
    return calls;
  };
  assert.deepEqual(await run(person), [{ to: person, hasKey: true }]);
  // Not only after the wait, when the hub can't pay it.
  for (const [no, why] of [[new MuxedAccount(new Account(person, "1"), "7").accountId(), /start with M/], ["GABC", /not the address of an account/]] as const) {
    await assert.rejects(run(no), why);
    assert.deepEqual(calls, []);
  }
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
  // The first step worked, though the account can't take it as it is now.
  const failed = [{ token: "XLM", why: "no trustline" }];
  for (const waitFor of [{ ledger: 9, seconds: 60 }, undefined]) {
    process.exitCode = undefined;
    says = { ...(waitFor && { waitFor }), paid: [], failed };
    await run(person);
    assert.equal(process.exitCode, waitFor ? undefined : 1);
  }
  assert.ok(!said.some((text) => /There may be more/.test(text)));
  says = { paid: [], failed: [] };
  writeFileSync(file, JSON.stringify({ network: sdk.NETWORKS.testnet, hub, operator: 1, tokens: [], key: "07".repeat(32), partial: true }));
  await run(person);
  assert.match(said.at(-1)!, /^The file doesn't name all of that session's tokens.* There may be more for you\.$/);
  isOpen = false;
  await assert.rejects(run(person), /exit 1/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await run(person, "--new"), [{ to: person, hasKey: true }]);
});
