// The page while no session answers, from its first moment on: a player gets their record back all the same.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { document, Element, page } from "../../pretend.page.ts";
import "../../pretend.ts";
import { buttonsOf } from "../../pretend.buttons.ts";

// Only Vite fills in `import.meta.env`.
registerHooks({ load(url, context, next) {
  const file = next(url, context);
  return url.endsWith("/apps/join.ts") ? { ...file, source: Buffer.from(file.source as Uint8Array).toString().replace("import.meta.env", "({})") } : file;
} });

/** Time runs a hundred times as fast here. The page looks for a new session for ever, which must not keep the test from ending. */
const { setTimeout: wait } = globalThis;
const now = performance.now.bind(performance);
Object.assign(globalThis, { setTimeout: (then: () => void, ms = 0) => wait(then, ms / 100).unref() });
performance.now = () => now() * 100;

const parts = new Map<string, Element>();
const part = (id: string) => {
  if (!parts.has(id)) parts.set(id, Object.assign(new Element(), { id, checkVisibility: () => true }));
  return parts.get(id)!;
};
Object.assign(document, { getElementById: part, querySelector: part, querySelectorAll: () => buttonsOf("dice").map(part) });

const contracts = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: "HUB", operator: 3, home: "HOME", app: "APP" };
globalThis.fetch = async () => Response.json(contracts);
/** What Stellar has of the loan, its newest ledger, and what the page had it do. */
let record: { delegation: bigint; rollback_from?: number } | undefined;
let sequence = 100;
const calls: string[] = [];
/** Whether Stellar takes the next call and it fails there, or its answer is lost. */
let [fails, isLost] = [false, false];
/** What a look at Stellar waits for. */
let slow: Promise<void> | undefined;
let answers = false;
const call = (name: string, then: () => void) => async () => ({
  sign: async () => {},
  send: async () => {
    if (fails) return { get result() { throw new Error("Transaction failed!"); } };
    calls.push(name);
    then();
    if (isLost) throw new TypeError("Failed to fetch");
    return { result: { unwrap() {} } };
  },
});
mock.module("@flyby/sdk", { namedExports: {
  ...sdk,
  openFlyby: async () => {
    if (!answers) throw new Error("fetch failed");
    return { status: contracts, onCrowded() {}, url: "http://127.0.0.1:1" };
  },
  openHub: () => ({ record: async () => { await slow; return { result: record }; } }),
  openRpc: () => ({ getLatestLedger: async () => ({ sequence }) }),
} });
mock.module("@flyby/sdk/bindings/stellar/dice/index.js", { namedExports: { Client: class {
  request_undelegation = call("ask", () => { record!.rollback_from = sequence + 720; });
  rollback = call("take back", () => { record = undefined; });
} } });
mock.module("../../closing.ts", { namedExports: { silent: (_: unknown, down: string) => `${down}. Trying again.`, whenClosing() {}, crowdedOut: () => false, noKey() {} } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });

const [{ Loan }, { waysOut }] = [await import("./loan.ts"), await import("./out.ts")];

const says = () => part("notice").textContent;
const until = async (met: () => boolean, what: string) => {
  for (let i = 0; !met(); i++) {
    assert(i < 300, `${what}: ${says()}`);
    await new Promise((done) => wait(done, 10));
  }
};
const can = (id: string) => part(id).ariaDisabled === "false" && !part(id).hidden;
const press = (id: string) => part(id).dispatchEvent(new Event("click", { cancelable: true }));

test("without a loan there is nothing to press, and the page goes on once the session answers", async () => {
  void import("./main.ts");
  await until(() => /Can't reach the session/.test(says()), "it says so");
  await new Promise((done) => wait(done, 150));
  assert.deepEqual([can("home"), can("back"), says()], [false, false, "Can't reach the session. Trying again."]);
});

test("a record that is lent comes back with Stellar alone", async () => {
  record = { delegation: 7n };
  await until(() => can("home"), "the game can be ended");
  assert.equal(can("back"), false);
  fails = true;
  press("home");
  await until(() => /it failed, so nothing changed/.test(says()) && can("home"), "a failure is told, and can be tried again");
  [fails, isLost] = [false, true];
  press("home");
  await until(() => /still away in about 60 min, a button here/.test(says()), "it says how long");
  assert.deepEqual([calls, can("home"), can("back")], [["ask"], false, false]);
  sequence = 819;
  await until(() => /in about 1 min/.test(says()), "it counts down");
  assert.equal(can("back"), false);
  sequence = 820;
  await until(() => can("back") && /You can take back your record/.test(says()), "it can be taken back");
  press("back");
  await until(() => /Your record is back on Stellar\.$/.test(says()), "it is back");
  assert.deepEqual([calls, record, can("home"), can("back")], [["ask", "take back"], undefined, false, false]);
  assert.equal(page.reloads, 0);
  answers = true;
  await until(() => page.reloads === 1, "the page starts over with the session");
});

test("a look at Stellar that is still on its way puts no button on a page that has its session", async () => {
  let done = () => {};
  slow = new Promise((go) => { done = go; });
  record = { delegation: 8n };
  const loan = new Loan({ network: { ...contracts.network, friendbot: "" }, hub: "HUB" }, "HOME", new Uint8Array(32).fill(1)), out = waysOut(loan);
  out.tell(true);
  assert.equal(await out.end(), false);
  part("home").ariaDisabled = "true";
  done();
  await new Promise((go) => wait(go, 50));
  assert.equal(part("home").ariaDisabled, "true");
});
