import assert from "node:assert/strict";
import { test } from "node:test";
import { NoAnswer } from "@flyby/sdk";
import { contract } from "@stellar/stellar-sdk";
import { ended, send } from "./send.ts";

/** A signed call on the library's own way to Stellar, with these answers from there. */
function call(sendTransaction: () => Promise<unknown>, getTransaction: () => Promise<unknown>, sign = async () => {}) {
  const options = { server: { sendTransaction, getTransaction }, parseResultXdr: (value: unknown) => value };
  const tx = { sign, options, signed: {}, send: () => contract.SentTransaction.init(tx as never) };
  return send(tx as unknown as contract.AssembledTransaction<unknown>);
}
const taken = async () => ({ status: "PENDING", hash: "h" });
const lost = () => Promise.reject(new TypeError("Failed to fetch"));

test("a call that Stellar may have taken is not said to have failed", async () => {
  await assert.rejects(call(taken, lost), NoAnswer);
  await assert.rejects(call(lost, lost), NoAnswer);
  assert.equal(await call(taken, async () => ({ status: "SUCCESS", returnValue: 7 })), 7);
});

test("a call that Stellar refused, or that was never sent, has failed", async () => {
  const failed = (e: unknown) => !(e instanceof NoAnswer);
  await assert.rejects(call(async () => ({ status: "ERROR" }), lost), failed);
  await assert.rejects(call(taken, async () => ({ status: "FAILED" })), failed);
  await assert.rejects(call(taken, lost, lost), failed);
});

test("what was asked to end is waited for, also past an answer that is lost", async () => {
  const answers = [lost, async () => ({ over: false, paid: 1 }), async () => ({ over: true, paid: 2 })];
  assert.deepEqual(await ended(() => answers.shift()!()), { over: true, paid: 2 });
});
