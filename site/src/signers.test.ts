import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { changeText, markCalledOff, OPEN, readChange } from "./signers.ts";

const [old, fresh] = [1, 2].map((n) => Buffer.alloc(32, n)) as [Buffer, Buffer];
const present = { owner: "G", signers: [old], threshold: 1, arrivals: 0n };
const change = { number: 1n, signers: [fresh], threshold: 1, from: 20_000 };
const now = Date.UTC(2027, 0, 5, 12);
const text = (ledger: number, over: object = {}) => changeText({ ...change, ...over }, present, ledger, now);

test("announced keys are told of from the first ledger until they lapse", () => {
  assert.equal(changeText(undefined, present, 5, now), "");
  assert.match(text(20_000 - 17_280), /can take over from ledger 20,000, about January [56]/);
  assert.match(text(19_999), /from ledger 20,000.*cash out before then/);
  assert.match(text(20_000), /at any moment until ledger 123,680, about January 1[01].*cash out now/);
  assert.match(text(20_000 + OPEN - 1), /at any moment/);
  assert.equal(text(20_000 + OPEN), "");
  assert.equal(text(20_001, { from: undefined }), "");
});

test("a change to the present keys, which calls off another, is not told of", () => {
  assert.equal(text(5000, { signers: [old] }), "");
  assert.notEqual(text(5000, { signers: [old], threshold: 2 }), "");
  assert.notEqual(text(5000, { signers: [old, fresh], threshold: 2 }), "");
});

test("the page counts the same ledgers as the hub", () => {
  const hub = readFileSync(new URL("../../stellar/hub/src/lib.rs", import.meta.url), "utf8");
  assert.equal(Number(/SIGNERS_OPEN: u32 = ([\d_]+);/.exec(hub)![1]!.replaceAll("_", "")), OPEN);
});

test("a hub from before says nothing, and one that can't be read is not taken for it", async () => {
  const hub = (answer: () => object) => ({ signer_change: async () => answer(), operator: async () => ({ result: { unwrap: () => present } }) }) as never;
  const fails = (why: string) => hub(() => ({ get result() { throw new Error(why); } }));
  assert.equal(await readChange(fails('Transaction simulation failed: "HostError: Error(WasmVm, MissingValue)"'), 1), "");
  await assert.rejects(readChange(fails("Network Error"), 1), /Network Error/);
  assert.match(await readChange(hub(() => ({ result: change, simulation: { latestLedger: 19_000 } })), 1), /from ledger 20,000/);
  assert.equal(await readChange(hub(() => ({ result: undefined })), 1), "");
});

test("the list of events tells a change that calls off another from new keys", async (t) => {
  // They need a page and Vite.
  t.mock.module("./shell.ts", { namedExports: { APPS: {} } });
  t.mock.module("./pulse.ts", { namedExports: { isTestnet: () => true } });
  const { detail, nameOf } = await import("./entries.ts");
  const hub = { operator: async () => ({ result: { unwrap: () => present } }) } as never;
  const event = (signers: Buffer[], name = "signers_changing") => ({ id: "1", name, tx: "", ledger: 5000, at: new Date(), fields: { signers, threshold: 1, from: 20_000 } });
  const [off, on, late] = [event([old]), event([fresh]), event([old])];
  assert.deepEqual(await Promise.all([markCalledOff(off, 5000, hub, 1), markCalledOff(on, 5000, hub, 1), markCalledOff(late, 20_000, hub, 1)]), [true, false, false]);
  assert.deepEqual([nameOf(off), detail(off)], ["Keys kept", "The change is called off"]);
  assert.match(detail(on), /from ledger 20000/);
  // Those keys may have been accepted since.
  assert.match(detail(late), /from ledger 20000/);
});
