import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NoAnswer } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { address, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";

/** What Stellar has of the stream that was just signed. */
let shown = () => ({ session: 70n });
mock.module("../../agree.ts", { namedExports: { sendAs: async (tx: unknown) => tx } });
mock.module("@flyby/sdk/bindings/stellar/stream/index.js", { namedExports: { Client: class {
  open = async () => ({ unwrap: () => 2n });
  stream = async () => ({ result: { unwrap: () => shown() } });
} } });
const { Payer } = await import("./payer.ts");

test("a signed stream that Stellar does not show yet is no failure, as it may still come", async () => {
  const { flyby } = session();
  Object.assign(flyby, { hasRoom: async () => {}, arrived: async () => true });
  const me = new Payer(flyby, { home: "CHOME", app: toBase58(address(1)) });
  const who = { address: "GPAYER", signer: async () => signer("GPAYER") } as unknown as SignedIn;
  shown = () => { throw new Error("NoStream"); };
  await assert.rejects(me.open(who, "GWORKER", 5n, 40), NoAnswer);
  shown = () => ({ session: 70n });
  assert.equal(await me.open(who, "GWORKER", 5n, 40), 70n);
  assert.deepEqual(me.place, { id: 2n, session: 70n, payer: "GPAYER" });
});
