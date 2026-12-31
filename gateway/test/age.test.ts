import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startBridge } from "../src/bridge.ts";
import { Payments } from "../src/payments.ts";
import { PretendClock } from "./clock.ts";

test("the sum of what waits is as old as the newest block whose cash-outs are in it, whatever holds up the later ones", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-")), clock = new PretendClock();
  const payments = new Payments(join(dir, "payments.db"), undefined, clock);
  /** The engine makes a block a second. Its index can be late or stand still, and the question for the newest block can go without an answer. */
  let [tip, indexed, late, isTold, stands, isDown] = [1000n, 1000n, 0n, true, false, false];
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const events: { kind: string; what?: string }[] = [];
  const bridge = startBridge({
    clock, payments, port: new Uint8Array(32) as never, tokens: [], wallet: {} as never, save: () => {}, report: (e) => events.push(e),
    stellar: { getEvents: async () => ({ events: [], cursor: "430000000000-1" }) } as never,
    calls: { operator: 1, hub: { spec: { eventTopicFilter: () => [] }, options: { contractId: "hub" } } } as never,
    client: {
      getEvents: async () => {
        if (isDown) throw new Error("no answer");
        return { events: [], latestIndexedBlockHeight: indexed, nextCursor: null };
      },
      getChainTip: async () => {
        if (!isTold) throw new Error("no answer");
        return { blockHeight: tip };
      },
    } as never,
    progress: { ledger: 1, cursor: "430000000000-1", block: 0n, bundles: [], offers: [], releases: [], takenBack: [], delegated: 5n },
  });
  t.after(async () => {
    await bridge.stop();
    payments.close();
    rmSync(dir, { recursive: true });
  });
  const goOn = async (seconds: number, makes = true) => {
    for (; seconds > 0; seconds--) {
      if (makes) tip++;
      if (!stands) indexed = tip - late;
      await clock.sleep(1000);
      t.mock.timers.tick(1000);
    }
  };
  /** The newest block is only counted with the next one, and is asked for once a second. */
  const isNew = () => assert(bridge.age()! <= 4, `${bridge.age()}`);
  const isOld = (seconds: number) => assert(Math.abs(bridge.age()! - seconds) <= 4, `${bridge.age()} and not ${seconds}`);
  isTold = false;
  await goOn(5);
  assert.equal(bridge.age(), undefined, "nothing is known of it yet");
  isTold = true;
  await goOn(5);
  isNew();

  // The index stands still, though all that is asked is answered.
  stands = true;
  await goOn(40);
  isOld(40);
  assert(bridge.health().read <= 1);
  // It catches up in pieces, and is late for as long as it takes.
  indexed += 10n;
  await goOn(2);
  isOld(32);
  stands = false;
  await goOn(3);
  isNew();

  isDown = true;
  await goOn(60);
  isOld(60);
  isDown = false;
  await goOn(3);
  isNew();

  // Somebody sets the computer's clock back while no block comes: it gets no younger by that.
  stands = true;
  await goOn(20);
  t.mock.timers.setTime(Date.now() - 3_600_000);
  await goOn(20);
  isOld(40);

  // Nor while blocks come and the index is late.
  stands = false;
  late = 120n;
  await goOn(125);
  isOld(120);
  t.mock.timers.setTime(Date.now() - 3_600_000);
  await goOn(125);
  isOld(120);

  // The newest block is indexed, but isn't in the sum before the next one, so only the one before it counts, however old that is.
  late = 0n;
  await goOn(5);
  isNew();
  await goOn(30, false);
  await goOn(1);
  await goOn(3, false);
  isOld(35);
  await goOn(5);
  isNew();
  assert.deepEqual(events.filter(({ kind }) => kind !== "retrying"), []);
});
