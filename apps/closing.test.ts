import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { silent, stateNow, whenClosing } from "./closing.ts";

test("a session that turns this network away, or never answers, is told apart from one that rests", { timeout: 10_000 }, async (t) => {
  let answer: [status: number, body: string] | undefined = [200, '{"resting":true}'];
  const server = createServer((_, res) => void (answer && res.writeHead(answer[0]).end(answer[1]))).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const says = () => stateNow(url).then(({ resting }) => resting === true).catch((e) => silent(e, "Down"));
  assert.equal(await says(), true);
  answer = [200, "{}"];
  assert.equal(await says(), false);
  answer = [429, "Too many calls"];
  assert.equal(await says(), "Too many calls from your network. Trying again.");
  answer = [502, "The session did not answer"];
  assert.equal(await says(), "Down. Trying again.");
  answer = undefined;
  assert.equal(await says(), "Down. Trying again.");
});

test("a session that takes the question and never answers it is given up on", (t) => {
  const asked = t.mock.method(globalThis, "fetch", () => new Promise(() => {}));
  const limit = t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  Object.assign(globalThis, { addEventListener() {} });
  whenClosing({ url: "", onCrowded: () => () => {} });
  assert.deepEqual([limit.mock.calls[0]?.arguments, (asked.mock.calls[0]!.arguments as unknown as [string, RequestInit])[1].signal], [[10_000], limit.mock.calls[0]?.result]);
});

test("a session that stops answering is said on top of the page until it is back, and one lost answer is not", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let bar: { textContent: string } | undefined;
  let status: object | undefined = {};
  let offline = () => {};
  Object.assign(globalThis, {
    addEventListener: (_: "offline", heard: typeof offline) => (offline = heard),
    document: {
      createElement: () => ({ textContent: "", style: {}, setAttribute() {}, remove() { bar = undefined; } }),
      body: { prepend: (made: typeof bar) => (bar = made) },
    },
  });
  let isTurnedAway = false;
  const fetches = mock.method(globalThis, "fetch", async () => {
    if (isTurnedAway) return new Response("Too many calls", { status: 429 });
    if (!status) throw new TypeError("Failed to fetch");
    return Response.json(status);
  });
  const after = async (ms: number) => {
    mock.timers.tick(ms);
    await new Promise(setImmediate);
    return bar?.textContent;
  };
  const heard: boolean[] = [];
  let crowded = (_: boolean, _full?: "network" | "session") => {};
  whenClosing({ url: "", onCrowded: (told) => (crowded = told, () => {}) }, (isOpen) => heard.push(isOpen));
  assert.equal(await after(0), undefined);
  status = undefined;
  assert.equal(await after(60_000), undefined);
  assert.match((await after(5000))!, /isn't answering/);
  status = {};
  assert.equal(await after(5000), undefined);
  status = { closing: true };
  assert.match((await after(60_000))!, /takes no more deposits.*can't be paid out later/);
  status = { full: true };
  await after(60_000);
  assert.deepEqual(heard, [true, true, false, false], "no answer says nothing");
  // It looks again as soon as that is over.
  status = { waits: 20 };
  assert.match((await after(60_000))!, /clock.*set back.*only lets money out/);
  assert.equal(heard.at(-1), false);
  status = {};
  assert.equal(await after(21_000), undefined);
  // One who goes offline is told in seconds, and it is still looked at once each time.
  status = {};
  assert.equal(await after(60_000), undefined);
  status = undefined;
  offline();
  assert.equal(await after(0), undefined);
  const asked = fetches.mock.callCount();
  assert.match((await after(5000))!, /isn't answering/);
  status = {};
  assert.equal(await after(5000), undefined);
  await after(55_000);
  assert.equal(fetches.mock.callCount(), asked + 2);
  // The stream of events is refused, while the session answers.
  crowded(true);
  assert.equal(bar?.textContent, "Too many calls from your network. Trying again.");
  await after(60_000);
  assert.equal(bar?.textContent, "Too many calls from your network. Trying again.");
  crowded(true, "session");
  assert.match(bar!.textContent!, /^Too many pages are open on this session/);
  crowded(true, "network");
  // It says why the page stands still also beside another word, and only once.
  status = { full: true };
  assert.match((await after(60_000))!, /nearly full.*Too many calls from your network\. Trying again\.$/);
  isTurnedAway = true;
  await after(60_000);
  assert.equal(await after(5000), "Too many calls from your network. Trying again.");
  isTurnedAway = false;
  status = {};
  await after(5000);
  crowded(false);
  assert.equal(bar, undefined);
  isTurnedAway = true;
  await after(60_000);
  assert.equal(await after(5000), "Too many calls from your network. Trying again.", "it answers, if only to turn this network away");
  isTurnedAway = false;
  assert.equal(await after(5000), undefined);
  // Its events come again, so the page works, and the next look would be seconds away.
  crowded(true);
  isTurnedAway = true;
  await after(60_000);
  assert.equal(await after(5000), "Too many calls from your network. Trying again.");
  isTurnedAway = false;
  crowded(false);
  assert.equal(await after(0), undefined);
});

test("a session that takes the question and never answers is said too", async (t) => {
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("too late", "TimeoutError")));
  t.mock.method(globalThis, "fetch", (_: string, { signal }: RequestInit = {}) => new Promise((_, no) => signal?.aborted && no(signal.reason)));
  let bar: { textContent: string } | undefined;
  Object.assign(document, { body: { prepend: (made: typeof bar) => (bar = made) } });
  whenClosing({ url: "", onCrowded: () => () => {} });
  await new Promise(setImmediate);
  mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.match(bar!.textContent, /isn't answering/);
});
