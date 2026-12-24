import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { randomProver } from "@flyby/sdk";
import { startProver } from "../src/prover.ts";

const secret = new Uint8Array(32).fill(3);
const request = (tag: number) => ({ app: new Uint8Array(32).fill(1), tag: BigInt(tag), count: 1n, seed: new Uint8Array(32) }) as never;

test("proofs are those of the key, and a burst of them leaves this thread free", async (t) => {
  const prover = startProver(secret);
  t.after(prover.stop);
  const here = randomProver(secret);
  assert.deepEqual(await prover.key, await here.key);
  assert.deepEqual(await prover.prove(request(1)), await here.prove(request(1)));
  const before = performance.eventLoopUtilization();
  await Promise.all(Array.from({ length: 40 }, (_, i) => prover.prove(request(i))));
  const { utilization } = performance.eventLoopUtilization(before);
  assert(utilization < 0.3, `busy for ${utilization} of the time`);
});

test("a prover that was stopped fails what waited and proves again when asked", async (t) => {
  const prover = startProver(secret);
  t.after(prover.stop);
  await prover.prove(request(1));
  const lost = assert.rejects(prover.prove(request(2)));
  await prover.stop();
  await lost;
  assert(await prover.prove(request(2)));
});
