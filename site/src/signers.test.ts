import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { changeText, markChanges, OPEN, readChange } from "./signers.ts";

const [old, fresh] = [1, 2].map((n) => Buffer.alloc(32, n)) as [Buffer, Buffer];
const present = { owner: "G", signers: [old], threshold: 1, arrivals: 0n };
const change = { number: 1n, signers: [fresh], threshold: 1, from: 20_000 };
const now = Date.UTC(2027, 0, 5, 12);
const text = (ledger: number, over: object = {}) => changeText({ ...change, ...over }, present, ledger, now);

test("announced keys are told of from the first ledger until they lapse", () => {
  assert.equal(changeText(undefined, present, 5, now), "");
  assert.match(text(20_000 - 17_280), /can take over from ledger 20,000, about January [56]/);
  assert.match(text(19_999), /from ledger 20,000.*withdraw before then/);
  assert.match(text(20_000), /at any moment until ledger 123,680, about January 1[01].*withdraw now/);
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

test("the list of events tells new keys from a change that calls off another, or that was replaced", async (t) => {
  // They need a page and Vite.
  t.mock.module("./shell.ts", { namedExports: { APPS: {} } });
  t.mock.module("./pulse.ts", { namedExports: { isTestnet: () => true } });
  const { detail, nameOf } = await import("./entries.ts");
  let isAway = true;
  const hub = { operator: async () => { if (isAway) throw new Error("busy"); return { result: { unwrap: () => present } }; } } as never;
  const event = (signers: Buffer[]) => ({ id: "1", name: "signers_changing", tx: "", ledger: 5000, at: new Date(), fields: { signers, threshold: 1, from: 20_000 } });
  const [on, off] = [event([fresh]), event([old])];
  await assert.rejects(markChanges([on, off], 5000, hub, 1), /busy/);
  assert.deepEqual([nameOf(off), detail(on)], ["New keys announced", "A later change took its place"]);
  isAway = false;
  assert.equal(await markChanges([on, off], 5000, hub, 1), true);
  assert.deepEqual([nameOf(off), detail(off), detail(on)], ["Keys kept", "The change is called off", "A later change took its place"]);
  assert.equal(await markChanges([on, off], 5000, hub, 1), false);
  // Those keys may have been accepted since.
  const late = event([old]);
  assert.equal(await markChanges([late], 20_000, hub, 1), false);
  assert.match(detail(late), /from ledger 20000/);
});
