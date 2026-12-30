import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

const status = (hub: string, operator = 1) => ({ network: { rpcUrl: "" }, hub, operator, tokens: [] });
const announced = { number: 1n, signers: [Buffer.alloc(32, 2)], threshold: 1, from: 20_000 };
const present = { signers: [Buffer.alloc(32, 1)], threshold: 1 };

let kept: Record<string, string> = {};
Object.assign(globalThis, {
  document: { hidden: false },
  localStorage: { getItem: (name: string) => kept[name] ?? null, setItem: (name: string, value: string) => (kept[name] = value) },
});
const asked: string[] = [];
let answer = (): object => ({ result: announced, simulation: { latestLedger: 19_000 } });
test.mock.module("@flyby/sdk", {
  namedExports: {
    openHub: (_: object, hub: string) => (asked.push(hub), { signer_change: async () => answer(), operator: async () => ({ result: { unwrap: () => present } }) }),
  },
});
const { watchChange } = await import("./signers.ts");
const { hasMoved, lastPlace } = await import("./last.ts");

/** A page just opened, on a site whose own session is `own`. */
async function open(t: TestContext, own?: object) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response(own ? JSON.stringify(own) : "", { status: own ? 200 : 404 }));
  asked.length = 0;
  const line = { textContent: "", hidden: true };
  let take!: (session?: { status: never }) => void;
  void watchChange(line as never, (to) => (take = to));
  const passed = async (ms = 0) => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
    t.mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
  };
  return { line, hears: async (hub?: string, operator?: number) => (take(hub ? { status: status(hub, operator) as never } : undefined), await passed(1000)), passed };
}

test("announced keys show while the session is stopped, on a first visit and on a reload", async (t) => {
  const first = await open(t, status("own"));
  await first.hears();
  assert.deepEqual([asked, first.line.hidden], [["own"], false]);
  t.mock.reset();
  t.mock.timers.reset();

  kept = {};
  const none = await open(t);
  await none.hears();
  assert.deepEqual([asked, none.line.hidden], [[], true]);
  await none.hears("seen");
  t.mock.reset();
  t.mock.timers.reset();

  const again = await open(t);
  await again.hears();
  assert.deepEqual([asked, again.line.hidden], [["seen"], false]);
  assert.match(again.line.textContent, /from ledger 20,000/);
  await again.hears("seen");
  await again.hears("seen", 2);
  assert.equal(JSON.parse(kept["flyby-session"]!).operator, 2, "another operator on the same hub is another session");
});

test("Stellar's silence is told of at once on opening, and after three failures later", async (t) => {
  const good = answer;
  t.after(() => (answer = good));
  const fails = () => { throw new Error("Network Error"); };
  answer = fails;
  const { line, hears, passed } = await open(t);
  await hears("seen");
  assert.match(line.textContent, /can't tell/);
  answer = () => ({ result: undefined });
  await passed(30_000);
  assert.equal(line.hidden, true);
  answer = fails;
  for (const hidden of [true, true, false]) {
    await passed(30_000);
    assert.equal(line.hidden, hidden);
  }
  answer = good;
  await passed(30_000);
  answer = fails;
  for (let i = 0; i < 4; i++) await passed(30_000);
  assert.match(line.textContent, /from ledger 20,000/);
});

test("an operator's announcement goes as another one takes over, also while Stellar is silent", async (t) => {
  const good = answer;
  t.after(() => (answer = good));
  const { line, hears, passed } = await open(t);
  await hears("seen", 1);
  assert.match(line.textContent, /from ledger 20,000/);
  answer = () => { throw new Error("Network Error"); };
  await hears("seen", 2);
  assert.deepEqual([line.textContent, line.hidden], ["", true]);
  await passed(30_000);
  assert.match(line.textContent, /can't tell/);

  let late!: (says: object) => void;
  answer = () => new Promise((done) => (late = done));
  await passed(30_000);
  const before = late;
  answer = () => ({ result: undefined });
  await hears("seen", 3);
  before(good());
  await passed();
  assert.deepEqual([line.textContent, line.hidden], ["", true], "what was asked of the one before");
});

test("the site's own session goes before another that this browser saw, and brings the tokens it saw there", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(status("own"))));
  const tokens = [{ symbol: "XLM" }];
  for (const [hub, known] of [["another", []], ["own", tokens]] as const) {
    kept = { "flyby-session": JSON.stringify({ ...status(hub), network: { rpcUrl: "old" }, tokens }) };
    const place = await lastPlace();
    assert.deepEqual([place?.hub, place?.network.rpcUrl, place?.tokens], ["own", "", known]);
  }
});

test("a session is another one with another hub, operator or list of tokens", () => {
  const was = { ...status("own"), tokens: [{ symbol: "XLM" }] } as never as Parameters<typeof hasMoved>[0];
  assert.deepEqual(
    [{}, { hub: "another" }, { operator: 2 }, { tokens: [] }].map((now) => hasMoved(was, { ...was, ...now })),
    [false, true, true, true],
  );
});
