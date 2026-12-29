import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEW_MS, VIEW_TRIES, whole } from "../src/whole.ts";

test("a read that new blocks break off goes on past its tries for five seconds, and any other error ends it", async (t) => {
  let [now, step, tries] = [0, 0, 0];
  t.mock.method(performance, "now", () => now);
  const read = async () => {
    tries++;
    now += step;
    throw new Error("retry the view");
  };
  for (const [ms, least] of [[VIEW_MS / 100, 101], [VIEW_MS, VIEW_TRIES]] as const) {
    [now, step, tries] = [0, ms, 0];
    await assert.rejects(whole(read), /retry the view/);
    assert.equal(tries, least);
  }
  tries = 0;
  assert.equal(await whole(async () => (++tries > 50 ? "read" : Promise.reject(new Error("retry the view")))), "read");
  tries = 0;
  await assert.rejects(whole(async () => (tries++, Promise.reject(new Error("no such contract")))), /no such contract/);
  assert.equal(tries, 1);
});
