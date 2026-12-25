import assert from "node:assert/strict";
import { test } from "node:test";
import { whenMoved } from "../../moved.ts";

test("a page starts over when, and only when, its session is replaced", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer = () => Response.json({ app: "old" });
  t.mock.method(globalThis, "fetch", async () => answer());
  let moves = 0;
  whenMoved("/game.json", () => moves++, "old");
  const later = async () => {
    t.mock.timers.tick(15_000);
    await new Promise((done) => setImmediate(done));
  };
  await later();
  answer = () => new Response("<html>", { status: 404 });
  await later();
  assert.equal(moves, 0);
  answer = () => Response.json({ app: "new" });
  await later();
  await later();
  assert.equal(moves, 1);
});

test("a page that was not told its contract goes by the first it reads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer = () => new Response("", { status: 404 });
  const { mock } = t.mock.method(globalThis, "fetch", async () => answer());
  let moves = 0;
  const settled = () => new Promise((done) => setImmediate(done));
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) t.mock.timers.tick(1000), await settled();
  };
  whenMoved("/game.json", () => moves++);
  await settled();
  await pass(120);
  assert.equal(mock.callCount(), 121, "once a second while there is no file");
  answer = () => Response.json({ app: "old" });
  await pass(1);
  answer = () => Response.json({ app: "new" });
  await pass(14);
  assert.equal(moves, 0, "asks less often once it knows");
  await pass(1);
  assert.equal(moves, 1);
  await pass(60);
  assert.equal(moves, 1);
});
