import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { address, session } from "../../pretend.ts";
import { Budgets, budget } from "./budget.ts";
import { Program } from "./program.ts";

const MINUTE = 60_000;

/** A budget that keeps to its limit as the contract does, with a clock that only the program's own waiting moves. */
function program({ left = 10n * TOKEN, perMinute = TOKEN, ahead = 0 } = {}) {
  const { flyby } = session();
  const at = { ms: 1_000_000, fullAt: 1_000_000, asked: 0, left };
  mock.method(globalThis, "setTimeout", (done: () => void, ms: number) => { at.ms += ms; queueMicrotask(done); });
  mock.method(Budgets.v0_1.budget, "view", async ({ args }: { args: { id: bigint } }) => ({
    value: args.id === 3n ? { over: true } : { over: false, left: at.left, per_minute: perMinute, full_at: BigInt(at.fullAt) * 1_000_000n },
  }));
  const it = new Program(flyby, address(1), address(3));
  const orders: number[] = [];
  mock.method(it, "pay", async (_id: bigint, amount: bigint) => {
    at.asked++;
    const fullAt = Math.max(at.fullAt, at.ms) + Number(amount * BigInt(MINUTE)) / Number(perMinute);
    if (fullAt > at.ms + MINUTE) throw new Error("TooFast");
    if (amount > at.left) throw new Error("NotEnough");
    [at.fullAt, at.left] = [fullAt, at.left - amount];
    orders.push(at.ms);
  });
  return { it, at, orders, flyby, now: () => at.ms + ahead };
}

test("it buys all that it can at once and then waits for each purchase, asking for hardly any that is refused", async () => {
  const { it, at, orders, now } = program({ perMinute: TOKEN / 10n });
  await it.spend(1n, TOKEN / 100n, { now, isOn: () => at.ms < 1_000_000 + MINUTE });
  // Ten at once, and ten more over a minute.
  assert.ok(orders.length >= 19 && orders.length <= 20, String(orders.length));
  assert.ok(orders[9]! - orders[0]! < 1000);
  // It looks once a second while it waits, in case its clock is wrong.
  assert.ok(at.asked - orders.length < MINUTE / 1000, String(at.asked));
});

test("a clock that is wrong by an hour neither stalls it nor lets it hurry", async () => {
  for (const ahead of [-3_600_000, 3_600_000]) {
    const { it, at, orders, now } = program({ perMinute: TOKEN / 10n, ahead });
    await it.spend(1n, TOKEN / 100n, { now, isOn: () => at.ms < 1_000_000 + MINUTE });
    assert.ok(orders.length >= 15 && orders.length <= 20, `${ahead}: ${orders.length}`);
    mock.restoreAll();
  }
});

test("once the money is spent it says so and stops", async () => {
  const { it, orders, now } = program({ left: TOKEN / 50n });
  await assert.rejects(it.spend(1n, TOKEN / 100n, { now }), /NotEnough/);
  assert.equal(orders.length, 2);
});

test("a program elsewhere finds the budget that has money for it", async () => {
  const { it, at, flyby } = program();
  mock.method(budget.v0_1.FundEvent, "decode", (id: bigint) => ({ topics: { budget: id } }));
  const asked: unknown[] = [];
  Object.assign(flyby.client, { getEvents: async (query: unknown) => (asked.push(query), { events: [3n, 2n, 2n].map((event) => ({ event })), nextCursor: null }) });
  assert.equal((await it.find(TOKEN))?.id, 2n);
  at.left = TOKEN - 1n;
  assert.equal(await it.find(TOKEN), undefined);
  assert.equal(asked.length, 2);
});
