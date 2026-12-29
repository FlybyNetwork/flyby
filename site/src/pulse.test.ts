import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("a page that was refused, not answered or hidden says nothing of the way it measured before", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return url.endsWith("/pulse.ts") ? { ...file, source: `import.meta.env = {}; ${file.source}` } : file;
    },
  });
  const heard: (() => void)[] = [];
  const page = { hidden: false, addEventListener: (kind: string, run: () => void) => kind === "visibilitychange" && heard.push(run) };
  let frame = (_now: number) => {};
  Object.assign(globalThis, { document: page, matchMedia: () => new EventTarget(), requestAnimationFrame: (run: typeof frame) => (frame = run) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer = (): Response => Response.json({ block: 1 });
  let went = 0;
  t.mock.method(performance, "now", () => went);
  t.mock.method(globalThis, "fetch", async () => {
    went += 40;
    return answer();
  });
  const { onBlock, onSession, way } = await import("./pulse.ts");
  const { still } = await import("./still.ts");
  const passed = () => new Promise((done) => setImmediate(done));
  const ask = async (times: number) => {
    for (; times; times--) {
      t.mock.timers.tick(1000);
      await passed();
    }
  };
  const measured = "The way to our server and back takes 40 ms.";
  onSession(() => {}, 1000);
  await passed();
  await ask(3);
  assert.equal(way.text(100), measured);

  const shown: string[] = [];
  onBlock((block) => shown.push(block));
  let block = 1;
  const well = answer;
  answer = () => Response.json({ block: (block += 100) });
  const seen = async () => {
    await ask(1);
    frame(went);
    return shown.length;
  };
  const before = await seen();
  still.isPaused = true;
  assert.equal(await seen(), before, "Pause stops the number too");
  still.isPaused = false;
  assert.equal(await seen(), before + 1);
  answer = well;
  await ask(3);

  const fails: [string, () => Response][] = [
    ["429", () => new Response("Too many calls", { status: 429 })],
    ["503", () => new Response("", { status: 503 })],
    ["no network", () => { throw new TypeError("Failed to fetch"); }],
  ];
  for (const [name, fail] of fails) {
    answer = fail;
    await ask(1);
    assert.equal(way.text(100), "", name);
    answer = well;
    await ask(2);
    assert.equal(way.text(100), "", `${name}, then two answers`);
    await ask(1);
    assert.equal(way.text(100), measured, `${name}, then three answers`);
  }

  page.hidden = true;
  for (const run of heard) run();
  assert.equal(way.text(100), "", "hidden");
});

test("beside the claim stands what the session does now, and nothing until that is known", async () => {
  const { paceNow } = await import("./pulse.ts");
  const at = (perSecond?: number) => paceNow({ perSecond } as Parameters<typeof paceNow>[0]);
  assert.deepEqual([paceNow(), at(), at(0), at(105), at(84), at(56)], ["", "", "", " (9.5\u00a0ms now)", " (11.9\u00a0ms now)", " (17.9\u00a0ms now)"]);
  for (const slow of [10, 1.4]) assert.match(at(slow), /resting now/);
});
