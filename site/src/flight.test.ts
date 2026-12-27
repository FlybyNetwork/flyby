import assert from "node:assert/strict";
import { test } from "node:test";
import { Traveller } from "./flight.ts";

/** Follows it frame by frame, and says the longest step it made in one. */
function follow(record: Traveller, from: number, to: number, last = record.at(from)) {
  let longest = 0;
  for (let time = from; time <= to; time += 16) {
    const now = record.at(time);
    longest = Math.max(longest, Math.abs(now.up - last.up), Math.abs(now.down - last.down));
    last = now;
  }
  return { longest, last };
}

test("a record goes on from where it is, also when it cannot come home after all", () => {
  const record = new Traveller(0, 7);
  record.leave(100, 1000);
  let { longest, last } = follow(record, 0, 4000);
  assert.deepEqual([last.up, last.down, last.left], [1, 0, 100]);
  const steps: [at: number, what: () => void][] = [
    [4000, () => record.settle(4000)],
    [5000, () => record.stay(5000)],
    [5400, () => record.settle(5400)],
    [5800, () => record.settle(5800)],
    [6200, () => record.land(104, 6200)],
  ];
  for (const [i, [at, what]] of steps.entries()) {
    what();
    const way = follow(record, at, steps[i + 1]?.[0] ?? 9000, last);
    [longest, last] = [Math.max(longest, way.longest), way.last];
  }
  assert(longest < 0.03, `${longest}`);
  assert.deepEqual([last.down, last.home, last.value], [1, 104, "7"]);
});

test("one that is called home while it still rises goes up first", () => {
  const record = new Traveller(0, 7);
  record.leave(100, 0);
  record.settle(800);
  const { longest } = follow(record, 800, 9000);
  assert(longest < 0.03, `${longest}`);
  assert.deepEqual([record.at(2100).up, record.at(2100).down], [1, 0]);
});

test("a ledger that was guessed wrong is moved to the right one, not swapped", () => {
  const record = new Traveller(0, 7);
  record.leave(100, 0);
  record.told(101, false, 1000);
  record.settle(3000);
  record.land(103, 5000);
  record.told(104, true, 7000);
  let last = record.at(0), longest = 0;
  for (let time = 7000; time < 9000; time += 16) {
    const now = record.at(time);
    if (last.home) longest = Math.max(longest, Math.abs(now.home! - last.home));
    last = now;
  }
  assert(longest < 0.05, `${longest}`);
  assert.deepEqual([record.at(1000).left, last.left, last.home], [100, 101, 104]);
});

test("one that wanders goes from ledger to ledger without a jump, however late they are", () => {
  const record = new Traveller(0, 1);
  let last = record.at(0), longest = 0;
  const homes = new Set<number>();
  let [ledger, closed] = [50, 0];
  for (let time = 0; time < 120_000; time += 16) {
    // Between 4 and 7 seconds.
    if (time - closed > 4000 + ((ledger * 1237) % 3000)) [ledger, closed] = [ledger + 1, time];
    record.wander({ time, block: time / 10, ledger, since: (time - closed) / 1000, every: 5 });
    const now = record.at(time);
    if (now.home) homes.add(now.home);
    // It begins again from where it landed.
    if (now.left !== last.left) assert(now.left === last.home || last.left === undefined);
    else longest = Math.max(longest, Math.abs(now.up - last.up), Math.abs(now.down - last.down));
    last = now;
  }
  assert(longest < 0.05, `${longest}`);
  assert(homes.size > 4);
});
