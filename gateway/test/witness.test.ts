import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { type AddressInfo, createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { text } from "node:stream/consumers";
import timers, { setTimeout as sleep } from "node:timers/promises";
import { Account, Contract, Keypair, StrKey, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { NETWORKS, openHub } from "@flyby/sdk";
import { type Claim, MOST_BODY } from "../src/council.ts";
import { Seen, startMember } from "../src/member.ts";
import { type Compared, Differs, ENDS, verdict } from "../src/verdict.ts";
import { CORE, THRUPUT } from "../src/version.ts";
import { commitIn, OnStellar, witness } from "../src/witness.ts";
import { joined } from "./joined.ts";
import { freePorts } from "./ports.ts";
import { registered } from "./registered.ts";

const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const [HUB, APP, TOKEN, FRIEND] = [contract(1), contract(2), contract(3), Keypair.random().publicKey()];
const hub = openHub(NETWORKS.testnet, HUB);
const FROM = Date.parse("2026-12-28T12:00:00Z");
const MINUTE = 60_000;

type Commit = { key: Buffer; delegation: bigint; after: bigint; number: bigint; state: Buffer; release: boolean };
type Action = { number: bigint; contract: string; data: Buffer };
const commit = (number: bigint, count = 5): Commit =>
  ({ key: Buffer.from("k"), delegation: 7n, after: number - 1n, number, state: Buffer.from([count]), release: false });
const pays = (number: bigint): Action => ({ number, contract: APP, data: Buffer.from("pay") });
const payer = new Account(Keypair.random().publicKey(), "1");
const sent = (commits: Commit[], actions: Action[] = [], operator = 1, to = HUB) => new TransactionBuilder(payer, { fee: "100", networkPassphrase: NETWORKS.testnet.passphrase })
  .addOperation(new Contract(to).call("commit", ...hub.spec.funcArgsToScVals("commit", { operator, app: APP, commits, actions, signatures: [] }))).setTimeout(0).build();

/** What Stellar shows, a page of `size` events at a time, each in a ledger of its own. */
type Shown = { hash: string; at: number } & ({ tx: Transaction; says?: Pick<Commit, "delegation" | "number"> } | { runs: bigint; tx: Transaction; ok: boolean } | { out: bigint } | { registers: true } | { signs: number; state?: string } | { other: string });
const REGISTERED: Shown = { hash: "registered", at: FROM - 5 * MINUTE, registers: true };
function shows(later: Shown[], { latest = FROM + 60 * MINUTE, size = 2, first = [REGISTERED] } = {}) {
  const events = [...first, ...later];
  const latestLedger = events.length + 1;
  const place = (ledger: number) => `${(BigInt(ledger) << 32n) + 4096n}-0000000000`;
  const envelopes = new Map<Transaction, object>();
  return {
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async ({ cursor }: { cursor?: string }) => {
      const from = cursor ? Number(BigInt(cursor.split("-")[0]!) >> 32n) : 0;
      const page = events.slice(from, from + size);
      return {
        events: page.map((e) => ({ txHash: e.hash, ledgerClosedAt: new Date(e.at).toISOString(), topic: [], value: e })),
        cursor: page.length ? place(from + page.length) : `${(BigInt(latestLedger + 1) << 32n) - 1n}-4294967295`,
        latestLedger, latestLedgerCloseTime: String(latest / 1000), oldestLedgerCloseTime: String((events[0]?.at ?? FROM) / 1000),
      };
    },
    getTransaction: async (hash: string) => {
      const found = events.find((e) => e.hash === hash && "tx" in e);
      if (!found || !("tx" in found)) return { status: "NOT_FOUND" };
      if (!envelopes.has(found.tx)) envelopes.set(found.tx, found.tx.toEnvelope());
      return { status: "SUCCESS", envelopeXdr: envelopes.get(found.tx) };
    },
  };
}
const bundleIn = (tx: Transaction) => (commitIn(tx, HUB, 1) as Extract<Claim, { bundle: unknown }>).bundle;
const reader = (stellar: object, isRecent = false) => new OnStellar({
  options: hub.options, spec: hub.spec,
  parseEvent: (_: unknown, e: Shown) => "registers" in e ? { name: "OperatorRegistered", data: {} } : "out" in e
    ? { name: "CashedOut", data: { token: TOKEN, player: Buffer.alloc(32, 9), to: FRIEND, total: e.out, amount: 1n } }
    : "runs" in e ? { name: "ActionRan", data: { number: e.runs, ok: e.ok } } : "signs" in e ? { name: "ResultsPosted", data: { number: 1n, block: BigInt(e.signs), state: e.state && Buffer.from(e.state, "hex") } }
    : "other" in e ? { name: e.other, data: {} }
    : { name: "Committed", data: e.says ?? bundleIn(e.tx).commits[0] },
} as never, 1, stellar as never, isRecent);

type Bundle = { commits: Commit[]; actions?: Action[] };
function engineSaid(t: TestContext, bundles: Bundle[], exits: bigint[] = []) {
  const root = mkdtempSync(join(tmpdir(), "flyby-witness-"));
  const seen = new Seen(join(root, "seen.db"));
  t.after(() => {
    seen.close();
    rmSync(root, { recursive: true, force: true });
  });
  const say = (bundles: Bundle[], exits: bigint[] = []) => seen.add(seen.height + 1, {
    bundles: bundles.map(({ commits, actions = [] }) => ({ app: APP, commits, actions: actions.map((a) => ({ ...a, delegation: 7n })) })),
    exits: exits.map((total) => ({ token: TOKEN, player: Buffer.alloc(32, 9), to: FRIEND, total, amount: 1n })),
  });
  say(bundles, exits);
  return { say, seen };
}
/** Block 2 is made at the start, and one more each minute. */
const timeOf = async (block: number) => FROM + (block - 2) * MINUTE;
const stateOf = async (block: number) => (block > 1000 ? undefined : String(block).padStart(64, "0"));
/** Reads on until all is compared up to `time`. */
async function compare(on: OnStellar, seen: Seen, time: number, isAll = false, states: Parameters<OnStellar["step"]>[0]["stateOf"] = stateOf) {
  for (let i = 0; i < 5000; i++) {
    await on.step({ seen, timeOf, stateOf: states }, time, isAll ? Infinity : time);
    if (on.isRead(time, isAll)) return on.upTo(isAll ? Infinity : time);
  }
  throw new Error("It never gets there");
}
const differs = (what: RegExp) => (e: unknown) => e instanceof Differs && what.test(e.message);
const isTrouble = (what: RegExp) => (e: unknown) => !(e instanceof Differs) && what.test((e as Error).message);

test("a witness matches what the engine said, over pages and once it gets there", async (t) => {
  const { say, seen } = engineSaid(t, [{ commits: [commit(1n)] }]);
  const on = reader(shows([
    { hash: "a", at: FROM + MINUTE, tx: sent([commit(1n)]) },
    { hash: "b", at: FROM + 2 * MINUTE, tx: sent([commit(2n), commit(3n)]) },
    { hash: "c", at: FROM + 3 * MINUTE, out: 20n },
    { hash: "later", at: FROM + 11 * MINUTE, tx: sent([commit(4n, 99)]) },
  ]));
  assert.deepEqual(await compare(on, seen, FROM + 2 * MINUTE), { commits: 1, actions: 0, cashOuts: 0, last: "a", failed: [], open: ["b"], early: [] });
  say([{ commits: [commit(2n), commit(3n)] }], [20n]);
  assert.deepEqual(await compare(on, seen, FROM + 10 * MINUTE), { commits: 3, actions: 0, cashOuts: 1, last: "c", failed: [], open: [], early: [] });
  await assert.rejects(compare(on, seen, FROM + 17 * MINUTE), differs(/later/));
});

test("an honest session of any length is right, read bit by bit or all at once after a restart", async (t) => {
  for (const count of [999, 1000, 1001, 2500]) {
    const commits = Array.from({ length: count }, (_, i) => commit(BigInt(i + 1)));
    const { seen } = engineSaid(t, [{ commits }]);
    const all = shows(commits.map((c, i) => ({ hash: `tx${i}`, at: FROM + i * 1000, tx: sent([c]) })), { size: 100, latest: FROM + 3000 * 1000 });
    const end = FROM + (count - 1) * 1000;
    for (const time of [end, end + 1, end + 2 * MINUTE]) {
      assert.deepEqual(await compare(reader(all), seen, time), { commits: count, actions: 0, cashOuts: 0, last: `tx${count - 1}`, failed: [], open: [], early: [] });
    }
    const slow = reader(all);
    for (let time = FROM; time < end; time += 7 * MINUTE + 1) assert.deepEqual((await compare(slow, seen, time)).open, []);
    assert.equal((await compare(slow, seen, end)).commits, count);
  }
});

test("a witness names a state, a commit and a cash-out that no block says", async (t) => {
  const { seen } = engineSaid(t, [{ commits: [commit(1n)] }], [20n]);
  await assert.rejects(compare(reader(shows([{ hash: "false", at: FROM + MINUTE, tx: sent([commit(1n, 6)]) }])), seen, FROM + MINUTE),
    differs(/Transaction false took commit 1 of record 7, with the state 06/));
  for (const wrong of [{ tx: sent([commit(2n, 6)]) }, { out: 21n }]) {
    const on = reader(shows([{ hash: "made up", at: FROM + MINUTE, ...wrong }]));
    assert.deepEqual((await compare(on, seen, FROM + 6 * MINUTE)).open, ["made up"]);
    await assert.rejects(compare(on, seen, FROM + 6 * MINUTE + 1), differs(/made up/));
  }
});

test("a cash-out on Stellar has to be exactly a total that the engine said", async (t) => {
  const { seen, say } = engineSaid(t, [], [20n]);
  // Two in one block, of which a gateway sends the last.
  say([], [30n, 50n]);
  for (const total of [20n, 30n, 50n]) assert.equal((await compare(reader(shows([{ hash: "a", at: FROM + MINUTE, out: total }])), seen, FROM + 7 * MINUTE)).cashOuts, 1);
  for (const total of [7n, 25n, 40n, 51n]) {
    await assert.rejects(compare(reader(shows([{ hash: "false", at: FROM + MINUTE, out: total }])), seen, FROM + 7 * MINUTE), differs(/Transaction false took a cash-out to/));
  }
});

test("an action needs the commit it rests on, with it or before it, and counts if it ran", async (t) => {
  const { seen } = engineSaid(t, [{ commits: [commit(3n)], actions: [pays(1n)] }, { commits: [commit(4n), commit(2n)] }]);
  const on = (...txs: [tx: Transaction, runs?: bigint][]) => compare(reader(shows(txs.flatMap(([tx, runs], i) => {
    const one = { hash: `tx${i}`, at: FROM + i * 1000, tx };
    const { commits } = bundleIn(tx);
    return [...commits.map((says) => ({ ...one, says })), ...(runs ? [{ ...one, runs, ok: true }] : [])];
  }))), seen, FROM + 5 * MINUTE);
  assert.equal((await on([sent([commit(3n)], [pays(1n)]), 1n])).actions, 1);
  assert.equal((await on([sent([commit(4n)])], [sent([], [pays(1n)]), 1n])).actions, 1);
  // Sent once more with the next commit, the hub leaves it out.
  assert.equal((await on([sent([commit(3n)], [pays(1n)]), 1n], [sent([commit(4n)], [pays(1n)])])).actions, 1);
  const without = differs(/tx\d took .*Action 1 rests on commit 3 of record 7, which was not on Stellar by then/);
  await assert.rejects(on([sent([], [pays(1n)]), 1n]), without);
  await assert.rejects(on([sent([commit(2n)], [pays(1n)]), 1n]), without);
  await assert.rejects(on([sent([], [pays(1n)]), 1n], [sent([commit(3n)])]), without);
});

test("each event of the hub leads to a claim that is compared, or the check ends without an answer", async (t) => {
  const { seen } = engineSaid(t, [{ commits: [commit(1n), commit(2n)], actions: [pays(1n)] }], [20n]);
  const at = FROM + MINUTE;
  const read = async (events: object[], size: number) => {
    const { commits, actions, cashOuts, open, early } = await compare(reader(shows(events.map((e) => ({ at, ...e }) as Shown), { size })), seen, FROM + 5 * MINUTE);
    assert.deepEqual([open, early], [[], []]);
    return commits + actions + cashOuts;
  };
  const tx = sent([commit(1n), commit(2n)], [pays(1n)]);
  const [one, two, ran] = [{ hash: "a", tx, says: commit(1n) }, { hash: "a", tx, says: commit(2n) }, { hash: "a", tx, runs: 1n, ok: true }];
  // Another contract called the hub, with a commit that nobody made or an action.
  const wrapper = { hash: "w", tx: sent([commit(3n, 99)], [], 1, contract(5)) };
  const nested = [{ ...wrapper, says: commit(3n, 99) }, { ...wrapper, says: commit(4n, 99) }, { ...wrapper, runs: 1n, ok: true }];
  for (let size = 1; size <= 6; size++) {
    const honest = [one, two, ran, { hash: "b", out: 20n }, { hash: "c", out: 20n }];
    assert.equal(await read(honest, size), honest.length);
    assert.equal(await read([{ hash: "w", out: 20n }, { hash: "w", out: 20n }], size), 2);
    for (const e of nested) {
      for (const other of [{ hash: "w", out: 20n }, ...nested]) {
        for (const events of [[e, other], [other, e]]) await assert.rejects(read(events, size), isTrouble(/transaction w: It reached the hub through another contract/i));
      }
    }
    for (const more of [{ hash: "a", tx, says: commit(3n, 99) }, one, ran, { hash: "a", tx, runs: 2n, ok: true }]) {
      await assert.rejects(read([one, two, ran, more], size), isTrouble(/in transaction a, and the call there doesn't hold it/));
    }
    await assert.rejects(read([one, two, ran, { hash: "a", other: "Deposited" }], size), isTrouble(/The hub says Deposited in a/));
    await assert.rejects(compare(reader(shows([], { size, first: [{ ...one, at }, REGISTERED] })), seen, FROM + 5 * MINUTE), isTrouble(/doesn't go back/));
  }
});

test("what landed before a transaction that can't be read is compared, and nothing after it", async (t) => {
  const { seen } = engineSaid(t, [{ commits: [commit(1n)] }], [20n]);
  const at = FROM + MINUTE;
  const nested = { hash: "nested", at: at + MINUTE, tx: sent([commit(3n)], [], 1, contract(5)), says: commit(3n) };
  const [right, wrong, after] = [{ hash: "right", at, out: 20n }, { hash: "wrong", at, tx: sent([commit(2n, 99)]) }, { hash: "after", at: nested.at, out: 21n }];
  for (const size of [1, 2, 100]) {
    const on = (...events: Shown[]) => reader(shows(events, { size }));
    await assert.rejects(compare(on(right, wrong, nested, after), seen, FROM + 20 * MINUTE), differs(/Transaction wrong/));
    await assert.rejects(compare(on(right, nested, after), seen, FROM + 20 * MINUTE), isTrouble(/Transaction nested: .*another contract/));
    // While something before it is open, both are named.
    const waits = on(wrong, nested);
    for (let i = 0; i < 5; i++) await waits.step({ seen, timeOf, stateOf }, FROM + 3 * MINUTE);
    assert.deepEqual([waits.upTo(FROM + 3 * MINUTE).open, /Transaction nested/.test(waits.unread!)], [["wrong"], true]);
    // It says nothing about what is asked up to a block before it.
    assert.equal((await compare(on(right, nested), seen, at)).cashOuts, 1);
  }
});

test("what landed after the last block and what failed there is named", async (t) => {
  const { seen } = engineSaid(t, [{ commits: [commit(1n)], actions: [pays(1n)] }]);
  const on = reader(shows([
    { hash: "a", at: FROM + MINUTE, tx: sent([commit(1n)], [pays(1n)]) },
    { hash: "a", at: FROM + MINUTE, tx: sent([commit(1n)], [pays(1n)]), runs: 1n, ok: false },
    { hash: "after", at: FROM + 20 * MINUTE, out: 4n },
  ]));
  assert.deepEqual(await compare(on, seen, FROM + 5 * MINUTE), { commits: 1, actions: 1, cashOuts: 0, last: "a", failed: ["1 in a"], open: [], early: [] });
  assert.deepEqual((await compare(on, seen, FROM + 5 * MINUTE, true)).open, ["after"]);
});

test("nothing that landed before a session's blocks is left out", async (t) => {
  const { seen } = engineSaid(t, [{ commits: [commit(1n)] }]);
  const before = { hash: "before", at: FROM - 6 * MINUTE };
  await assert.rejects(compare(reader(shows([{ ...before, tx: sent([commit(1n, 6)]) }])), seen, FROM), differs(/before took commit 1/));
  await assert.rejects(compare(reader(shows([{ ...before, tx: sent([commit(2n)]) }])), seen, FROM), differs(/before took commit 2/));
  const unread = isTrouble(/doesn't go back to where operator 1 was registered/);
  const after = { hash: "a", at: FROM, tx: sent([commit(1n)]) };
  for (const later of [[], [after]]) await assert.rejects(compare(reader(shows(later, { first: [] })), seen, FROM), unread);
});

test("a witness that begins with a state says what can be from before it, and still finds what can't be", async (t) => {
  const start = async (after: Bundle[] = [], exits: bigint[] = []) => {
    const { say, seen } = engineSaid(t, []);
    // Block 3 is made a minute after the start.
    seen.begin(3, FROM + MINUTE, (await stateOf(3))!);
    say(after, exits);
    return seen;
  };
  const inBlock = (block: number) => pays(BigInt(block) << 20n);
  const later = FROM + 30 * MINUTE;
  const run = (seen: Seen, ...landed: Shown[]) => compare(reader(shows(landed, { first: [] }), true), seen, later);
  const fine = { actions: 0, cashOuts: 0, failed: [], open: [], early: [] };

  const seen = await start([{ commits: [commit(5n)] }], [20n]);
  assert.deepEqual(await run(seen,
    { hash: "old", at: FROM - MINUTE, tx: sent([commit(3n)]) },
    { hash: "both", at: FROM + 2 * MINUTE, tx: sent([commit(4n), commit(5n)]) },
    { hash: "out", at: FROM + 2 * MINUTE, out: 19n },
    { hash: "mine", at: FROM + 3 * MINUTE, out: 20n },
  ), { ...fine, commits: 0, cashOuts: 1, last: "mine", before: 3 });

  // It landed too long after to be one that was on its way.
  const slow = await run(await start(), { hash: "slow", at: FROM + 10 * MINUTE, out: 7n });
  assert.deepEqual(slow, { ...fine, commits: 0, last: undefined, open: ["slow"] });
  assert.equal(verdict({ ...slow, block: 9, time: later, from: { block: 3, time: FROM + MINUTE }, isUnheard: false }).code, ENDS.unchecked);

  const wrong: [Bundle[], bigint[], Shown][] = [
    [[{ commits: [commit(5n)] }], [], { hash: "x", at: FROM, tx: sent([commit(5n, 99)]) }],
    [[{ commits: [commit(5n)] }], [], { hash: "x", at: FROM, tx: sent([commit(4n), commit(5n, 99)]) }],
    [[{ commits: [commit(5n)] }], [], { hash: "x", at: FROM, tx: sent([commit(6n)]) }],
    [[], [20n], { hash: "x", at: FROM + 2 * MINUTE, out: 21n }],
    [[], [], { hash: "x", at: FROM + 2 * MINUTE, tx: sent([commit(4n)], [inBlock(4)]) }],
  ];
  for (const [bundles, exits, landed] of wrong) await assert.rejects(run(await start(bundles, exits), landed), differs(/^Transaction x/));

  assert.equal((await run(await start(), { hash: "x", at: FROM, tx: sent([commit(4n)], [inBlock(3)]) })).before, 1);
});

test("a state that was signed on Stellar has to be the one that the blocks lead to", async (t) => {
  const { seen } = engineSaid(t, []);
  const at = FROM + 5 * MINUTE, end = FROM + 30 * MINUTE;
  const signs = async (block: number, by = block, hash = "a") => ({ hash, at, signs: block, state: (await stateOf(by))! });
  const run = (landed: Shown[], time = end) => compare(reader(shows(landed)), seen, time);
  const fine = { commits: 0, actions: 0, cashOuts: 0, failed: [], open: [], early: [] };
  assert.deepEqual(await run([await signs(7, 7, "b"), await signs(6)]), { ...fine, last: "a", signed: { block: 6, hash: "a" } });
  await assert.rejects(run([await signs(6, 7)]), differs(/Transaction a took the hash 0+7 of the state after block 6 to Stellar.*Our engine has another one, with the hash 0+6$/));
  // A council whose members can't compare states signs results without one.
  assert.deepEqual(await run([{ hash: "b", at, signs: 7 }, await signs(6)]), { ...fine, last: "a", signed: { block: 6, hash: "a" } });
  // Signed results are no commit and no cash-out, so a witness that found nothing else says so.
  for (const [landed, isEmpty] of [[[await signs(6)], true], [[await signs(6), { hash: "x", at, out: 20n }], false]] as const) {
    const on = reader(shows([...landed], { size: 9 }));
    await compare(on, seen, at - 1).catch(() => {});
    assert.equal(on.isEmpty, isEmpty);
  }
  // The engine has not come to it, or it never will.
  const far = { hash: "a", at, signs: 2000, state: "ab".repeat(32) };
  assert.deepEqual((await run([far], at + MINUTE)).open, ["a"]);
  await assert.rejects(run([far]), differs(/no block made by 5 minutes later says so/));

  // One that began with block 3 has that one's state too, and none from before.
  seen.begin(3, FROM + MINUTE, (await stateOf(3))!);
  const later = await run([await signs(2, 9, "old"), await signs(6, 6, "b")]);
  assert.deepEqual(later, { ...fine, last: "b", signed: { block: 6, hash: "b" }, before: 1 });
  const { text } = verdict({ ...later, block: 9, time: end, from: { block: 3, time: FROM + MINUTE }, isUnheard: false });
  assert.match(text, /can be from then\. The state after block 6 is the one that was signed on Stellar in b$/);

  // The session's engine began with another first block, so no hash can be the same.
  const unlike = await compare(reader(shows([await signs(6, 7)])), seen, end, false, async () => null);
  assert.deepEqual(unlike, { ...fine, last: undefined, unlike: 1 });
  assert.match(verdict({ ...unlike, block: 9, time: end, isUnheard: false }).text, /^ALL RIGHT.*1 state signed on Stellar can't be compared/);
});

test("a witness that began later says that it read from the first ledger it asked for, and not from the oldest", async (t) => {
  const { seen } = engineSaid(t, []);
  const on = reader(shows([{ hash: "a", at: FROM + MINUTE, signs: 6 }]), true);
  await compare(on, seen, FROM + 30 * MINUTE);
  // Ten ledgers take almost a minute.
  assert(on.since! >= REGISTERED.at + MINUTE, `${on.since! - REGISTERED.at} ms after the oldest`);
});

test("what a witness took on trust is in its verdict", () => {
  const { code, text } = verdict({ block: 9, time: FROM, commits: 2, actions: 0, cashOuts: 0, failed: [], open: [], early: [], isUnheard: false, from: { block: 3, time: FROM }, before: 1 });
  assert.equal(code, ENDS.right);
  assert.match(text, /It began with the state that the session gave of block 3, made at .*All before that is taken on trust, with 1 transaction on Stellar that can be from then\. No state since then was signed on Stellar$/);
});

test("the answer doesn't depend on how far the engine is by then, and names a block that says it too late", async (t) => {
  const { seen, say } = engineSaid(t, []);
  while (seen.height < 11) say([]);
  say([{ commits: [commit(1n)] }], [20n]);
  say([], [30n]);
  const said = await timeOf(12);
  for (const claim of [{ tx: sent([commit(1n)]) }, { out: 20n }]) {
    for (const time of [said, said + 60 * MINUTE]) {
      const at = (before: number) => compare(reader(shows([{ hash: "a", at: said - before, ...claim }], { latest: time })), seen, time);
      assert.deepEqual((await at(MINUTE)).early, []);
      const { early, open, commits, cashOuts } = await at(MINUTE + 1000);
      assert.deepEqual({ early, open, commits, cashOuts }, { early: ["a"], open: [], commits: 0, cashOuts: 0 });
      assert.deepEqual((await at(5 * MINUTE)).early, ["a"]);
      await assert.rejects(at(5 * MINUTE + 1000), differs(/the first block that says so, 12, was made 5 minutes later/));
    }
  }
  // Both ways of being too late name the clock, also before the block that says it has run.
  const late = () => reader(shows([{ hash: "a", at: said - 6 * MINUTE, out: 20n }]));
  await assert.rejects(compare(late(), seen, said), differs(/the first block that says so, 12, .*If the session's clock is that far ahead/));
  const early = engineSaid(t, []).seen;
  await assert.rejects(compare(late(), early, said - 30_000), differs(/no block made by 5 minutes later says so\. If the session's clock is that far ahead/));
  // An engine that began again has not run that block yet.
  const again = reader(shows([{ hash: "a", at: said, out: 20n }]));
  await again.step({ seen, timeOf: async () => undefined, stateOf }, said);
  await again.step({ seen, timeOf: async () => undefined, stateOf }, said);
  assert.deepEqual(again.upTo(said).open, ["a"]);
});

test("a witness doesn't call it different when it can't tell", async (t) => {
  const { seen } = engineSaid(t, []);
  const end = FROM + 10 * MINUTE;
  const behind = reader(shows([], { latest: end - MINUTE }));
  await behind.step({ seen, timeOf, stateOf }, end);
  assert.equal(behind.isRead(end), false);

  // A server a ledger behind refuses the place that another one gave, as does one that has forgotten it.
  const range = shows([]);
  const { getEvents } = range;
  let oldest = 1;
  range.getHealth = async () => ({ oldestLedger: oldest });
  range.getEvents = async (query) => {
    if (query.cursor) throw new Error("startLedger must be within the ledger range: 1 - 2");
    return getEvents(query);
  };
  const other = reader(range);
  await other.begin(new AbortController().signal, () => {});
  await other.step({ seen, timeOf, stateOf }, FROM + 2 * 60 * MINUTE);
  assert.equal(other.isRead(FROM + 2 * 60 * MINUTE), false);
  oldest = 1000;
  await assert.rejects(async () => other.step({ seen, timeOf, stateOf }, FROM + 2 * 60 * MINUTE), isTrouble(/has forgotten what comes next.*seven days/));

  const lost = shows([{ hash: "a", at: FROM + MINUTE, tx: sent([commit(1n)]) }]);
  const { getTransaction } = lost;
  lost.getTransaction = async () => ({ status: "NOT_FOUND" });
  const on = reader(lost);
  await assert.rejects(compare(on, seen, end), isTrouble(/does not show transaction a/));
  lost.getTransaction = getTransaction;
  await assert.rejects(compare(on, seen, end), Differs);

  // A busy server refuses some of a page. What it gave isn't asked for again, and counts once.
  const two = engineSaid(t, [{ commits: [commit(1n), commit(2n)] }]).seen;
  const busy = shows([1n, 2n].map((n) => ({ hash: `${n}`, at: FROM + Number(n), tx: sent([commit(n)]) })));
  const asked: string[] = [];
  const { getTransaction: give } = busy;
  busy.getTransaction = async (hash) => {
    if (asked.push(hash) === 2) throw new Error("429");
    return give(hash);
  };
  const again = reader(busy);
  await assert.rejects(compare(again, two, end), isTrouble(/429/));
  assert.equal((await compare(again, two, end)).commits, 2);
  assert.deepEqual(asked, ["1", "2", "2"]);

  const broken = { rest: () => undefined, saidIn: () => { throw new Error("database is not open"); } };
  await assert.rejects(compare(reader(busy), broken as never, end), isTrouble(/database is not open/));
  assert.throws(() => commitIn(sent([], [], 2), HUB, 1), isTrouble(/another contract/));
  assert.throws(() => commitIn(sent([], [], 1, contract(5)), HUB, 1), isTrouble(/another contract/));
});

test("it's all right only if nothing is open, and different only if that is proven", () => {
  const done: Compared = { block: 1000, time: FROM, commits: 2, actions: 1, cashOuts: 0, last: "a", failed: [], open: [], early: [], isUnheard: false };
  const { right, differs, unchecked } = ENDS;
  const all: [Compared | undefined, unknown, number, RegExp][] = [
    [done, undefined, right, /^ALL RIGHT up to block 1,000, made at 2026-12-28 12:00:00 UTC\. On Stellar 2 commits, 1 action and 0 cash-outs match, the last in a$/],
    [{ ...done, failed: ["1 in a"] }, undefined, right, /1 action of these failed there: 1 in a/],
    [{ ...done, open: ["x"] }, undefined, unchecked, /^COULDN'T CHECK everything.*Open, as no block explains it so far: x$/],
    [{ ...done, early: ["y"] }, undefined, unchecked, /^COULDN'T CHECK everything.*a clock may be wrong: y$/],
    [{ ...done, isUnheard: true }, undefined, unchecked, /^COULDN'T CHECK everything.*none of them is on Stellar/],
    [undefined, undefined, unchecked, /^COULDN'T CHECK/],
    [done, new Error("fetch failed"), unchecked, /^COULDN'T CHECK: fetch failed\. It came to block 1,000/],
    [undefined, "odd", unchecked, /^COULDN'T CHECK: odd$/],
    [done, new Differs("Block 9 comes out differently"), differs, /^DIFFERS: Block 9 comes out differently$/],
  ];
  for (const [done, why, code, text] of all) {
    const is = verdict(done, why);
    assert.equal(is.code, code);
    assert.match(is.text, text);
  }
  // Those that Node, npm and shells use for trouble of their own.
  for (const code of [differs, unchecked]) assert(code > 14 && code < 64);
});

/** Stops the witness's own time only. The mock of all timers breaks those that a `fetch` before it set. */
function stopTime(t: TestContext) {
  let now = Date.now();
  const waiting = new Set<{ until: number; done: () => void }>();
  const mocks = [
    t.mock.method(Date, "now", () => now),
    t.mock.method(performance, "now", () => now),
    t.mock.method(timers, "setTimeout", (ms: number, value: unknown, { signal }: { signal?: AbortSignal } = {}) => new Promise((done, fail) => {
      const one = { until: now + ms, done: () => done(value) };
      const abort = () => {
        waiting.delete(one);
        fail(signal!.reason);
      };
      if (signal?.aborted) return abort();
      waiting.add(one);
      signal?.addEventListener("abort", abort, { once: true });
    })),
  ];
  const tick = (ms: number) => {
    now += ms;
    for (const one of waiting) if (one.until <= now && waiting.delete(one)) one.done();
  };
  return {
    tick,
    /** Time goes by, a second at a time. */
    async pass(ms: number) {
      for (let i = 0; i < ms; i += 1000) {
        tick(1000);
        for (let turn = 0; turn < 10; turn++) await new Promise((done) => setImmediate(done));
      }
    },
    goesOn: () => mocks.forEach((m) => m.mock.restore()),
  };
}

const NONE = "11111111111111111111111111111111";
/** A session that says it is at a block, and no more. */
async function session(t: TestContext, { block = 5000, engine }: { block?: number; engine?: string } = {}) {
  const status = { network: NETWORKS.testnet, hub: HUB, operator: 1, account: NONE, port: NONE, tasks: NONE, random: NONE, keys: NONE, tokens: [], block, engine };
  return { url: await answers(t, () => status), status };
}
async function answers(t: TestContext, answer: (request: IncomingMessage) => unknown) {
  const server = createServer(async (request, response) => void response.end(JSON.stringify(await answer(request))));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
type Shape = { isStarting?: boolean; waits?: string; at?: { block: number; time: number }; session?: object };
/** Runs it with a member that is as `is`, which may change, and gives the verdict. */
async function run(t: TestContext, is: Shape, { engine, stellar = shows([]) as object, seen = engineSaid(t, []).seen, upTo, stop = new AbortController(), block }:
  { engine?: string; stellar?: object; seen?: Seen; upTo?: number; stop?: AbortController; block?: number } = {}) {
  const { url, status } = await session(t, { block, engine });
  const lines: string[] = [];
  let done: Compared | undefined;
  let stops = 0;
  let tell!: Parameters<typeof startMember>[0];
  let begun!: () => void;
  const begins = new Promise<void>((done) => (begun = done));
  const start = async (options: Parameters<typeof startMember>[0]) => {
    tell = options;
    begun();
    return Object.defineProperties({ seen, timeOf: async () => FROM + 5 * MINUTE, stop: async () => void stops++ }, Object.fromEntries(["isStarting", "at", "session", "waits"].map((name) =>
      [name, { get: () => is[name as keyof Shape] }])));
  };
  const ending = witness({ session: url, dir: "none", port: 1, stellar: NETWORKS.testnet, upTo, say: (text) => lines.push(text), onCompared: (now) => (done = now) },
    stop.signal, start as never, reader(stellar)).then(() => verdict(done), (e) => verdict(done, e));
  await Promise.race([begins, ending]);
  return { ending, lines, status, report: (event: object) => tell.report(event), exit: (why: string) => tell.onExit(why), stops: () => stops, compared: () => done };
}
const until = async (what: () => unknown) => {
  for (let i = 0; !what(); i++) {
    assert(i < 200, "it takes too long");
    await sleep(50);
  }
};

test("a witness goes a minute past the block it was given, so that nothing up to there is left open", async (t) => {
  const at = { block: 4000, time: FROM + 5 * MINUTE };
  const is: Shape = { at };
  const stellar = shows([{ hash: "near", at: at.time - 1000, out: 20n }]);
  const { seen, say } = engineSaid(t, []);
  const { ending, compared, stops } = await run(t, is, { stellar, seen, upTo: 4000 });
  await until(() => compared()?.open.length);
  say([], [20n]);
  is.at = { block: 4500, time: at.time + MINUTE };
  const { code, text } = await ending;
  assert.equal(code, ENDS.right);
  assert.match(text, /up to block 4,000, .*1 cash-out match/);
  assert.equal(stops(), 1);

  // It goes on until it's sure of what no block says.
  is.at = { block: 4500, time: at.time + 4 * MINUTE };
  const wrong = await run(t, is, { stellar, upTo: 4000 });
  await until(() => wrong.compared()?.open.length);
  is.at = { block: 4700, time: at.time + 5 * MINUTE };
  assert.equal((await wrong.ending).code, ENDS.differs);
});

test("a cash-out signed after the session's last block is not all right", async (t) => {
  const is = { at: { block: 4999, time: FROM + 5 * MINUTE } };
  const stellar = shows([{ hash: "late", at: FROM + 30 * MINUTE, out: 20n }]);
  for (const upTo of [undefined, 4999]) {
    const stop = new AbortController();
    const time = stopTime(t);
    const { ending, compared } = await run(t, is, { stellar, upTo, stop });
    // Its block may still come, so it waits with the answer.
    await time.pass(upTo ? 4 * MINUTE : 2 * MINUTE);
    assert.deepEqual(compared()!.open, ["late"]);
    if (upTo) await time.pass(2 * MINUTE);
    else stop.abort();
    const { code, text } = await ending;
    assert.equal(code, ENDS.unchecked);
    assert.match(text, /late/);
    time.goesOn();
  }
  // The same without it.
  const time = stopTime(t);
  const { ending } = await run(t, is, { upTo: 4999 });
  await time.pass(2 * MINUTE);
  assert.equal((await ending).code, ENDS.right);
});

test("a witness gives up after five minutes without an answer, and not while its engine reads back or the computer sleeps", async (t) => {
  const is: Shape = { isStarting: true };
  const time = stopTime(t);
  const waits = await run(t, is, { upTo: 4000 });
  await time.pass(20 * MINUTE);
  assert(waits.lines.some((l) => /reads back/.test(l)));
  // The hub is asked for next, and nobody answers.
  is.isStarting = false;
  await time.pass(2000);
  waits.report({ kind: "retrying", why: "fetch failed" });
  await time.pass(2 * MINUTE);
  time.tick(60 * MINUTE);
  await time.pass(MINUTE);
  const isOver = Promise.race([waits.ending.then(() => true), time.pass(2000).then(() => false)]);
  assert.equal(await isOver, false);
  await time.pass(2 * MINUTE);
  const { code, text } = await waits.ending;
  assert.equal(code, ENDS.unchecked);
  assert.match(text, /Not one block could be run for 5 minutes: fetch failed/);

  // Blocks go on, and Stellar's server doesn't answer.
  let block = 3000;
  const stellar = shows([], { latest: FROM });
  const { getEvents } = stellar;
  let asked = 0;
  stellar.getEvents = async (query) => {
    if (asked++) throw new Error("no route");
    return getEvents(query);
  };
  const silent = await run(t, { get at() { return { block: block++, time: FROM + MINUTE }; } }, { stellar, upTo: 4000 });
  await time.pass(6 * MINUTE);
  const end = await silent.ending;
  assert.equal(end.code, ENDS.unchecked);
  assert.match(end.text, /The Stellar server showed nothing more for 5 minutes: no route/);
});

test("a Stellar server that gives a little at a time is waited for", async (t) => {
  // It gives two transactions for each page that is asked for, so 100 take eight minutes.
  let block = 4500;
  const at = { get block() { return block++; }, time: FROM + 6 * MINUTE };
  const commits = Array.from({ length: 199 }, (_, i) => commit(BigInt(i + 1)));
  const { seen } = engineSaid(t, [{ commits }]);
  const stellar = shows(commits.map((c, i) => ({ hash: `tx${i}`, at: FROM + 5 * MINUTE, tx: sent([c]) })), { size: 100 });
  const { getEvents, getTransaction } = stellar;
  let left = 0;
  stellar.getEvents = async (query) => {
    left = 2;
    return getEvents(query);
  };
  stellar.getTransaction = async (hash) => {
    if (left-- <= 0) throw new Error("429");
    return getTransaction(hash);
  };
  const time = stopTime(t);
  let end: ReturnType<typeof verdict> | undefined;
  void run(t, { at }, { stellar, seen, upTo: 4000 }).then(async ({ ending }) => (end = await ending));
  for (let i = 0; i < 60 * 60 && !end; i++) await time.pass(1000);
  const { code, text } = end!;
  assert.equal(code, ENDS.right, text);
  assert.match(text, /199 commits/);
});

test("what holds up the next block stays named until that has run", async (t) => {
  for (const [waits, upTo] of [undefined, 4000, 2999].flatMap((upTo) => [["The next block takes in arrival 42, and Stellar does not show it", upTo], ["Block 3,001 came out differently", upTo]] as const)) {
    const stop = new AbortController();
    const is: Shape = { at: { block: 3000, time: FROM + 5 * MINUTE }, waits };
    const time = stopTime(t);
    const { ending } = await run(t, is, { upTo, stop, block: 3001 + (upTo === 4000 ? 2000 : 0) });
    await time.pass(upTo ? 6 * MINUTE : 5000);
    stop.abort();
    const { code, text } = await ending;
    assert.equal(code, ENDS.unchecked, text);
    assert(text.includes(waits), text);
    time.goesOn();
  }
});

test("one that landed long after the state it began with is named, and the check ends", async (t) => {
  const { seen } = engineSaid(t, []);
  seen.begin(3, FROM - 10 * MINUTE, (await stateOf(3))!);
  const stellar = shows([{ hash: "slow", at: FROM - MINUTE, out: 7n }]);
  const { code, text } = await (await run(t, { at: { block: 4500, time: FROM + 7 * MINUTE } }, { seen, upTo: 4000, stellar })).ending;
  assert.equal(code, ENDS.unchecked);
  assert.match(text, /Open, as no block explains it so far: slow/);
});

test("what comes in after a check is through doesn't change its answer", async (t) => {
  const is: Shape = { at: { block: 4500, time: FROM + 7 * MINUTE } };
  let isThrough = false;
  let status: object;
  const url = await answers(t, () => {
    if (isThrough) is.waits = "The next block takes in arrival 42, and it was not looked up on Stellar yet";
    return status;
  });
  ({ status } = await session(t));
  const start = async () => Object.defineProperty({ at: is.at, seen: engineSaid(t, []).seen, timeOf: async () => FROM + 5 * MINUTE, stop: async () => {} }, "waits", { get: () => is.waits });
  let done: Compared | undefined;
  const onCompared = (now: Compared) => {
    done = now;
    isThrough = true;
  };
  await witness({ session: url, dir: "none", port: 1, stellar: NETWORKS.testnet, upTo: 4000, say: () => {}, onCompared }, new AbortController().signal, start as never, reader(shows([])));
  assert(is.waits);
  assert.equal(verdict(done).code, ENDS.right);
});

test("what no block explains is named by each end, also if Stellar's server doesn't give the rest", async (t) => {
  const at = { block: 3000, time: FROM + 5 * MINUTE };
  for (const [upTo, isFound] of [[undefined, false], [4000, false], [undefined, true]] as const) {
    const server = shows([{ hash: "made-up", at: FROM + 5 * MINUTE - 4000, out: 20n }], { size: 1 });
    let isGiven = false;
    const stellar = { ...server, getEvents: async (request: never) => {
      if (isGiven) throw new Error("Request failed with status code 429");
      const page = await server.getEvents(request);
      isGiven = page.events.some((e: { txHash: string }) => e.txHash === "made-up");
      return { ...page, latestLedger: page.latestLedger + 1000 };
    } };
    const stop = new AbortController();
    const time = stopTime(t);
    const { ending, compared, report } = await run(t, { at }, { upTo, stop, stellar });
    await time.pass(20_000);
    assert(isGiven);
    assert.equal(compared(), undefined);
    if (isFound) report({ kind: "disagrees", why: "Block 7 comes out differently" });
    else stop.abort();
    time.tick(30_000);
    const { code, text } = await ending;
    assert.equal(code, isFound ? ENDS.differs : ENDS.unchecked, text);
    assert.match(text, /Open, as no block explains it so far: made-up/);
    time.goesOn();
  }
});

test("it asks for the operator only while nothing at all is on Stellar", async (t) => {
  const { seen } = engineSaid(t, [], [20n]);
  const at = { block: 4500, time: FROM + 7 * MINUTE };
  const later = shows([{ hash: "later", at: FROM + 5 * MINUTE + 6000, out: 20n }]);
  assert.equal((await (await run(t, { at }, { seen, upTo: 4000, stellar: later })).ending).code, ENDS.right);
  const { code, text } = await (await run(t, { at }, { seen, upTo: 4000 })).ending;
  assert.equal(code, ENDS.unchecked);
  assert.match(text, /none of them is on Stellar/);
});

test("how a witness ends when it's stopped, its engine fails or the member finds something", async (t) => {
  const at = { block: 3000, time: FROM + 5 * MINUTE };
  for (const upTo of [undefined, 4000]) {
    const stop = new AbortController();
    const { ending, compared, stops } = await run(t, { at }, { upTo, stop });
    await until(compared);
    stop.abort();
    const { code, text } = await ending;
    assert.equal(code, upTo ? ENDS.unchecked : ENDS.right);
    assert.match(text, upTo ? /stopped before block 4,000/ : /up to block 3,000/);
    assert.equal(stops(), 1);
  }
  const other = { at, session: { hub: contract(9), operator: 1 } };
  assert.match((await (await run(t, other)).ending).text, /^COULDN'T CHECK: none belongs to another session/);
  const why = "Block 7 comes out differently";
  for (const [event, code, engine] of [
    [{ kind: "disagrees", why }, ENDS.differs],
    [{ kind: "disagrees", why, doubt: "engine" }, ENDS.differs, THRUPUT],
    [{ kind: "disagrees", why, doubt: "engine" }, ENDS.unchecked],
    [{ kind: "disagrees", why, doubt: "garbled" }, ENDS.unchecked, THRUPUT],
    [{ kind: "disagrees", why, doubt: "code" }, ENDS.unchecked, THRUPUT],
    [{ kind: "stuck", why }, ENDS.unchecked],
  ] as const) {
    const { ending, report } = await run(t, {}, { engine });
    report(event);
    const is = await ending;
    assert.equal(is.code, code);
    assert.match(is.text, /Block 7 comes out differently/);
  }
  const crashed = await run(t, {});
  crashed.exit("The engine stopped");
  assert.equal((await crashed.ending).code, ENDS.unchecked);
});

test("a Stellar server that can't show all of it ends it before the engine starts, and one that is busy doesn't", async (t) => {
  const { ending, stops } = await run(t, {}, { stellar: shows([], { first: [] }) });
  assert.match((await ending).text, /^COULDN'T CHECK.*where operator 1 was registered/);
  assert.equal(stops(), 0);

  const stellar = shows([]);
  const { getHealth } = stellar;
  let asked = 0;
  stellar.getHealth = async () => {
    if (!asked++) throw new Error("429");
    return getHealth();
  };
  const on = reader(stellar);
  const time = stopTime(t);
  const begins = on.begin(new AbortController().signal, () => {});
  await time.pass(11_000);
  await begins;

  stellar.getHealth = async () => { throw new Error("no route"); };
  const never = assert.rejects(reader(stellar).begin(new AbortController().signal, () => {}), isTrouble(/nothing for 5 minutes: no route/));
  await time.pass(6 * MINUTE);
  await never;
});

test("it ends without an answer if another session answers at the address by then", async (t) => {
  const at = { block: 3000, time: FROM + 5 * MINUTE };
  const why = "Block 7 comes out differently";
  for (const [change, code, text] of [
    [{}, ENDS.differs, /Block 7/],
    [{ hub: contract(9) }, ENDS.unchecked, /Another session answers at .*, or this one's engine was changed/],
    [{ operator: 2 }, ENDS.unchecked, /Another session answers at .* operator 2 .*it was found: Block 7/],
    [{ engine: "0.50.0" }, ENDS.unchecked, /Another session answers at .* engine 0\.50\.0/],
    // It can't be read any more.
    [{ block: "x".repeat(MOST_BODY + 1) }, ENDS.unchecked, /didn't say whether it's still the same one .*Block 7/],
  ] as const) {
    const { ending, report, status } = await run(t, {}, { engine: THRUPUT });
    Object.assign(status, change);
    report({ kind: "disagrees", why });
    const is = await ending;
    assert.equal(is.code, code, is.text);
    assert.match(is.text, text);
  }
  // One answer that fails is asked for again.
  const { ending, report, status } = await run(t, {}, { engine: THRUPUT });
  let asked = 0;
  Object.defineProperty(status, "block", { enumerable: true, get: () => (asked++ ? 5000 : "x".repeat(MOST_BODY + 1)) });
  report({ kind: "disagrees", why });
  assert.equal((await ending).code, ENDS.differs);
  assert.equal(asked, 2);
  // And when it's stopped, or all was right up to then.
  const stop = new AbortController();
  const stopped = await run(t, { at }, { stop });
  await until(stopped.compared);
  stopped.status.operator = 2;
  stop.abort();
  assert.equal((await stopped.ending).code, ENDS.unchecked);
  const is: Shape = { at };
  const right = await run(t, is, { upTo: 4000 });
  right.status.operator = 2;
  is.at = { block: 4500, time: at.time + 2 * MINUTE };
  assert.equal((await right.ending).code, ENDS.unchecked);
  // One that goes on finds out within a minute or so.
  const time = stopTime(t);
  const goesOn = await run(t, { at });
  goesOn.status.operator = 2;
  let end: ReturnType<typeof verdict> | undefined;
  void goesOn.ending.then((is) => (end = is));
  for (let i = 0; i < 200 && !end; i++) await time.pass(1000);
  assert.match(end!.text, /^COULDN'T CHECK: Another session answers/);
});

// So that no program that a test starts can install a real engine, or run one that is there.
process.env.FLYBY_ENGINE = "/no-engine";
const MAIN = join(import.meta.dirname, "../src/witness-main.ts");
test("the command says what it couldn't do with a code of its own", async (t) => {
  const { url } = await session(t);
  const { stdout: other } = spawn(process.execPath, [MAIN, "--session", url, "--network", "local"], { stdio: ["ignore", "pipe", "ignore"] });
  assert.match(await text(other), /COULDN'T CHECK: The session is on the network "Test SDF .*--network/);
  for (const args of [[], ["--sesion", "x"], ["http://127.0.0.1:1"], ["--session", "http://127.0.0.1:1"], ["--session", "x", "--network", "moon"]]) {
    const { status, stdout } = spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf8" });
    assert.equal(status, ENDS.unchecked, args.join(" "));
    assert.match(stdout, /COULDN'T CHECK: /);
  }
});

test("Ctrl-C while the engine reads back its blocks ends all at once, and keeps them", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-stop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { status } = await session(t);
  // On a line that is a little slow, the last look takes longer than the engine to end.
  let lagMs = 0;
  const url = await answers(t, async () => {
    await sleep(lagMs);
    return status;
  });
  const stellar = await answers(t, async (request) => registered(HUB)(await text(request)));
  // An engine that never gets there.
  const [engine, dir, launches] = [join(root, "engine-bin"), join(root, "data"), join(root, "launches")];
  mkdirSync(engine);
  for (const name of ["thruput", "hog-devnode"]) {
    writeFileSync(join(engine, name), `#!/bin/sh\n[ "$1" = --version ] && { echo "${name} ${name === "thruput" ? THRUPUT : CORE} (none)"; exit; }\necho x >> "${launches}"\nexec sleep 60\n`);
    chmodSync(join(engine, name), 0o755);
  }
  const kept = join(dir, "engine/chain/kept");
  mkdirSync(join(dir, "engine/chain"), { recursive: true });
  writeFileSync(kept, "");
  joined(dir, status);
  const port = await freePorts(4);
  const child = spawn(process.execPath, [MAIN, "--session", url, "--to", "4000", "--dir", dir, "--port", String(port), "--rpc", stellar],
    { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, FLYBY_ENGINE: engine } });
  let said = "";
  child.stdout.setEncoding("utf8").on("data", (more) => (said += more));
  const code = new Promise((done) => child.once("close", done));
  // The shell makes the file a moment before it writes to it.
  await until(() => existsSync(launches) && readFileSync(launches, "utf8"));
  lagMs = 1000;
  // A terminal tells all of them, and npm once more.
  process.kill(-child.pid!, "SIGINT");
  await sleep(100);
  try {
    process.kill(-child.pid!, "SIGINT");
  } catch {}
  assert.equal(await Promise.race([code, sleep(15_000, "still running", { ref: false })]), ENDS.unchecked);
  assert.match(said, /stopped before block 4,000/);
  assert.equal(readFileSync(launches, "utf8"), "x\n");
  assert(existsSync(kept));

  // Both programs look for the engine, and only once they have their ports.
  const old = join(root, "old");
  mkdirSync(old);
  writeFileSync(join(old, "thruput"), "#!/bin/sh\necho 'thruput 0.48.0 (none)'\n", { mode: 0o755 });
  // Not every program answers.
  const other = createSocketServer(() => {});
  await new Promise<void>((done) => other.listen(port + 1, "127.0.0.1", done));
  t.after(() => other.close());
  lagMs = 0;
  for (const main of [MAIN, join(import.meta.dirname, "../src/member-main.ts")]) {
    for (const [at, what] of [[port + 1, /EADDRINUSE/], [port, new RegExp(`Port ${port + 1} is taken`)], [port + 2, /FLYBY_ENGINE names .*old, which has no thruput .* Build it again/]] as const) {
      const { stdout, stderr } = spawn(process.execPath, [main, "--session", url, "--dir", dir, "--network", main === MAIN ? "testnet" : "local", "--port", String(at), "--rpc", stellar],
        { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FLYBY_ENGINE: old } });
      const all = (await Promise.all([text(stdout), text(stderr)])).join("");
      assert.match(all, what);
      if (main === MAIN && at !== port + 2) assert.match(all, /COULDN'T CHECK: .* Name another one with --port/);
    }
  }
});

test("a stop ends the install of the engine, which begins once the ports are free", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-stop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { url, status } = await session(t);
  const dir = join(root, "data");
  mkdirSync(dir);
  joined(dir, status);
  const events: string[] = [];
  let begins!: () => void;
  const begun = new Promise<void>((done) => (begins = done));
  const member = await startMember({
    session: url, dir, host: "127.0.0.1", port: await freePorts(2), stellar: { ...NETWORKS.testnet, rpcUrl: "http://127.0.0.1:1" }, isWitness: true,
    install: (signal) => new Promise((_, failed) => {
      begins();
      signal.addEventListener("abort", () => failed(signal.reason));
    }),
    report: ({ kind }: { kind?: string }) => events.push(kind!), onExit: (why) => events.push(why),
  });
  await begun;
  assert(member.isStarting);
  await member.stop();
  assert.deepEqual(events, []);
});
