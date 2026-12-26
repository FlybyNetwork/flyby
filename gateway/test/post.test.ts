import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { post } from "../src/post.ts";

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
