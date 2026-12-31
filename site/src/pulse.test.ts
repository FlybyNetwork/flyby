import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("a page that was refused, not answered or hidden says nothing of the way it measured before", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return /\/pulse\.ts(\?|$)/.test(url) ? { ...file, source: `import.meta.env = {}; ${file.source}` } : file;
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
  let pace: number | undefined;
  onSession((session) => (pace = session?.perSecond), 1000);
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
  await ask(12);
  assert.ok(pace);
  answer = () => Response.json({ block: (block += 50_000), operator: 2 });
  await ask(1);
  assert.equal(pace, undefined, "another operator's height says nothing of the pace");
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

test("a Stellar server that stands still is told from one whose answer is missed", async (t) => {
  (globalThis.document as { hidden: boolean }).hidden = false;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let went = 0;
  t.mock.method(performance, "now", () => went);
  const healthy = (latestLedger: number) => () => Response.json({ result: { latestLedger, latestLedgerCloseTime: "1" } });
  let answer: () => Response = healthy(1);
  t.mock.method(globalThis, "fetch", async (url: string) => (url === "stellar" ? answer() : Response.json({ block: 1, network: { rpcUrl: "stellar" } })));
  const { onLedger, onSession }: typeof import("./pulse.ts") = await import(`./pulse.ts${"?ledgers"}`);
  let told: unknown;
  onSession(() => {}, 1000);
  onLedger((l, stands) => (told = l ? l.sequence : { stands }));
  const says = async (seconds: number) => {
    for (told = undefined; seconds > 0; seconds--) {
      went += 1000;
      t.mock.timers.tick(1000);
      await new Promise((done) => setImmediate(done));
    }
    return told;
  };
  assert.equal(await says(3), 1);
  for (const missed of [() => { throw new TypeError("Failed to fetch"); }, () => new Response("", { status: 503 }), () => Response.json({ error: "Too many calls" }, { status: 429 }),
    // Its other errors come as well with 200, and one has the same code.
    () => Response.json({ error: { code: -32603, message: "data stores are not initialized" } }), () => Response.json({ error: { code: -32601, message: "method not found" } }), () => Response.json({}), () => Response.json(null)]) {
    answer = missed;
    assert.deepEqual(await says(1), { stands: false });
  }
  // What it says once its newest ledger is over 30 seconds old.
  answer = () => Response.json({ error: { code: -32603, message: "latency (31s) since last known ledger closed is too high (>30s)" } });
  assert.deepEqual(await says(1), { stands: true });
  answer = healthy(2);
  assert.equal(await says(1), 2);
  assert.equal(await says(25), undefined);
  assert.deepEqual(await says(10), { stands: true });
});
