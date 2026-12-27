import assert from "node:assert/strict";
import { test } from "node:test";
import { type Flyby, toEngine } from "@flyby/sdk";
import { type ContractAddress, ThruputError } from "@thruputchain/client";
import { StrKey } from "@stellar/stellar-sdk";
import { Tapline } from "./tapline.ts";
import { homeOf } from "./totals.ts";

test("a market says itself where its totals are, and one that does not answer is not taken for one without", async (t) => {
  const app = new Uint8Array(32).fill(1) as ContractAddress;
  const home = StrKey.encodeContract(Buffer.alloc(32, 7));
  const answers = [() => ({ port: app, home: toEngine(home) }), () => null, () => { throw Object.assign(new ThruputError("contractViewFailed", "aborted", {} as never)); }, () => { throw new Error("offline"); }];
  t.mock.method(Tapline.v0_1.book, "view", async () => ({ value: answers.shift()!() }));
  const ask = () => homeOf({ client: {} } as Flyby, app);
  assert.deepEqual([await ask(), await ask(), await ask()], [home, undefined, undefined], "none yet, and too old to have any");
  await assert.rejects(ask(), /offline/);
});
