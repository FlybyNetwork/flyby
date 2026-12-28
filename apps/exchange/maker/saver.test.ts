import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import type { Flyby } from "@flyby/sdk";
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
const { isDue, startSaver } = await import("./saver.ts");

type Kept = Parameters<typeof isDue>[0];
const tally = { trades: 0n, last: 0n, at: 0n, high: 0n, low: 0n, lots: 0n };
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
function start(t: TestContext, lent: () => boolean, isAlone?: () => boolean) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2027, 0, 1) });
  const asked = { opened: 0, renewed: 0 };
  const said: string[] = [];
  const flyby = { client: {}, hasRoom: async () => {}, record: async () => (lent() ? {} : undefined) } as unknown as Flyby;
  const stop = startSaver(flyby, {} as never, new Uint8Array(32) as ContractAddress, "home", {
    open: async () => void asked.opened++,
    renew: async () => void asked.renewed++,
  }, (e) => said.push(String(e.kind)), isAlone);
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
  return { asked, said, wait };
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
  assert.deepEqual([saves, asked.renewed], [1, 1]);
  market.tally = { ...tally, lots: 1n };
  await wait(20);
  assert.equal(saves, 2);
});

test("with nobody there it saves what was traded once, and then nothing until somebody comes", async (t) => {
  let rests = true;
  const { wait } = start(t, () => true, () => rests);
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
