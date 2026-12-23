import assert from "node:assert/strict";
import { test } from "node:test";
import { whenMoved } from "../../moved.ts";

test("a page starts over when, and only when, its session is replaced", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let answer = () => Response.json({ app: "old" });
  t.mock.method(globalThis, "fetch", async () => answer());
  let moves = 0;
  whenMoved("/game.json", "old", () => moves++);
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
