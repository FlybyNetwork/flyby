import assert from "node:assert/strict";
import { test } from "node:test";
import { whenMoved } from "../../moved.ts";

test("a page starts over when, and only when, its session is replaced", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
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
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let answer = () => new Response("", { status: 404 });
  t.mock.method(globalThis, "fetch", async () => answer());
  let moves = 0;
  const settled = () => new Promise((done) => setImmediate(done));
  const later = () => (t.mock.timers.tick(15_000), settled());
  whenMoved("/game.json", () => moves++);
  await settled();
  answer = () => Response.json({ app: "old" });
  t.mock.timers.tick(1000);
  await settled();
  answer = () => Response.json({ app: "new" });
  t.mock.timers.tick(1000);
  await settled();
  assert.equal(moves, 0, "asks less often once it knows");
  answer = () => Response.json({ app: "old" });
  await later();
  assert.equal(moves, 0);
  answer = () => Response.json({ app: "new" });
  await later();
  assert.equal(moves, 1);
});
