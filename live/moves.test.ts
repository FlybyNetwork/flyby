import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { moves } from "./moves.ts";

test("a healthy session at rest passes, as the check wakes its programs, and one whose programs are gone does not", async (t) => {
  let runs = true;
  const answer = (url: URL, res: ServerResponse) => {
    if (url.pathname === "/market.json") return res.end('{"app":"abc"}');
    res.write(": ready 1\n\n");
    if (runs && !url.searchParams.has("background")) res.write('data: [{"contract":"abc"}]\n\n');
  };
  const server = createServer((req, res) => void answer(new URL(req.url!, "http://a"), res)).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => (server.closeAllConnections(), server.close()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await moves(url, "The keeper", url, undefined, 1000);
  runs = false;
  await assert.rejects(moves(url, "The keeper", url, undefined, 1000), /The keeper has done nothing for 1 seconds/);
  await assert.rejects(moves(url, "The keeper", url, undefined, 1000, async (app) => `${app} waits`), /^Error: The keeper: abc waits$/);
  for (const unknown of [async () => undefined, async () => Promise.reject(new Error("offline"))]) {
    await assert.rejects(moves(url, "The keeper", url, undefined, 1000, unknown), /has done nothing/);
  }
});
