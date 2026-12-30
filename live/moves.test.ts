import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { lives, moves } from "./moves.ts";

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

test("a program that did its jobs a moment ago passes, and one that fails, never started or has no such file does not", async (t) => {
  let at: number | undefined = Date.now() - 50_000, starts: boolean | undefined, breaks: "gone" | "itself" | undefined;
  const server = createServer((req, res) => void (breaks ? breaks === "gone" ? req.socket.destroy() : res.end("<!doctype html>") : req.url === "/alive.json" && at !== undefined ? res.end(JSON.stringify({ at, starts })) : res.writeHead(404).end())).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await lives("The house", url);
  at = Date.now() - 70_000;
  await assert.rejects(lives("The house", url, undefined, 10), /^Error: The house: the last time that all its jobs went well was 20/);
  setTimeout(() => { at = Date.now(); }, 50);
  await lives("The house", url, undefined, 500);
  at = Date.now() + 86_400_000;
  await assert.rejects(lives("The house", url, undefined, 10), /is later than now, so a clock is or was wrong/);
  at = 0;
  await assert.rejects(lives("The house", url, undefined, 10), /before its start/);
  // It only just started, and did nothing yet.
  [at, starts] = [Date.now(), true];
  await assert.rejects(lives("The house", url, undefined, 10), /no job of it went well since its start/);
  [at, starts] = [Date.now(), undefined];
  // The page is being put up.
  for (const how of ["gone", "itself"] as const) {
    breaks = how;
    setTimeout(() => { breaks = undefined; }, 50);
    await lives("The house", url, undefined, 500);
  }
  breaks = "gone";
  await assert.rejects(lives("The house", url, undefined, 10), /The house: \S+alive\.json gives no answer that says so/);
  breaks = undefined;
  at = undefined;
  await assert.rejects(lives("The house", url, undefined, 10), /alive\.json answers 404/);
});
