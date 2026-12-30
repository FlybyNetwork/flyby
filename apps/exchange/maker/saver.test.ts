import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Exchange } from "../src/exchange.ts";

const sdk = await import("@flyby/sdk");
let saves = 0;
let refuses = false;
mock.module("@flyby/sdk", {
  namedExports: { ...sdk, run: async () => {
    if (refuses) throw new Error("no answer");
    saves++;
    market.record = { delegation: 1n, saved: BigInt(Math.floor(Date.now() / 1000)) };
    market.tally = { ...market.tally, lots: 0n };
  } },
});
const { isDue, startSaver, stellarOf } = await import("./saver.ts");

type Kept = Parameters<typeof isDue>[0];
const tally = { trades: 0n, last: 0n, at: 0n, from: 0n, high: 0n, low: 0n, lots: 0n };
let market: { -readonly [K in keyof Kept]: Kept[K] };
Object.assign(Exchange.v0_1.kept, { view: async () => ({ value: market }) });

test("after a trade the market is saved within about a minute, and in ten without one", () => {
  const record = { delegation: 1n, saved: 1000n };
  const traded = { ...tally, lots: 5n };
  assert.equal(isDue({ tally: traded, record }, 1060), false);
  assert.equal(isDue({ tally: traded, record }, 1060.1), true);
  assert.equal(isDue({ tally, record }, 1590), false);
  assert.equal(isDue({ tally, record }, 1601), true);
  assert.equal(isDue({ tally: traded, record: undefined } as unknown as Kept, 9999), false);
});

/** Runs a saver on a clock of its own. */
function start(t: TestContext, lent: () => boolean, more: { isAlone?: () => boolean; hadIt?: boolean; isClosing?: () => boolean; renews?: () => boolean; isPaying?: () => boolean } = {}) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2027, 0, 1) });
  t.mock.method(performance, "now", () => Date.now());
  const asked = { opened: 0, renewed: 0, came: 0 };
  const said: string[] = [];
  const wrong = new Set<string>();
  const flyby = { client: {}, hasRoom: async () => {}, record: async () => (lent() ? {} : undefined) } as unknown as Flyby;
  const stop = startSaver(flyby, {
    wallet: {} as never, app: new Uint8Array(32) as ContractAddress, home: "home", hadIt: false, came: () => void asked.came++,
    report: (e) => said.push(String(e.kind)), ...more,
    signs: { went: (job, well) => void (well ? wrong.delete(job) : wrong.add(job)), over() {}, alive() {} },
    stellar: {
      isClosing: async () => more.isClosing?.() ?? false,
      open: async () => void asked.opened++,
      renew: async (isPaying) => {
        if (isPaying?.()) throw new Error("a deposit is on its way");
        asked.renewed++;
        if (more.renews?.() === false) throw new Error("no answer");
      },
    },
  });
  t.after(() => {
    stop();
    mock.timers.reset();
  });
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1000);
      await new Promise(setImmediate);
    }
  };
  return { asked, said, wrong, wait };
}

test("it lends the record once, and saves while there is something to tell", async (t) => {
  market = { tally: { ...tally, lots: 5n }, record: undefined as never };
  saves = 0;
  let isLent = false;
  const { asked, wait } = start(t, () => isLent || asked.opened > 0);
  await wait(3);
  assert.equal(asked.opened, 1);
  await wait(200);
  assert.deepEqual([asked.opened, saves], [1, 0]);
  isLent = true;
  market.record = { delegation: 1n, saved: BigInt(Math.floor(Date.now() / 1000)) };
  await wait(400);
  assert.equal(saves, 1);
  market.tally = { ...tally, lots: 1n };
  await wait(20);
  assert.equal(saves, 2);
  // Its owner took it home, and a maker that starts later leaves it there too.
  isLent = false;
  market.record = undefined as never;
  await wait(4000);
  assert.deepEqual([asked.opened, asked.came], [1, 1]);
});

test("a record that was here before, or that a session about to end would get, is not lent", async (t) => {
  market = { tally, record: undefined as never };
  const before = start(t, () => false, { hadIt: true });
  await before.wait(4000);
  assert.equal(before.asked.opened, 0);
  mock.timers.reset();
  let closing = true;
  const { asked, wait } = start(t, () => false, { isClosing: () => closing });
  await wait(1000);
  assert.equal(asked.opened, 0);
  closing = false;
  await wait(125);
  assert(asked.opened > 0);
});

test("a record is lent only once its owner's deposit from before a restart is through", async (t) => {
  market = { tally, record: undefined as never };
  let isPaying = true;
  const { asked, wait } = start(t, () => false, { isPaying: () => isPaying });
  await wait(300);
  assert.equal(asked.opened, 0);
  isPaying = false;
  await wait(6);
  assert.deepEqual([asked.opened, asked.renewed], [1, 0]);
  await wait(3600);
  assert.equal(asked.renewed, 1);
});

test("nor is its contract renewed before a deposit that is signed and not through", async () => {
  const flyby = { url: "", status: { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, operator: 1 } } as unknown as Flyby;
  let isPaying = false;
  // The deposit was sent first, and nobody knows what became of it.
  const inTurn = async <T>(send: () => Promise<T>) => ((isPaying = true), send());
  const { renew } = stellarOf(flyby, Keypair.random(), StrKey.encodeContract(Buffer.alloc(32, 1)), new Uint8Array(32) as ContractAddress, inTurn);
  await assert.rejects(renew(() => isPaying), /deposit of its owner/);
});

test("a session that did not answer for an hour gets its save within two minutes of its answer", async (t) => {
  market = { tally: { ...tally, lots: 5n }, record: { delegation: 1n, saved: 0n } };
  [saves, refuses] = [0, true];
  const { wait } = start(t, () => true);
  await wait(3600);
  refuses = false;
  await wait(125);
  assert.equal(saves, 1);
});

test("with nobody there it saves what was traded once, and then nothing until somebody comes", async (t) => {
  let rests = true;
  const { wait } = start(t, () => true, { isAlone: () => rests });
  market = { tally: { ...tally, lots: 5n }, record: { delegation: 1n, saved: BigInt(Math.floor(Date.now() / 1000)) } };
  saves = 0;
  await wait(3600);
  assert.equal(saves, 1);
  rests = false;
  await wait(10);
  assert.equal(saves, 2);
});

test("a session that sends the record back is not lent it again and again, and a save that fails is tried again", async (t) => {
  market = { tally, record: undefined as never };
  saves = 0;
  const { asked, said, wait } = start(t, () => false);
  await wait(600);
  assert(asked.opened > 3 && asked.opened < 9, String(asked.opened));
  market = { tally: { ...tally, lots: 5n }, record: { delegation: 1n, saved: 0n } };
  refuses = true;
  await wait(1300);
  assert(said.includes("retrying"));
  refuses = false;
  await wait(3600);
  assert(saves > 0);
});

test("whatever becomes of its record and of each save, its contract is looked after once an hour, and it's told if that fails", async (t) => {
  const saved = () => ({ delegation: 1n, saved: BigInt(Math.floor(Date.now() / 1000)) });
  for (const [why, record, more] of [
    ["all is well", saved, {}],
    ["the record went home", () => undefined, { hadIt: true }],
    ["the session is about to end", () => undefined, { isClosing: () => true }],
    ["no save goes through", () => ({ delegation: 1n, saved: 0n }), {}],
  ] as const) {
    let works = false;
    refuses = why === "no save goes through";
    market = { tally: { ...tally, lots: refuses ? 5n : 0n }, record: record() as never };
    const { asked, wrong, wait } = start(t, () => true, { ...more, renews: () => works });
    await wait(3500);
    assert.deepEqual([asked.renewed, wrong.has("renew")], [1, false], why);
    await wait(3600);
    assert.deepEqual([asked.renewed, wrong.has("renew")], [2, true], why);
    works = true;
    await wait(3600);
    assert.deepEqual([asked.renewed, wrong.has("renew")], [3, false], why);
    mock.timers.reset();
  }
  refuses = false;
});
