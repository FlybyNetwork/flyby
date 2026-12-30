// Which of an app's regions a page plays in, with gateways that are near, far, dead or silent.

import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pickRegion } from "@flyby/sdk";

/** A gateway and how often it was asked, each time from which connection. */
async function region(t: TestContext, name: string, answer: (response: ServerResponse, nth: number) => unknown) {
  const asked: number[] = [];
  const server = createServer((request, response) => {
    assert.equal(request.url, "/status");
    void answer(response, asked.push(request.socket.remotePort!));
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { name, gateway: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}
const after = (ms: number) => async (response: ServerResponse) => {
  await sleep(ms);
  response.end("{}");
};
const silent = () => {};

test("the region that answers fastest is picked, whatever its first answer took", async (t) => {
  const far = await region(t, "far", after(80));
  const near = await region(t, "near", (response, nth) => after(nth === 1 ? 200 : 5)(response));
  assert.equal(await pickRegion([far, near]), near);
  assert.equal(near.asked.length, 4);
  assert.ok(new Set(near.asked).size < 4, "a connection is used again");
});

test("one that is dead, broken or silent holds nobody up for more than a second", async (t) => {
  const gone = { name: "gone", gateway: "http://127.0.0.1:1" };
  const broken = await region(t, "broken", (response) => response.writeHead(502).end());
  const hung = await region(t, "hung", silent);
  const works = await region(t, "works", after(50));
  const start = performance.now();
  assert.equal(await pickRegion([gone, broken, hung, works]), works);
  assert.ok(performance.now() - start < 1500);
});

test("one that is full or closing, or takes no calls for now, is not picked, however near", async (t) => {
  const full = await region(t, "full", (response) => response.end('{"full":true}'));
  const closing = await region(t, "closing", (response) => response.end('{"closing":true}'));
  const waits = await region(t, "waits", (response) => response.end('{"waits":3600}'));
  const far = await region(t, "far", after(60));
  assert.equal(await pickRegion([full, closing, waits, far]), far);
});

test("on a slow line the first that answers is picked, not the first in the list", async (t) => {
  const far = await region(t, "far", after(1700));
  const near = await region(t, "near", after(1200));
  const start = performance.now();
  assert.equal(await pickRegion([far, near]), near);
  assert.ok(performance.now() - start < 1650);
});

test("the first in the list is picked if none answers", async (t) => {
  const first = await region(t, "first", silent);
  assert.equal(await pickRegion([first, { name: "gone", gateway: "http://127.0.0.1:1" }]), first);
});

test("nobody is asked for one region, nor for one that is wanted", async (t) => {
  const eu = await region(t, "eu", after(0));
  const us = await region(t, "us", after(0));
  assert.equal(await pickRegion([eu]), eu);
  assert.equal(await pickRegion([eu, us], ["us", "eu"]), us);
  assert.equal(await pickRegion([eu, us], ["mars", null, "eu"]), eu);
  assert.deepEqual([eu.asked, us.asked], [[], []]);
});
