// What the gateway hears from an engine that tells of its blocks, and from one that does not.

import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startNews } from "../src/news.ts";

/** An engine that holds each question for the next block until the test makes one. */
async function engine(t: TestContext, knows = true) {
  const asked: { after?: string; waitMs?: number }[] = [];
  const held: ServerResponse[] = [];
  const say = (response: ServerResponse, value: object) => response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...value }));
  let height = 7;
  const server = createServer(async (request, response) => {
    const { method, params } = JSON.parse(await text(request));
    assert.equal(method, "flyby_next");
    asked.push(params);
    if (!knows) return say(response, { error: { code: -32601, message: "Method not found" } });
    if (params.after === undefined) return say(response, { result: { blockHeight: String(height), transactions: [], receipts: [] } });
    held.push(response);
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const errors: unknown[] = [];
  const news = startNews(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, (e) => errors.push(e));
  t.after(async () => {
    await news.stop();
    server.closeAllConnections();
    server.close();
  });
  const until = async (is: () => unknown) => {
    for (let i = 0; !is(); i++) {
      assert(i < 400, "it never came");
      await sleep(5);
    }
  };
  return {
    news,
    asked,
    errors,
    held,
    until,
    async block(...transactions: string[]) {
      await until(() => held.length);
      say(held.shift()!, { result: { blockHeight: String(++height), transactions, receipts: transactions.map((hash) => (hash === "large" ? null : { of: hash })) } });
    },
  };
}

test("a receipt is there for who waits for it and for who asks a moment later", async (t) => {
  const { news, block, asked, until } = await engine(t);
  await until(news.isOn);
  const early = news.receipt("a", 2000);
  const other = news.receipt("a", 2000);
  await block("a", "b");
  assert.deepEqual([await early, await other, await news.receipt("b", 0)], [{ of: "a" }, { of: "a" }, { of: "b" }]);
  assert.equal(news.height(), 8n);
  await until(() => asked.length === 3);
  assert.deepEqual(asked.map(({ after }) => after), [undefined, "7", "8"]);
  const start = performance.now();
  assert.equal(await news.receipt("c", 50), undefined);
  assert(performance.now() - start < 500);
});

test("who waits for a block goes on at the next one, at once if there is one, and when woken", async (t) => {
  const { news, block, until } = await engine(t);
  await until(news.isOn);
  await news.after(6n, 60_000);
  let went = false;
  const next = news.after(7n, 60_000).then(() => (went = true));
  await sleep(30);
  assert.equal(went, false);
  await block();
  await next;
  const woken = news.after(8n, 60_000);
  news.wake();
  await woken;
  await news.after(8n, 20);
});

test("an engine that tells of nothing is asked once", async (t) => {
  const { news, asked, errors } = await engine(t, false);
  await sleep(100);
  assert.deepEqual([news.isOn(), asked.length, errors], [false, 1, []]);
});

test("an engine that hangs up is heard of again, and meanwhile the gateway asks by itself", async (t) => {
  const { news, held, until, errors, block } = await engine(t);
  await until(() => held.length);
  const began = performance.now();
  const waits = news.after(7n, 60_000);
  held.shift()!.destroy();
  await waits;
  assert(performance.now() - began < 5000);
  await until(() => !news.isOn());
  await until(news.isOn);
  assert.equal(errors.length, 1);
  const receipt = news.receipt("a", 5000);
  await block("a");
  assert.deepEqual(await receipt, { of: "a" });
});

test("who waits for a receipt that is too large to be told asks for it at once", async (t) => {
  const { news, block, until } = await engine(t);
  await until(news.isOn);
  const large = news.receipt("large", 60_000);
  await block("a", "large");
  assert.equal(await large, null);
  assert.deepEqual(await news.receipt("a", 0), { of: "a" });
  assert.equal(await news.receipt("large", 20), undefined);
});

test("an engine that tells of its blocks no more is no longer said to", async (t) => {
  const { news, held, until } = await engine(t);
  await until(() => news.isOn() && held.length);
  held.shift()!.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
  await until(() => !news.isOn());
});
