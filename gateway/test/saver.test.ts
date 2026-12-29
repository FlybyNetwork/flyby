import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startSaver } from "../src/saver.ts";

function open(t: TestContext) {
  const s = { height: 5n, full: false, written: [] as string[], errors: [] as string[] };
  const saver = startSaver({
    height: async () => s.height,
    write: (text) => {
      if (s.full) throw new Error("disk full");
      s.written.push(text);
    },
    onError: (e) => s.errors.push(String(e)),
  });
  t.after(saver.stop);
  return Object.assign(s, saver);
}

test("nothing is written while a kill could still undo what it says", async (t) => {
  const s = open(t);
  s.save("credited in block 6");
  await sleep(600);
  s.height = 6n;
  await sleep(600);
  assert.deepEqual(s.written, []);
  s.height = 7n;
  await sleep(600);
  assert.deepEqual(s.written, ["credited in block 6"]);
});

test("what belongs beside a save is written just before it, and no sooner", async (t) => {
  const s = open(t);
  const told: string[] = [];
  const beside = (name: string) => () => {
    told.push(`${name}, then [${s.written}]`);
    return () => void told.push(`${name} after [${s.written}]`);
  };
  s.save("a", beside("a"));
  s.save("b", beside("b"));
  await sleep(600);
  assert.deepEqual(told, []);
  s.height = 9n;
  await sleep(600);
  assert.deepEqual(told, ["b, then []", "b after [b]"]);
});

test("what cannot be known to last is not written on the way out", async (t) => {
  const s = open(t);
  s.save("credited in block 6");
  await sleep(300);
  await s.stop();
  assert.deepEqual(s.written, []);
});

test("a full disk is reported, and the save is made once there is room", async (t) => {
  const s = open(t);
  s.full = true;
  s.save("a");
  await sleep(300);
  s.height = 9n;
  await sleep(600);
  assert.match(s.errors[0]!, /disk full/);
  s.full = false;
  await sleep(1300);
  assert.deepEqual(s.written, ["a"]);
});

test("one that takes long is waited for, and the next is written after it", async (t) => {
  const done: string[] = [];
  let height = 5n, end = () => {};
  const saver = startSaver({
    height: async () => height,
    write: (text) => new Promise((written) => (end = () => (done.push(text), written()))),
    onError: (e) => assert.fail(String(e)),
  });
  t.after(() => {
    end();
    return saver.stop();
  });
  saver.save("a");
  await sleep(400);
  height = 9n;
  await sleep(400);
  const first = end;
  saver.save("b");
  await sleep(400);
  height = 12n;
  await sleep(600);
  assert.equal(end, first, "both would write the same file");
  end();
  await sleep(400);
  height = 15n;
  await sleep(600);
  end();
  assert.deepEqual(done, ["a", "b"]);
});
