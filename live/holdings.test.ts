import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { holdings } from "./holdings.ts";

const session = { tokens: [{ symbol: "XLM", stellar: "C1", engine: "" }] } as never;

/** What is said of a hub whose operators' pools hold these, and which has one after the other of `has`. */
async function of(t: TestContext, pools: bigint[], ...has: bigint[]) {
  t.mock.method(globalThis, "setTimeout", (done: () => void) => void queueMicrotask(done));
  const { tokens: [xlm], isAll } = await holdings(session, {
    isOperator: async (n) => n <= pools.length,
    pool: async (n) => ({ deposited: pools[n - 1]! + 30n, paid: 30n }),
    balance: async () => (has.length > 1 ? has.shift()! : has[0]!),
  });
  return { books: xlm!.books, has: xlm!.has, isAll };
}

test("a hub that has less than its books say is told from a server that is behind", async (t) => {
  assert.deepEqual(await of(t, [70n], 70n), { books: 70n, has: 70n, isAll: true });
  assert.deepEqual(await of(t, [70n], 60n, 60n, 70n), { books: 70n, has: 70n, isAll: true });
  assert.deepEqual(await of(t, [70n], 60n), { books: 70n, has: 60n, isAll: true });
});

test("a cash-out or a deposit while the books are read is no loss, however often it happens", async (t) => {
  assert.deepEqual(await of(t, [70n], 70n, 60n), { books: 70n, has: 70n, isAll: true });
  assert.deepEqual(await of(t, [70n], 60n, 70n), { books: 70n, has: 70n, isAll: true });
});

test("another operator's tokens on the same hub don't hide that some are missing", async (t) => {
  assert.deepEqual(await of(t, [100n, 100n], 120n), { books: 200n, has: 120n, isAll: true });
  assert.deepEqual(await of(t, [100n, 0n, 100n], 200n), { books: 200n, has: 200n, isAll: true });
});

test("of a hub with more than 100 operators the first 100 are counted, and it says so", async (t) => {
  assert.deepEqual(await of(t, Array(100).fill(1n), 100n), { books: 100n, has: 100n, isAll: true });
  assert.deepEqual(await of(t, Array(101).fill(1n), 101n), { books: 100n, has: 101n, isAll: false });
});
