import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Account, Contract, Keypair, Networks, Operation, rpc, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { NETWORKS, NoAnswer, TOKEN } from "@flyby/sdk";
import { comesTrue, findHub, isClosing, leastLimit, orderSize, raised, refillBelow } from "../src/session.ts";
import { came, startStock, type StockOptions, Unsure } from "../src/stock.ts";
import { land, Refused } from "../src/stellar.ts";
import { Turns } from "../src/turns.ts";
import { bothClocks } from "./clocks.ts";

/** A stock whose orders arrive at once, unless told otherwise. */
function stocked(t: { after: (f: () => void) => void }, given: Partial<StockOptions>) {
  const errors: unknown[] = [];
  let made = 0n;
  const stock = startStock({
    held: async () => 0n,
    order: async () => ++made,
    due: async () => made + 1n,
    newest: async () => made,
    low: 50n,
    roundMs: 5,
    onError: (e) => errors.push(e),
    ...given,
  });
  t.after(stock.stop);
  return { stock, errors };
}

test("a failed read does not leave the faucet empty, one order is made at a time, and the next once it has arrived", async (t) => {
  let reads = 0;
  let held = 0n;
  let due = 1n;
  let orders = 0n;
  const { stock, errors } = stocked(t, {
    held: async () => {
      if (!reads++) throw new Error("a block landed meanwhile");
      return held;
    },
    order: async () => {
      setTimeout(() => ([held, due] = [100n, due + 1n]), 60);
      return ++orders;
    },
    due: async () => due,
    newest: async () => 0n,
  });
  await stock.ready();
  assert.equal(held, 100n);
  assert.equal(orders, 1n);
  assert.equal(errors.length, 1);
  held = 10n;
  await sleep(40);
  assert.equal(orders, 2n, "the first has arrived");
});

test("while the session takes nothing in, no second order is made", async (t) => {
  let orders = 0;
  stocked(t, { order: async () => BigInt(++orders), due: async () => 1n, newest: async () => 0n, lostMs: 20 });
  await sleep(200);
  assert.equal(orders, 1);
});

test("an order that nobody answered is made again, unless it reached Stellar", async (t) => {
  const orders = async (newest: bigint) => {
    let made = 0;
    stocked(t, {
      held: async () => (made > 1 ? 100n : 0n),
      order: async () => {
        if (!made++) throw new Error("no answer");
        return 1n;
      },
      newest: async () => (made ? newest : 0n),
      due: async () => 1n,
      lostMs: 50,
    });
    await sleep(200);
    return made;
  };
  assert.equal(await orders(0n), 2);
  assert.equal(await orders(1n), 1);
});

test("after a restart, what is on its way is waited for", async (t) => {
  let [held, due, orders] = [0n, 7n, 0];
  stocked(t, { held: async () => held, due: async () => due, newest: async () => 7n, order: async () => BigInt(++orders) });
  await sleep(50);
  [held, due] = [100n, 8n];
  await sleep(50);
  assert.equal(orders, 0);
});

test("an order that Stellar did not queue is made again soon, and one that may still arrive is not", async (t) => {
  const orders = async (why: unknown) => {
    let made = 0;
    stocked(t, {
      order: async () => {
        made++;
        throw why;
      },
      busyMs: 20,
    });
    await sleep(200);
    return made;
  };
  assert((await orders(await why({ status: "TRY_AGAIN_LATER" }))) > 2);
  assert((await orders(await why({ status: "ERROR", errorResult: { result: { type: "txBadSeq" } } }))) > 2);
  assert((await orders({ code: -32004, message: "busy" })) > 2);
  assert.equal(await orders(new Error("no answer")), 1);
});

test("an order that takes long to fail is not made again at once", async (t) => {
  let ended = 0;
  let gap = 0;
  stocked(t, {
    order: async () => {
      if (ended) gap ||= Date.now() - ended;
      await sleep(150);
      ended ||= Date.now();
      throw new Error("no answer");
    },
    lostMs: 100,
  });
  await sleep(450);
  assert(gap >= 95, `${gap} ms`);
});

test("a clock that ran an hour ahead and is set right doesn't hold up the next order", async (t) => {
  const now = Date.now;
  let ahead = 3_600_000;
  t.mock.method(Date, "now", () => now() + ahead);
  let orders = 0;
  stocked(t, { order: async () => { if (!orders++) throw new Error("no answer"); return 1n; }, due: async () => 1n, newest: async () => 0n, lostMs: 20 });
  await sleep(5);
  assert.equal(orders, 1);
  ahead = 0;
  await sleep(100);
  assert.equal(orders, 2);
});

test("where no more may come, nobody waits for it, and it is asked about now and then", async (t) => {
  let asked = 0;
  const { stock, errors } = stocked(t, { order: async () => void asked++, lostMs: 1000 });
  const start = Date.now();
  await stock.ready();
  assert(Date.now() - start < 500);
  await sleep(100);
  assert.equal(asked, 1);
  assert.deepEqual(errors, []);
});

test("a start does not wait forever for the first order", async (t) => {
  const { stock } = stocked(t, { order: () => new Promise(() => {}), lostMs: 50 });
  await stock.ready();
});

test("an order that Stellar has is not made again soon, whatever is said after that", async (t) => {
  let made = 0;
  stocked(t, {
    order: async (queued) => {
      made++;
      queued();
      throw { code: -32004, message: "busy" };
    },
    busyMs: 5,
  });
  await sleep(200);
  assert.equal(made, 1);
});

test("an order from before a restart that Stellar shows only later is not made twice", async (t) => {
  let made = 0;
  let newest = 0n;
  stocked(t, {
    order: async () => {
      made++;
      // The first has its number, and lands.
      newest = 1n;
      throw new Error("Stellar refused the transaction: txBadSeq");
    },
    newest: async () => newest,
    due: async () => 1n,
    busyMs: 5,
  });
  await sleep(200);
  assert.equal(made, 1);
});

test("the stock is ready once it is full", async (t) => {
  let held = 0n;
  const { stock } = stocked(t, { held: async () => held, order: async () => ((held += 30n), 0n) });
  await stock.ready();
  assert.equal(held, 60n);
});

test("the stock is ready with enough, and filled up afterwards", async (t) => {
  let held = 0n;
  const { stock } = stocked(t, { held: async () => held, order: async () => ((held += 30n), 0n), low: 200n, enough: 50n });
  await stock.ready();
  assert(held >= 50n && held < 200n, `${held}`);
  await sleep(200);
  assert.equal(held, 210n);
});

test("an order and a commit wait for each other, also after one that failed, and a stop ends the wait", async () => {
  const turns = new Turns(1, 1);
  const run = <T>(work: () => Promise<T>, signal?: AbortSignal) => turns.run("", work, signal);
  let [now, most] = [0, 0];
  const work = (fails = false) => async () => {
    most = Math.max(most, ++now);
    await sleep(20);
    now--;
    if (fails) throw new Error("did not land");
    return 1;
  };
  const all = await Promise.allSettled([run(work()), run(work(true)), run(work()), run(work())]);
  assert.deepEqual([most, all.filter((r) => r.status === "fulfilled").length], [1, 3]);
  let isOver = false;
  const order = run(() => sleep(200).then(() => { isOver = true; }));
  const stop = new AbortController();
  let sent = false;
  const commit = run(async () => (sent = true), stop.signal);
  stop.abort();
  await assert.rejects(commit, { name: "AbortError" });
  assert(!isOver && !sent, "it waits for nobody's turn");
  await order;
  assert.equal(await run(work()), 1, "nobody holds the turn");
});

const LANDS = { status: "SUCCESS" };
const NOT_THERE = { status: "NOT_FOUND" };
const refusal = (type: string) => ({ status: "ERROR", errorResult: { result: { type } } });
const lost = new Error("503");
/** A transaction, and a Stellar that answers with these in turn. An error is an answer that never came. */
function stellar({ sent = [{ status: "PENDING" }], found = [LANDS] }: { sent?: (object | Error)[]; found?: (object | Error)[] }) {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "1" }))
    .setTimeout(60)
    .build();
  const next = (answers: (object | Error)[]) => async () => {
    const answer = answers.shift() ?? NOT_THERE;
    if (answer instanceof Error) throw answer;
    return answer as never;
  };
  return { tx, server: { sendTransaction: next(sent), getTransaction: next(found) } };
}
const why = (sent: object) => {
  const { server, tx } = stellar({ sent: [sent] });
  return land(server, tx).then(() => assert.fail("it landed"), (e: unknown) => e);
};

test("the turn lasts until the transaction has landed, also when Stellar fails to answer meanwhile", async () => {
  for (const answers of [
    { found: [lost, NOT_THERE, lost, LANDS] },
    // It may be there although nobody said so, and then it is refused a second time.
    { sent: [lost, { status: "DUPLICATE" }], found: [NOT_THERE, LANDS] },
    { sent: [lost, refusal("txBadSeq")], found: [NOT_THERE, LANDS] },
    { sent: [lost, refusal("txTooLate")], found: [NOT_THERE, LANDS] },
    // It never arrived, so it is sent until it does.
    { sent: [lost, { status: "TRY_AGAIN_LATER" }, refusal("txInsufficientFee"), { status: "PENDING" }], found: [NOT_THERE, NOT_THERE, NOT_THERE, LANDS] },
  ]) {
    const { server, tx } = stellar(answers);
    const turns = new Turns(1, 1);
    let queued = 0;
    const order = turns.run("", () => land(server, tx, { queued: () => queued++ }));
    await turns.run("", async () => assert.deepEqual([answers.found.length, answers.sent?.length ?? 0], [0, 0], "the next one started before it landed"));
    assert.equal(await order, LANDS);
    assert(queued > 0);
  }
});

test("a transaction that Stellar does not take, or that fails, frees the turn at once", async () => {
  const cases: [Parameters<typeof stellar>[0], RegExp | typeof Refused][] = [
    [{ sent: [{ status: "TRY_AGAIN_LATER" }] }, /busy/],
    [{ sent: [refusal("txMalformed")] }, Refused],
    // These say that the one before, which nobody answered, has not landed either.
    [{ sent: [lost, refusal("txMalformed")], found: [] }, Refused],
    [{ sent: [lost, { status: "TRY_AGAIN_LATER" }, refusal("txInsufficientBalance")], found: [] }, /txInsufficientBalance/],
    [{ found: [{ status: "FAILED", resultXdr: { feeCharged: "100" } }] }, Refused],
  ];
  for (const [answers, error] of cases) {
    const { server, tx } = stellar(answers);
    const start = Date.now();
    await assert.rejects(land(server, tx), error);
    assert(Date.now() - start < 3000);
  }
});

test("a transaction is over once Stellar's own clock is past its time", async () => {
  const { server, tx } = stellar({ found: [] });
  server.getTransaction = async () => ({ ...NOT_THERE, latestLedgerCloseTime: Number(tx.timeBounds!.maxTime) + 1 }) as never;
  await assert.rejects(land(server, tx), /did not land/);
});

test("a transaction that never lands is given up once it no longer can", async (t) => {
  const { server, tx } = stellar({ found: [] });
  const until = Number(tx.timeBounds!.maxTime) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now: until - 1000 });
  const set = bothClocks(t);
  const landing = assert.rejects(land(server, tx), /did not land/);
  await sleep(700);
  // Set right meanwhile, which gives it no more time.
  set(-3_600_000);
  t.mock.timers.tick(31_001);
  await landing;
});

test("an order gets its turn though one commit follows the other", async () => {
  const turns = new Turns(1, 1);
  let commits = 0;
  let stopped = false;
  const committing = (async () => {
    while (!stopped) await turns.run("", async () => (commits++, await sleep(20)));
  })();
  await sleep(50);
  const before = commits;
  await turns.run("", async () => assert(commits - before <= 1, `${commits - before} went first`));
  stopped = true;
  await committing;
});

test("the faucet says whether a gift came, and that it does not know when nobody answered", async () => {
  const errors: unknown[] = [];
  const said = (gift: Promise<unknown>) => came(gift, (e) => errors.push(e));
  assert.equal(await said(Promise.resolve()), true);
  assert.equal(await said(Promise.reject(new Error("InsufficientBalance"))), false);
  assert.equal(errors.length, 1);
  await assert.rejects(said(Promise.reject(new NoAnswer("No answer to the call"))), Unsure);
});

test("a limit is enough if the faucet can be filled from half of it", () => {
  assert.equal(leastLimit(9000n, 13_500n), 36_000n);
  assert.equal(leastLimit(1_000_000n, 500_000n), 2_000_000n);
  assert.equal(leastLimit(10n, 20n), 40n);
});

test("a stock is ordered for once a quarter of what the limit lets it have is gone", () => {
  const low = (cap: bigint) => refillBelow(cap, 9000n, 13_500n, 180_000n);
  // With the least limit it has 18,000, and with 100,000 it has 45,000.
  assert.deepEqual([36_000n, 72_000n, 100_000n, 360_000n, 100_000_000_000n].map(low), [13_500n, 27_000n, 33_750n, 135_000n, 135_000n]);
  assert.equal(refillBelow(2_000_000n, 1_000_000n, 500_000n, 500_000n), 500_000n);
});

test("orders are small while people wait, then as large as what is lacking and the limit let them be", () => {
  const size = (has: bigint, room = 10n ** 9n, full = 180_000n) => orderSize({ has, enough: 13_500n, full, unit: 9000n, most: 45_000n, room });
  assert.deepEqual([0n, 9000n].map((has) => size(has)), [9000n, 9000n]);
  let [has, orders] = [18_000n, 0];
  for (; has < 135_000n; orders++) has += size(has);
  assert.deepEqual([has, orders], [153_000n, 3]);
  assert.equal(size(179_900n), 9000n);
  // With the least limit, 18,000 are the half of it.
  assert.deepEqual([size(9000n, 9000n, 18_000n), size(17_900n, 0n, 18_000n), size(9000n, 8999n), size(9000n, -5n)], [9000n, 0n, 0n, 0n]);
  assert.equal(orderSize({ has: 0n, enough: 500_000n, full: 500_000n, unit: 1_000_000n, most: 1_000_000n, room: 25_000_000n }), 1_000_000n);
});

test("only the limit that every session had is raised, for test XLM only", () => {
  const old = 1_000_000n * TOKEN;
  for (const net of [NETWORKS.local, NETWORKS.testnet]) {
    assert(raised("XLM", net, old) > 1000n * old);
    for (const own of [0n, 1n, old - 1n, old + 1n]) assert.equal(raised("XLM", net, own), own);
    assert.equal(raised("TESTUSD", net, old), old);
  }
  assert.equal(raised("XLM", { ...NETWORKS.testnet, passphrase: Networks.PUBLIC }, old), old);
});

test("a start asks again when Stellar's server fails, and says that the hub is gone only once it has said so twice", async (t) => {
  const hub = StrKey.encodeContract(Buffer.alloc(32, 7));
  const found = { latestLedger: 9, entries: [{ key: new Contract(hub).getFootprint().toXdr("base64"), xdr: xdr.LedgerEntryData.ttl(new xdr.TtlEntry({ keyHash: Buffer.alloc(32), liveUntilLedgerSeq: 9 })).toXdr("base64") }] };
  /** Asks a server whose first answers are these, and whose others are the last. */
  const start = async (...answers: ((response: ServerResponse) => unknown)[]) => {
    let asked = 0;
    const server = createServer((_, response) => void answers[Math.min(asked++, answers.length - 1)]!(response)).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => (server.closeAllConnections(), server.close()));
    const { port } = server.address() as AddressInfo;
    const errors: unknown[] = [];
    const why = await findHub(new rpc.Server(`http://127.0.0.1:${port}`, { allowHttp: true, timeout: 300 }), hub, "data/x", (e) => errors.push(e), 20).then(() => "found", String);
    return { why, asked, errors: errors.length };
  };
  const say = (result: object) => (response: ServerResponse) => response.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  const fails: Record<string, (response: ServerResponse) => unknown> = {
    503: (response) => response.writeHead(503).end(),
    429: (response) => response.writeHead(429).end(),
    "no answer": () => {},
    "a lost connection": (response) => response.destroy(),
    "an empty answer": say({}),
  };
  await Promise.all(Object.entries(fails).map(async ([name, fail]) =>
    assert.deepEqual(await start(fail, say(found)), { why: "found", asked: 2, errors: 1 }, name)));
  // A server can be behind for a moment.
  const none = say({ latestLedger: 9, entries: [] });
  assert.deepEqual(await start(none, say(found)), { why: "found", asked: 2, errors: 0 });
  const gone = await start(none);
  assert.match(gone.why, /has no contract C.*Keep data\/x, .*Check first/);
  assert(gone.asked >= 2);
});

test("a session is closing until a limit is set again, and one that never took deposits is not", () => {
  const none = new Map([["XLM", 0n], ["TESTUSD", 0n]]);
  const some = new Map([["TESTUSD", 1n]]);
  assert.equal(isClosing({ closing: true, caps: some }, {}), true);
  for (const caps of [undefined, new Map(), none]) assert.equal(isClosing({ caps }, { closing: true }), true);
  assert.equal(isClosing({ caps: some }, { closing: true }), false);
  for (const caps of [undefined, none, some]) assert.equal(isClosing({ caps }, {}), false);
  // Its owner lets the hub hold something again. Before the hub was at zero, that is still the old limit.
  assert.equal(isClosing({}, { closing: true, shut: true }, [0n, 5n]), false);
  assert.equal(isClosing({}, { closing: true, shut: true }, [0n, 0n]), true);
  assert.equal(isClosing({}, { closing: true }, [0n, 5n]), true);
  assert.equal(isClosing({ closing: true }, { closing: true, shut: true }, [5n]), true);
});

test("a server that answers late and is then behind is asked again, and one that never comes round is given up", async () => {
  let asked = 0;
  assert.equal(await comesTrue(async () => {
    if (!asked++) await sleep(60);
    return asked > 1;
  }, 20, 1), true);
  assert.equal(await comesTrue(async () => false, 20, 1), false);
});
