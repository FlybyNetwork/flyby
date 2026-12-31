import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { ThruputError } from "@thruputchain/client";
import { NoAnswer, NoTokens, NotTaken, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { address, session } from "../../pretend.ts";
import { Budgets, budget } from "./budget.ts";
import { Open } from "./open.ts";
import { Program } from "./program.ts";

const MINUTE = 60_000;
const me = new Program(session().flyby, address(1), address(3)).address;
/** A budget can have others, whose limits and numbers are theirs. */
const another = { agent: address(8), per_minute: 1000n * TOKEN, full_at: 1n << 62n, order: 77n };

/** A budget that keeps to its limit as the contract does, with a clock that only the program's own waiting moves. */
function program({ left = 10n * TOKEN, perMinute = TOKEN, ahead = 0 } = {}) {
  const { flyby } = session();
  const at = { ms: 1_000_000, fullAt: 1_000_000, asked: 0, left };
  mock.method(globalThis, "setTimeout", (done: () => void, ms: number) => { at.ms += ms; queueMicrotask(done); });
  mock.method(Budgets.v0_1.budget, "view", async ({ args }: { args: { id: bigint } }) => ({
    value: args.id === 3n ? { over: true } : { over: false, left: at.left, programs: [{ ...another, per_minute: 1n }, { agent: me, to: address(2), per_minute: perMinute, full_at: BigInt(at.fullAt) * 1_000_000n, order: 0n }] },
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

test("a program spends as much on a computer whose clock is wrong, by whatever it is", async () => {
  for (const ahead of [0, -30_000, -61_000, -120_000, -3_600_000, 60_000]) {
    const { it, at, orders, now } = program({ left: 5n * TOKEN, ahead });
    await assert.rejects(it.spend(1n, TOKEN / 100n, { now, isOn: () => at.ms < 1_000_000 + 5 * MINUTE }), /NotEnough/, `${ahead}: ${orders.length}`);
    assert.equal(orders.length, 500);
    assert.ok(at.asked <= 520, `${ahead}: ${at.asked}`);
    mock.restoreAll();
  }
});

test("a program that is started again while the budget is at its limit goes on at the budget's pace", async () => {
  const { it, at, orders, now } = program();
  at.fullAt = at.ms + MINUTE;
  await it.spend(1n, TOKEN / 100n, { now, isOn: () => at.ms < 1_000_000 + MINUTE });
  assert.ok(orders.length >= 97 && at.asked <= orders.length + 10, `${orders.length} of ${at.asked}`);
});

test("a clock that is ahead by seconds doesn't have it ask all the time", async () => {
  for (const ahead of [0, 2000, 5000]) {
    const { it, at, orders, now } = program({ perMinute: TOKEN / 10n, ahead });
    await it.spend(1n, TOKEN / 100n, { now, isOn: () => at.ms < 1_000_000 + MINUTE });
    assert.ok(orders.length >= 18 && at.asked <= 80, `${ahead}: ${orders.length} of ${at.asked}`);
    mock.restoreAll();
  }
});

test("the page's program goes on after calls that didn't get through, and stops at a refusal", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { it, orders, now } = program({ left: TOKEN / 50n });
  const { pay } = it;
  let asked = 0;
  t.mock.method(it, "pay", async (...given: Parameters<typeof pay>) => {
    if (++asked % 2) throw new TypeError("Failed to fetch");
    return pay(...given);
  });
  // Also if the first look at the budget doesn't.
  const { view } = Budgets.v0_1.budget;
  let looked = 0;
  t.mock.method(Budgets.v0_1.budget, "view", async (...given: Parameters<typeof view>) => {
    if (!looked++) throw new TypeError("Failed to fetch");
    return view(...given);
  });
  await assert.rejects(it.spend(1n, TOKEN / 100n, { now }), /NotEnough/);
  assert.deepEqual([orders.length, asked, looked], [2, 6, 2]);
  t.mock.method(it, "pay", async () => { throw new NoTokens("No tokens"); });
  await assert.rejects(it.spend(1n, TOKEN / 100n, { now }), /No tokens/);
});

test("a clock that is set back stops neither the payments nor the look for new budgets", async () => {
  const events = [2n], budgets: Record<string, { left: bigint; perMinute: bigint }> = { 2: { left: 10n * TOKEN, perMinute: TOKEN / 10n } };
  const { at, said, work, paidOf } = elsewhere(budgets, events);
  const start = at.ms;
  let back = 0;
  await work(MINUTE, () => {
    if (!back && at.ms > start + 20_000) {
      back = 3_600_000;
      budgets["3"] = { left: TOKEN, perMinute: TOKEN / 10n };
      events.push(3n);
    }
    return at.ms - back;
  });
  assert.deepEqual(said, ["ready", "found 2", "found 3"]);
  assert.ok(paidOf(2n) >= 15, String(paidOf(2n)));
  const { it, at: one, orders } = program({ perMinute: TOKEN / 10n });
  await it.spend(1n, TOKEN / 100n, { now: () => (one.ms > start + 20_000 ? one.ms - 3_600_000 : one.ms), isOn: () => one.ms < start + MINUTE });
  assert.ok(orders.length >= 15, String(orders.length));
});

test("while it may not pay it waits, and then goes on at once", async () => {
  const { it, at, orders, now } = program();
  const may = () => at.ms < 1_001_000 || at.ms > 1_030_000;
  await it.spend(1n, TOKEN / 100n, { now, may, isOn: () => at.ms < 1_000_000 + MINUTE });
  const late = orders.filter((ms) => ms > 1_001_000);
  assert.ok(orders.length > late.length && late[0]! >= 1_030_000 && late[0]! < 1_030_200, String(late[0]));
});

test("a call that didn't get through is tried again only while it may pay", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { it, at, orders, now } = program(), { pay } = it;
  // The session is away for a minute, and the shop has closed meanwhile.
  t.mock.method(it, "pay", async (...given: Parameters<typeof pay>) => {
    if (at.ms > 1_010_000 && at.ms < 1_070_000) throw new NotTaken("The session is away");
    return pay(...given);
  });
  const may = () => at.ms < 1_055_000 || at.ms > 1_090_000;
  await it.spend(1n, TOKEN / 100n, { now, may, isOn: () => at.ms < 1_000_000 + 2 * MINUTE });
  assert.ok(orders.some((ms) => ms < 1_010_000));
  assert.ok(orders.find((ms) => ms > 1_010_000)! > 1_090_000, String(orders.find((ms) => ms > 1_010_000)));
});

test("payments whose answers are all lost stop where it may pay no more", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { it, at, orders, now } = program(), { pay } = it;
  t.mock.method(it, "pay", async (...given: Parameters<typeof pay>) => {
    await pay(...given);
    throw new NoAnswer("No answer to the call");
  });
  let lost = 0;
  const told = { sent: (_id: bigint, _order: bigint, isPaid: boolean | undefined) => { if (isPaid !== false) lost++; } };
  await it.spend(1n, TOKEN / 100n, { now, told, may: () => lost < 10, isOn: () => at.ms < 1_000_000 + 2 * MINUTE });
  assert.equal(orders.length, 10);
});

test("each payment is told of before it is sent, and then whether it was paid, was not, or nobody knows", async () => {
  const { it, at, work, paidOf } = elsewhere({ 2: { left: TOKEN / 25n } }, [2n]);
  const { pay } = it;
  let calls = 0;
  mock.method(it, "pay", async (...given: Parameters<typeof pay>) => {
    calls++;
    assert.equal(at.told.at(-1)![1], "paying");
    if (calls === 2) throw new NotTaken("The session did not take it");
    await pay(...given);
    // It has landed, and its answer is lost.
    if (calls === 3) throw new NoAnswer("No answer to the call");
  });
  await work(10_000);
  assert.equal(paidOf(2n), 4);
  assert.deepEqual(at.told.filter(([, what]) => what !== "paying").map(([, what]) => what), [true, false, undefined, true, true, false]);
  assert.ok(at.told.every(([order], i) => i % 2 === 0 || order === at.told[i - 1]![0]));
});

test("each order is higher than the last, whatever the clock says, and after another program's too", async () => {
  const { it, flyby } = program();
  /** As the contract keeps it, with what another program with the same key paid for far ahead of this clock. */
  let last = BigInt(Date.now()) + 1_000_000n;
  const told: unknown[] = [];
  mock.method(Budgets.v0_1.budget, "view", async () => ({ value: { over: false, left: TOKEN, programs: [{ agent: me, to: address(2), per_minute: TOKEN, full_at: 0n, order: last }, { ...another, order: last + 9n }] } }));
  let calls = 0;
  mock.method(it, "pay", async (_id: bigint, _amount: bigint, order: bigint) => {
    // The other one pays between this one's look and its call.
    if (++calls === 3) last += 500n;
    if (order <= last) throw new Error("OrderPaid");
    last = order;
  });
  assert.ok(flyby);
  await it.spend(1n, TOKEN / 100n, { now: () => 0, isOn: () => calls < 5, told: { sent: (_id, _order, isPaid) => void told.push(isPaid) } });
  assert.deepEqual(told, [true, true, false, true, true]);
});

test("a budget that waits holds up no other, and is told of once it is over", async () => {
  const budgets: Record<string, { left: bigint; over?: boolean }> = { 2: { left: TOKEN / 50n }, 3: { left: TOKEN } };
  const { at, said, work, paidOf } = elsewhere(budgets, [2n, 3n]);
  const start = at.ms;
  await work(10_000, () => {
    if (at.ms > start + 5000) budgets["3"]!.over = true;
    return at.ms;
  }, (id) => id === 2n);
  assert.deepEqual([paidOf(2n), paidOf(3n), said], [2, 0, ["ready", "found 2", "found 3", "done 2 NotEnough", "done 3 NotHere"]]);
});

test("once the money is spent it says so and stops", async () => {
  const { it, orders, now } = program({ left: TOKEN / 50n });
  await assert.rejects(it.spend(1n, TOKEN / 100n, { now }), /NotEnough/);
  assert.equal(orders.length, 2);
});

/** A program elsewhere, on a session with these budgets, where a page of history is a thousand events of anybody's. */
function elsewhere(budgets: Record<string, { left: bigint; perMinute?: bigint; over?: boolean; isForAnother?: boolean; fails?: string; to?: number }>, events: bigint[]) {
  const { it, flyby } = program();
  const at = { ms: 1_000_000, paid: [] as [bigint, number][], asked: {} as Record<string, number>, fails: false, told: [] as [bigint, unknown][] };
  mock.method(globalThis, "setTimeout", (done: () => void, ms: number) => { at.ms += Math.max(ms, 1); queueMicrotask(done); });
  const fullAt: Record<string, number> = {}, looks: bigint[] = [];
  mock.method(Budgets.v0_1.budget, "view", async ({ args: { id } }: { args: { id: bigint } }) => {
    const one = budgets[String(id)];
    looks.push(id);
    return { value: one && { over: !!one.over, left: one.left, programs: one.isForAnother ? [another] : [another, { agent: me, to: address(one.to ?? 2), per_minute: one.perMinute ?? TOKEN, full_at: BigInt(fullAt[String(id)] ?? 0) * 1_000_000n, order: 0n }] } };
  });
  mock.method(it, "pay", async (id: bigint, amount: bigint) => {
    const key = String(id), one = budgets[key]!, { perMinute = TOKEN } = one;
    at.asked[key] = (at.asked[key] ?? 0) + 1;
    if (at.fails) throw new Error("No answer");
    if (one.fails) throw new Error(one.fails);
    const full = Math.max(fullAt[key] ?? 0, at.ms) + Number(amount * BigInt(MINUTE)) / Number(perMinute);
    if (amount > perMinute || full > at.ms + MINUTE) throw new Error("TooFast");
    if (amount > one.left) throw new Error("NotEnough");
    fullAt[key] = full;
    one.left -= amount;
    at.paid.push([id, at.ms]);
  });
  mock.method(budget.v0_1.FundEvent, "decode", (id: bigint) => ({ topics: { budget: id } }));
  type Asked = { limit?: number; cursor?: string; start?: { order: string; anchor: { blockHeight?: bigint } } };
  // One event a block. Those of 0 are of others, and only counted.
  Object.assign(flyby.client, { getEvents: async ({ cursor, start }: Asked) => {
    const [way, from] = cursor ? [cursor[0], Number(cursor.slice(1))] : start!.order === "descending" ? ["d", events.length] : ["a", Number(start!.anchor.blockHeight)];
    const page = way === "d" ? events.slice(Math.max(from - 1000, 0), from).reverse() : events.slice(Math.max(from - 1, 0), from + 999);
    const next = way === "d" ? from - 1000 : from + 1000;
    return {
      events: page.filter(Boolean).map((event) => ({ event, blockHeight: 1n })), latestIndexedBlockHeight: BigInt(events.length),
      nextCursor: (way === "d" ? next > 0 : next < events.length) ? `${way}${next}` : null,
    };
  } });
  const said: string[] = [];
  const work = (ms: number, now = () => at.ms, may?: (id: bigint) => boolean, shop?: () => string | undefined, known?: bigint[]) => {
    const end = at.ms + ms;
    return it.work(TOKEN / 100n, {
      ready: () => said.push("ready"), found: (id) => said.push(`found ${id}`), paying: (_id, order) => void at.told.push([order, "paying"]), sent: (_id, order, isPaid) => void at.told.push([order, isPaid]), done: (id, why) => said.push(`done ${id} ${why}`), trouble: (e) => said.push((e as Error).message),
    }, { now, may, shop, known, isOn: () => at.ms < end });
  };
  return { it, client: flyby.client, at, said, work, looks, paidOf: (id: bigint) => at.paid.filter(([one]) => one === id).length };
}

test("a program elsewhere finds its budget however much happened since, and goes on with it after calls that failed", async () => {
  const { at, said, work, paidOf } = elsewhere({ 2: { left: 10n * TOKEN } }, [2n, ...Array(2500).fill(0n)]);
  const start = at.ms;
  Object.defineProperty(at, "fails", { get: () => at.ms > start + 5000 && at.ms < start + 10_000 });
  await work(MINUTE);
  assert.deepEqual([said.slice(0, 2), new Set(said.slice(2))], [["ready", "found 2"], new Set(["No answer"])]);
  // A hundred at once, and nearly a hundred more in the minute.
  assert.ok(paidOf(2n) > 150, String(paidOf(2n)));
});

test("a program elsewhere says so if the session no longer shows money that came long ago, and goes on with what it shows", async () => {
  const { client, said, work } = elsewhere({ 2: { left: 10n * TOKEN } }, [0n, 0n, 0n, 2n]), { getEvents } = client;
  type Asked = { start?: { order: string; anchor: { blockHeight: bigint } } };
  Object.assign(client, { getEvents: async (asked: Asked) => {
    if (asked.start?.order === "ascending" && asked.start.anchor.blockHeight < 3n) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: 3n } } } as never);
    return getEvents(asked as never);
  } });
  await work(5000);
  assert.deepEqual(said, ["A budget that got its money before this session's oldest block can't be found any more. Open a new one if yours is missing", "ready", "found 2"]);
});

test("budgets that can buy nothing, or little, hold up no other", async () => {
  const { at, said, work, paidOf } = elsewhere({
    2: { left: 10n * TOKEN },
    // Below the price, slow, past its time without a timer, over, and with too little left.
    3: { left: TOKEN, perMinute: 1n },
    4: { left: TOKEN, perMinute: TOKEN / 100n },
    5: { left: TOKEN, fails: "TooLate" },
    6: { left: 0n, over: true },
    7: { left: TOKEN / 1000n },
    // Of other programs only.
    8: { left: TOKEN, isForAnother: true },
  }, [2n, 3n, 4n, 5n, 6n, 7n, 8n]);
  await work(MINUTE);
  assert.ok(paidOf(2n) > 150, String(paidOf(2n)));
  assert.ok(paidOf(4n) >= 1 && paidOf(4n) <= 2);
  assert.deepEqual([at.asked["3"], at.asked["5"], at.asked["6"], at.asked["7"], at.asked["8"]], [undefined, 1, undefined, undefined, undefined]);
  assert.deepEqual(said, ["ready", "found 2", "found 4", "found 5", "done 5 TooLate"]);
});

test("a budget that comes later, or gets more money once it was spent, is spent too", async () => {
  const events = [2n], budgets: Record<string, { left: bigint }> = { 2: { left: TOKEN / 50n } };
  const { said, work, paidOf } = elsewhere(budgets, events);
  const push = said.push.bind(said);
  // Once it is told that the first is spent, more comes.
  said.push = (line) => {
    if (line === "done 2 NotEnough" && events.length === 1) {
      budgets["2"]!.left += TOKEN / 50n;
      budgets["3"] = { left: TOKEN / 100n };
      events.push(2n, 3n);
    }
    return push(line);
  };
  await work(10_000);
  assert.deepEqual([paidOf(2n), paidOf(3n)], [4, 1]);
});

test("one that couldn't get what its calls cost asks again at once, and spends what it has meanwhile", async () => {
  const { it, said, work, paidOf } = elsewhere({ 2: { left: TOKEN / 50n } }, [2n]);
  let asked = 0;
  mock.method(it, "ready", async () => { if (++asked < 3) throw new Error("The faucet is empty"); });
  await work(10_000);
  assert.equal(asked, 3);
  assert.deepEqual(said, ["The faucet is empty", "found 2", "done 2 NotEnough", "The faucet is empty", "ready"]);
  assert.equal(paidOf(2n), 2);
});

test("it says that it is ready only once it has read all that came before", async () => {
  const { said, work, client } = elsewhere({}, Array(2500).fill(0n));
  const { getEvents } = client;
  let fails = 2;
  client.getEvents = (async (asked: { cursor?: string }) => {
    const page = await getEvents(asked as never);
    if (asked.cursor && fails-- > 0) throw new Error("busy");
    said.push("page");
    return page;
  }) as never;
  await work(5000);
  // The newest block, and three pages of a thousand.
  assert.deepEqual(said.slice(0, 7), ["page", "page", "busy", "busy", "page", "page", "ready"]);
  assert.equal(said.filter((line) => line === "ready").length, 1);
});

test("a program that its owner stopped leaves that budget and goes on with the others", async () => {
  const budgets: Parameters<typeof elsewhere>[0] = { 2: { left: 10n * TOKEN }, 3: { left: 10n * TOKEN }, 4: { left: TOKEN, perMinute: 0n } };
  const { at, said, work, paidOf } = elsewhere(budgets, [2n, 3n]);
  const start = at.ms;
  // It pays from one, and waits with the other.
  await work(MINUTE, () => {
    if (at.ms > start + 5000) Object.assign(budgets[2]!, { fails: "Stopped" }), budgets[3]!.perMinute = 0n;
    return at.ms;
  }, (id) => id === 2n, undefined, [4n]);
  assert.deepEqual(said.slice(1).sort(), ["done 2 Stopped", "done 3 Stopped", "done 4 Stopped", "found 2", "found 3"]);
  assert.equal(paidOf(3n), 0);
  mock.restoreAll();
  const { it } = program({ perMinute: 0n });
  await assert.rejects(it.spend(1n, TOKEN / 100n), /^Error: Stopped$/);
});

test("of a budget that ran dry it still says that its owner stopped the program, or that it is over, once", async () => {
  const budgets: Parameters<typeof elsewhere>[0] = { 2: { left: TOKEN / 50n }, 3: { left: TOKEN / 50n }, 4: { left: TOKEN / 50n } };
  const { at, said, work } = elsewhere(budgets, [2n, 3n, 4n]);
  const start = at.ms;
  await work(MINUTE, () => {
    if (at.ms > start + 5000) budgets[2]!.perMinute = 0n, budgets[3]!.over = true;
    return at.ms;
  });
  assert.deepEqual(said.filter((line) => line.startsWith("done")), ["done 2 NotEnough", "done 3 NotEnough", "done 4 NotEnough", "done 2 Stopped", "done 3 NotHere"]);
});

test("a budget that had run dry before a restart is told as stopped or over, too", async () => {
  const budgets: Parameters<typeof elsewhere>[0] = { 2: { left: TOKEN / 1000n }, 3: { left: TOKEN / 1000n } };
  const { at, said, work } = elsewhere(budgets, []);
  const start = at.ms;
  await work(MINUTE, () => {
    if (at.ms > start + 5000) budgets[2]!.perMinute = 0n, budgets[3]!.over = true;
    return at.ms;
  }, undefined, undefined, [2n, 3n]);
  assert.deepEqual(said, ["ready", "done 2 Stopped", "done 3 NotHere"]);
});

test("the end of a budget that it goes on with after a restart is told once", async () => {
  const budgets: Parameters<typeof elsewhere>[0] = { 2: { left: 10n * TOKEN } };
  const { at, said, work, paidOf } = elsewhere(budgets, []);
  const start = at.ms;
  await work(MINUTE, () => {
    if (at.ms > start + 5000) Object.assign(budgets[2]!, { over: true, fails: "NotHere" });
    return at.ms;
  }, undefined, undefined, [2n]);
  assert(paidOf(2n) > 0);
  assert.deepEqual(said, ["ready", "found 2", "done 2 NotHere"]);
});

test("each of many budgets that ran dry gets its turn, also while others wait", async () => {
  const ids = Array.from({ length: 250 }, (_, i) => BigInt(i + 2)), waits = Array.from({ length: 120 }, (_, i) => BigInt(i + 1000));
  const budgets: Parameters<typeof elsewhere>[0] = Object.fromEntries([...ids.map((id) => [String(id), { left: 0n }]), ...waits.map((id) => [String(id), { left: TOKEN }])]);
  const { at, said, work } = elsewhere(budgets, waits);
  const start = at.ms, { view } = Budgets.v0_1.budget;
  let [open, most] = [0, 0];
  mock.method(Budgets.v0_1.budget, "view", async (given: object) => {
    most = Math.max(most, ++open);
    await Promise.resolve();
    return view(given as never).finally(() => open--);
  });
  await work(20_000, () => {
    if (at.ms > start + 5000) budgets[251]!.over = budgets[1119]!.over = true;
    return at.ms;
  }, () => false, undefined, ids);
  assert.deepEqual(said.filter((line) => line.startsWith("done")).sort(), ["done 1119 NotHere", "done 251 NotHere"]);
  assert.equal(most, 100, "as many as the session takes at once from one place");
});

test("the end of a budget that ran dry is told once, also if it got money just before", async () => {
  const events = [2n], budgets: Parameters<typeof elsewhere>[0] = { 2: { left: TOKEN / 50n } };
  const { at, said, work } = elsewhere(budgets, events);
  const start = at.ms;
  await work(MINUTE, () => {
    if (at.ms > start + 5000 && !budgets[2]!.over) budgets[2]!.over = true, events.push(2n);
    return at.ms;
  }, undefined, undefined, [2n]);
  assert.deepEqual(said, ["ready", "found 2", "done 2 NotEnough", "done 2 NotHere"]);
});

test("the end of a budget is told once, also if an earlier answer comes late", async () => {
  const budgets: Parameters<typeof elsewhere>[0] = { 2: { left: TOKEN / 50n }, 3: { left: TOKEN / 50n } };
  const { at, said, work } = elsewhere(budgets, [2n, 3n, 0n]);
  const start = at.ms, { view } = Budgets.v0_1.budget;
  let answer = () => {};
  const late = new Promise<void>((done) => (answer = done)), asked = new Set<bigint>();
  mock.method(Budgets.v0_1.budget, "view", async (given: { args: { id: bigint } }) => {
    const { id } = given.args, found = await view(given as never);
    if (!budgets[2]!.over || asked.has(id)) return found;
    asked.add(id);
    // The next look doesn't wait for the other's answer.
    if (id === 3n) throw new Error("No answer");
    await late;
    return found;
  });
  await work(MINUTE, () => {
    if (at.ms > start + 5000) budgets[2]!.over = true;
    if (at.ms > start + 8000) answer();
    return at.ms;
  });
  assert.deepEqual(said.filter((line) => line.startsWith("done 2")), ["done 2 NotEnough", "done 2 NotHere"]);
});

test("the end of a budget is told once, also if a late answer meets a payment", async () => {
  const budgets: Parameters<typeof elsewhere>[0] = { 2: { left: TOKEN }, 3: { left: TOKEN } };
  const { it, at, said, work } = elsewhere(budgets, [2n, 3n, 0n]);
  const start = at.ms, { view } = Budgets.v0_1.budget;
  let answer = () => {}, isLate = false;
  const late = new Promise<void>((done) => (answer = done)), isOpen = () => at.ms > start + 5000;
  mock.method(Budgets.v0_1.budget, "view", async (given: { args: { id: bigint } }) => {
    if (at.ms > start + 3000 && !isLate) {
      if (given.args.id === 3n) {
        isLate = true;
        throw new Error("No answer");
      }
      await late;
    }
    return view(given as never);
  });
  mock.method(it, "pay", async (id: bigint) => {
    if (id !== 2n) return;
    budgets[2]!.over = true;
    answer();
    await new Promise(setImmediate);
    throw new Error("NotHere");
  });
  await work(MINUTE, undefined, () => isOpen() || isLate);
  assert.deepEqual(said.filter((line) => line.startsWith("done 2")), ["done 2 NotHere"]);
});

test("budgets that strangers open for it and that pay another shop cost it hardly any time", async () => {
  const theirs = Array.from({ length: 2000 }, (_, i) => BigInt(i + 10));
  const { at, said, work, paidOf, looks } = elsewhere({ 2: { left: 10n * TOKEN }, ...Object.fromEntries(theirs.map((id) => [String(id), { left: TOKEN, to: 9 }])) }, [...theirs, 2n]);
  const start = at.ms, shop = toBase58(address(2));
  // It hears a little later who the shop is.
  await work(MINUTE, undefined, (id) => id === 2n, () => (at.ms < start + 3000 ? undefined : shop));
  assert.deepEqual(said, ["ready", "found 2"]);
  assert.ok(paidOf(2n) > 100, String(paidOf(2n)));
  // Each once.
  assert.equal(looks.length, 2001);
});

test("a budget is left alone once the shop is another one", async () => {
  const { at, said, work, paidOf, looks } = elsewhere({ 2: { left: 10n * TOKEN } }, [2n, 0n]);
  const half = at.ms + MINUTE / 2;
  await work(MINUTE, undefined, () => at.ms < half, () => toBase58(address(at.ms < half ? 2 : 9)));
  const [paid, looked] = [paidOf(2n), looks.length];
  await work(5000, undefined, () => false, () => toBase58(address(9)));
  assert.ok(paid > 100 && looked < 3, `${paid}, ${looked}`);
  assert.deepEqual([paidOf(2n), said.filter((line) => line.startsWith("done"))], [paid, []]);
});

test("after a restart it finds the budgets it had, also when the session let go of their first money", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "flyby-")), "data", "open.json"), troubles: string[] = [];
  const kept = () => new Open(file, (e) => troubles.push((e as Error).message));
  const before = kept();
  for (const id of [2n, 3n, 4n, 5n]) before.add(id);
  before.done(5n, "TooLate");
  // It ran dry, and its owner may add to it.
  before.done(4n, "NotEnough");
  assert.deepEqual(kept().ids, [2n, 3n, 4n]);
  // One is over by now, and one the contract doesn't know. No event tells of any.
  const { said, work, paidOf } = elsewhere({ 2: { left: 10n * TOKEN }, 3: { left: 0n, over: true } }, []);
  await work(5000, undefined, undefined, undefined, kept().ids);
  assert.deepEqual(said, ["ready", "found 2", "done 3 NotHere", "done 4 NotHere"]);
  assert.ok(paidOf(2n) > 0 && paidOf(3n) === 0);
  // A damaged file, and a folder that can't be written, stop nothing.
  writeFileSync(file, "{");
  assert.deepEqual(kept().ids, []);
  const none = new Open(join(file, "open.json"), (e) => troubles.push((e as Error).message));
  none.add(7n);
  assert.deepEqual([none.ids, troubles.length], [[7n], 3]);
});
