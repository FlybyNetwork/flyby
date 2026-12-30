import assert from "node:assert/strict";
import { test } from "node:test";
import { isFailed, isTorn, VIEW_MS, VIEW_TRIES, whole } from "../src/whole.ts";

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
  assert.equal(await whole(async () => (++tries > 50 ? "read" : Promise.reject(new Error(tries % 2 ? "retry the view" : "kSyscallErrorCodeInvalidSyscallInput (RPC -32602)")))), "read");
  tries = 0;
  await assert.rejects(whole(async () => (tries++, Promise.reject(new Error("no such contract")))), /no such contract/);
  assert.equal(tries, 1);
});

test("a read at which the engine fails has five seconds, however slowly it fails, and one that blocks break off has its tries", async (t) => {
  let [now, tries] = [0, 0];
  t.mock.method(performance, "now", () => now);
  const lasts = async (message: string) => {
    tries = 0;
    await assert.rejects(whole(async () => (tries++, (now += 1200), Promise.reject(new Error(message)))), new RegExp(message));
    const thrown = tries;
    tries = 0;
    const said = JSON.stringify({ error: { message } });
    assert.equal(await whole(async () => (tries++, (now += 1200), said), isTorn, isFailed), said);
    return [thrown, tries];
  };
  assert.deepEqual(await lasts("simulation batch failed"), [5, 5]);
  assert.deepEqual(await lasts("retry the view"), [VIEW_TRIES, VIEW_TRIES]);
});

test("an answer is broken off if the engine's error says so, whatever its caller wrote", async () => {
  const answer = (more: object, id: unknown = 1) => JSON.stringify({ jsonrpc: "2.0", id, ...more });
  assert(isTorn(answer({ error: { code: -32602, message: "invalid params: simulation refused: SyscallErrorCode::kSyscallErrorCodeInvalidSyscallInput", data: { kind: "invalidParams" } } })));
  assert(isTorn(answer({ error: { code: -32050, message: "backend unavailable: hogd-dev ViewGateway: blocks committed during the view and its retry; retry the view", data: { kind: "backendUnavailable" } } })));
  assert(isTorn(answer({ error: { code: -32602, message: "invalid params: simulation batch exceeds backend limits", data: { kind: "invalidParams" } } })));
  const failed = { error: { code: -32050, message: "backend unavailable: simulation batch failed", data: { kind: "backendUnavailable" } } };
  assert(isTorn(answer(failed)) && isFailed(answer(failed)));
  assert(!isFailed(answer({ error: { code: -32050, message: "retry the view" } })));
  assert(!isFailed(answer({ error: { code: -32602, message: "no such contract" } }, "simulation batch failed")));
  assert(!isFailed(answer({ error: { code: -32602, message: "invalid params: simulation batch exceeds backend limits" } }, "simulation batch failed")));
  assert(!isTorn(answer({ result: "read" }, "retry the view")));
  assert(!isTorn(answer({ error: { code: -32602, message: "no such contract" } }, "retry the view")));
  // The engine repeats what it doesn't know.
  for (const words of ["retry the view", "simulation refused: SyscallErrorCode::kSyscallErrorCodeInvalidSyscallInput"])
    for (const data of [`unknown field \`${words}\`, expected one of \`address\``, `invalid type: string "${words}", expected a named object`])
      assert(!isTorn(answer({ error: { code: -32602, message: "Invalid params", data } })), data);
  let tries = 0;
  assert.equal(await whole(async () => ++tries, (answer) => answer < 4), 4);
});
