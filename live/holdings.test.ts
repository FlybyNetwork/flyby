import assert from "node:assert/strict";
import { test } from "node:test";
import { holdings } from "./holdings.ts";

const session = { tokens: [{ symbol: "XLM", stellar: "C1", engine: "" }] } as never;

test("a hub that has less than its books say is told from one whose cash-out has just gone out", async (t) => {
  t.mock.method(globalThis, "setTimeout", (done: () => void) => void queueMicrotask(done));
  const of = (...has: bigint[]) => holdings(session, { pool: async () => ({ deposited: 100n, paid: 30n }), balance: async () => (has.length > 1 ? has.shift()! : has[0]!) });
  assert.deepEqual(await of(70n), [{ symbol: "XLM", books: 70n, has: 70n }]);
  assert.deepEqual(await of(60n, 70n), [{ symbol: "XLM", books: 70n, has: 70n }]);
  assert.deepEqual(await of(60n), [{ symbol: "XLM", books: 70n, has: 60n }]);
});
