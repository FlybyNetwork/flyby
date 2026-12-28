import assert from "node:assert/strict";
import { once } from "node:events";
import { ClientRequest, createServer as createHttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { post, unhurried } from "../src/post.ts";

test("a question whose connection was closed while at rest is asked once more, and one that is refused is not", async (t) => {
  const sockets: Socket[] = [];
  let asked = 0;
  const engine = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    let first = true;
    socket.on("data", () => {
      asked++;
      // Only the first question of a connection is answered.
      if (!first) return void socket.resetAndDestroy();
      first = false;
      socket.write(`HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\n"${asked} "`);
    });
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    engine.close();
  });
  const url = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
  assert.deepEqual(await post(url, "{}"), { status: 200, text: '"1 "' });
  await sleep(20);
  assert.equal((await post(url, "{}")).text, '"3 "');
  assert.deepEqual([asked, sockets.length], [3, 2]);
  await assert.rejects(post("http://127.0.0.1:1", "{}"), /ECONNREFUSED/);
  await assert.rejects(post(url, "{}", AbortSignal.abort()), /abort/i);
});

test("many questions at once, again and again, need no more connections than there are questions", async (t) => {
  let made = 0;
  const engine = createHttpServer((asked, answer) => void asked.resume().on("end", () => setTimeout(() => answer.end("1"), 5))).listen(0, "127.0.0.1");
  engine.on("connection", () => made++);
  await once(engine, "listening");
  t.after(() => {
    engine.close();
    engine.closeAllConnections();
  });
  const url = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
  for (let i = 0; i < 3; i++) await Promise.all(Array.from({ length: 400 }, () => post(url, "{}")));
  assert.equal(made, 400);
});

test("a question that gets no answer, or half of one, is given up", async (t) => {
  const engine = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (asked) => String(asked).includes("half") && socket.write("HTTP/1.1 200 OK\r\ncontent-length: 40\r\n\r\n{"));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => engine.close());
  const url = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
  for (const body of ["{}", '"half"']) {
    await assert.rejects(post(url, body, undefined, true, 50), body === "{}" ? /does not answer/ : /aborted|does not answer/);
    const left = new AbortController();
    setTimeout(() => left.abort(), 50);
    await assert.rejects(post(url, body, left.signal), /abort/i);
  }
});

test("a question without a limit of its own is not waited for without end", async (t) => {
  const engine = createHttpServer((_, answer) => void answer.end("1")).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => {
    engine.close();
    engine.closeAllConnections();
  });
  const limits = t.mock.method(ClientRequest.prototype, "setTimeout");
  await post(`http://127.0.0.1:${(engine.address() as { port: number }).port}`, "{}");
  assert.equal(limits.mock.calls[0]?.arguments[0], 300_000);
});

test("a call of our own that does not run is asked about ever less often, and one that runs is heard of as soon as before", async () => {
  const asked = new Map<string, number>();
  const ask = unhurried(async (_, request) => {
    const { params } = JSON.parse(String(request!.body));
    asked.set(params.transactionHash, (asked.get(params.transactionHash) ?? 0) + 1);
    return new Response();
  });
  const follow = async (transactionHash: string, ms: number) => {
    const began = performance.now();
    while (performance.now() - began < ms) {
      await ask("http://engine", { body: JSON.stringify({ method: "getTransactionStatus", params: { transactionHash } }) });
      await sleep(5);
    }
    return performance.now() - began;
  };
  const [, quick] = await Promise.all([follow("stuck", 3000), follow("quick", 60)]);
  assert(asked.get("quick")! >= quick / 20, `${asked.get("quick")} times in ${quick} ms`);
  assert(asked.get("stuck")! < 60, `${asked.get("stuck")} times in three seconds`);
  // Whoever gives up is not kept waiting.
  const began = performance.now();
  await ask("http://engine", { body: JSON.stringify({ method: "getTransactionStatus", params: { transactionHash: "stuck" } }), signal: AbortSignal.timeout(20) });
  assert(performance.now() - began < 200);
});
