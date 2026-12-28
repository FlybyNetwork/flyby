import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NoAnswer } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { address, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";

/** What Stellar has of the stream that was just signed. */
let shown = () => ({ session: 70n, operator: 1 });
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
  shown = () => ({ session: 70n, operator: 1 });
  assert.equal(await me.open(who, "GWORKER", 5n, 40), 70n);
  assert.deepEqual(me.place, { id: 2n, session: 70n, payer: "GPAYER" });
});

test("a stream that Stellar gave to another session gets no number to put money in", async () => {
  const { flyby } = session();
  Object.assign(flyby, { hasRoom: async () => {}, arrived: async () => assert.fail("not looked for here") });
  const me = new Payer(flyby, { home: "COTHER", app: toBase58(address(1)) });
  const who = { address: "GPAYER", signer: async () => signer("GPAYER") } as unknown as SignedIn;
  shown = () => ({ session: 70n, operator: 2 });
  await assert.rejects(me.open(who, "GWORKER", 5n, 40), /another session, so this page puts no money in/);
  assert.equal(me.place, undefined);
});
