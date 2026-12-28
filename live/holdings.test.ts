import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { holdings } from "./holdings.ts";

const session = { tokens: [{ symbol: "XLM", stellar: "C1", engine: "" }] } as never;

/** What is said of a hub whose operators' pools hold these, and which has one after the other of `has`. */
function of(t: TestContext, pools: bigint[], ...has: bigint[]) {
  t.mock.method(globalThis, "setTimeout", (done: () => void) => void queueMicrotask(done));
  return holdings(session, {
    isOperator: async (n) => n <= pools.length,
    pool: async (n) => ({ deposited: pools[n - 1]! + 30n, paid: 30n }),
    balance: async () => (has.length > 1 ? has.shift()! : has[0]!),
  });
}

test("a hub that has less than its books say is told from one whose cash-out has just gone out", async (t) => {
  assert.deepEqual(await of(t, [70n], 70n), [{ symbol: "XLM", books: 70n, has: 70n }]);
  assert.deepEqual(await of(t, [70n], 60n, 70n), [{ symbol: "XLM", books: 70n, has: 70n }]);
  assert.deepEqual(await of(t, [70n], 60n), [{ symbol: "XLM", books: 70n, has: 60n }]);
});

test("another operator's tokens on the same hub don't hide that some are missing", async (t) => {
  assert.deepEqual(await of(t, [100n, 100n], 120n), [{ symbol: "XLM", books: 200n, has: 120n }]);
  assert.deepEqual(await of(t, [100n, 0n, 100n], 200n), [{ symbol: "XLM", books: 200n, has: 200n }]);
});
