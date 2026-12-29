// The line on which a member is asked, without an engine or a Stellar network.

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import type { CouncilReport } from "@flyby/sdk";
import { askCouncil, askedBy, type Claim, hashOf, isCouncil, meetCouncil, reachedBy, said, whatIsAsked } from "../src/council.ts";
import { type Call, keepLine, type Line, openLine } from "../src/line.ts";
import { toText } from "../src/text.ts";

const operator = Keypair.random();
const message = Buffer.from("what is signed");
const claim: Claim = { out: { token: "t", player: new Uint8Array(32) as never, to: "G", total: 1n, amount: 1n } };

async function until(what: string, read: () => unknown, ms = 10_000) {
  for (const end = Date.now() + ms; !(await read()); await sleep(10)) if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
}

/** A gateway that can be started again, at the same address. */
async function gateway(t: TestContext, keys: string[], file?: string) {
  const at = { line: openLine(file), keys, calls: 0, isAway: false };
  const server = createServer(async (request, response) => {
    at.calls++;
    if (at.isAway) return void response.writeHead(502).end();
    const left = new AbortController();
    response.once("close", () => left.abort());
    const answer = await at.line.take(await said(new Response(request as never), 1_000_000) as Call, at.keys, left.signal);
    response.writeHead(answer ? 200 : 403).end(JSON.stringify(answer ?? {}));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return Object.assign(at, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
}

function member(t: TestContext, session: string, more: { signer?: Keypair; report?: Partial<CouncilReport>; answer?: () => Promise<Buffer | string> } = {}) {
  const signer = more.signer ?? Keypair.random();
  const stop = new AbortController();
  const heard: string[] = [];
  const its = { block: 7, asked: 0 };
  t.after(() => stop.abort());
  const done = keepLine({
    session, signer, signal: stop.signal, tell: (how) => heard.at(-1) !== how && heard.push(how),
    report: () => ({ state: "watching", signs: true, time: Date.now(), ...its, ...more.report }),
    answer: async (header, body) => {
      its.asked++;
      if (await whatIsAsked(header, operator.rawPublicKey(), signer.publicKey()) !== hashOf(body)) throw new Error("Only the operator may ask");
      const answer = more.answer ? await more.answer() : Buffer.from(signer.sign(message));
      return Buffer.from(answer as Buffer).toString("base64");
    },
  });
  return { signer, key: signer.publicKey(), heard, its, stop: () => (stop.abort(), done) };
}
const on = (line: Line, ...members: { key: string }[]) => until("the members", () => members.every(({ key }) => line.isOn(key)));
const ask = (line: Line, threshold: number, ...members: { key: string }[]) =>
  askCouncil({ threshold, members: members.map(({ key }) => ({ key })) }, operator, claim, message, undefined, line);

test("a member whose address is dead is asked on its line, which is what counts it as at work", async (t) => {
  const at = await gateway(t, []);
  const one = member(t, at.url);
  at.keys = [one.key];
  await on(at.line, one);
  const council = { threshold: 2, members: [{ key: one.key, url: "http://127.0.0.1:9/" }] };
  assert.deepEqual((await askCouncil(council, operator, claim, message, undefined, at.line)).map((s) => s.signer), [1]);
  assert.equal(await reachedBy(council, at.line), 7);
  await one.stop();
  await until("it to be away", () => !at.line.isOn(one.key), 15_000);
  await assert.rejects(askCouncil(council, operator, claim, message, undefined, at.line), /Only 1 of 2 signatures; http:\/\/127\.0\.0\.1:9\/: /);
});

test("members without an address are asked on the line they opened, one off, one refusing and one slow", async (t) => {
  const at = await gateway(t, []);
  const [one, two] = [member(t, at.url), member(t, at.url)];
  const refusing = member(t, at.url, { answer: async () => { throw new Error("Our engine says something else of commit 1 of 4"); } });
  const slow = member(t, at.url, { answer: () => new Promise(() => {}) });
  const off = Keypair.random();
  const nobody = { key: off.publicKey() };
  at.keys = [one, two, refusing, slow, nobody].map(({ key }) => key);
  await on(at.line, one, two, refusing, slow);
  const start = Date.now();
  assert.deepEqual((await ask(at.line, 3, nobody, one, refusing, slow, two)).map((s) => s.signer), [2, 5]);
  assert(Date.now() - start < 2000, "it waited for the slow one");
  await assert.rejects(ask(at.line, 4, one, two, refusing, nobody), new RegExp(`Only 3 of 4 signatures; .*${off.publicKey()}: is away.*says something else of commit 1`));
  // Nobody else than the operator is answered.
  await assert.rejects(askCouncil({ threshold: 2, members: [{ key: one.key }] }, Keypair.random(), claim, message, undefined, at.line), /Only the operator may ask/);
  assert.equal(await reachedBy({ threshold: 3, members: [one, two, nobody] }, at.line), 7);
  assert.equal(await reachedBy({ threshold: 3, members: [one, nobody] }, at.line), undefined);
});

test("a signature comes at once, and one by somebody else than the operator goes first", async (t) => {
  const at = await gateway(t, []);
  const ours = [member(t, at.url, { report: { ours: true } }), member(t, at.url, { report: { ours: true } })];
  const theirs = member(t, at.url, { answer: async () => { await sleep(100); return Buffer.from(theirs.signer.sign(message)); } });
  at.keys = [...ours, theirs].map(({ key }) => key);
  await on(at.line, ...ours, theirs);
  const start = Date.now();
  assert.deepEqual((await ask(at.line, 3, ...ours, theirs)).map((s) => s.signer), [1, 3]);
  assert(Date.now() - start < 450, `it took ${Date.now() - start} ms`);
  await theirs.stop();
  assert.deepEqual((await ask(at.line, 3, ...ours, theirs).catch(() => ask(at.line, 3, ...ours))).map((s) => s.signer), [1, 2]);
});

test("a member finds a gateway that started again, or was away, and one that joins later", async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "line-")), "members.json");
  const at = await gateway(t, [], file);
  const one = member(t, at.url, { report: { name: "Attic", by: "Ada" } });
  await until("the refusal", () => one.heard.includes("unknown"));
  at.keys = [one.key];
  await on(at.line, one);
  await until("the word of it", () => one.heard.at(-1) === "on");
  at.line.keep();
  at.line = openLine(file);
  // It says who it was, and that it is not there yet.
  const [shown] = at.line.shown([one.key]);
  assert.equal(shown!.on, false);
  assert.equal(JSON.parse(shown!.said!).name, "Attic");
  await on(at.line, one);
  assert.equal((await ask(at.line, 2, one)).length, 1);
  at.isAway = true;
  await until("the word of it", () => one.heard.at(-1) === "away");
  at.isAway = false;
  await until("the word of it", () => one.heard.at(-1) === "on");
  assert.equal((await ask(at.line, 2, one)).length, 1);
});

test("what a member said is worth nothing a second time, or from another key", async () => {
  const [line, signer, other] = [openLine(), Keypair.random(), Keypair.random()];
  const { signal } = new AbortController();
  const call = (start: string, n: number, by = signer, more = {}): Call => {
    const text = JSON.stringify({ state: "watching", block: 7, signs: true, time: 1, start, n, ...more });
    return { said: text, by: askedBy(by, text), have: [], answers: [] };
  };
  const keys = [signer.publicKey()];
  assert.equal(await line.take(call("", 1, other), keys, signal), undefined);
  const { start } = (await line.take(call("", 1), keys, signal))!;
  assert(!line.isOn(keys[0]!));
  const first = call(start, 1);
  assert.deepEqual(await line.take(first, keys, signal), { start, ask: [] });
  assert.deepEqual(await line.take(first, keys, signal), { start, n: 1 });
  const changed = { ...call(start, 2), said: first.said.replace('"block":7', '"block":9') };
  assert.equal(await line.take(changed, keys, signal), undefined);
  // What a page could not show is turned away, though its own key signed it.
  for (const more of [{ block: undefined }, { name: "x".repeat(61) }, { state: "fine" }, { why: 5 }]) assert.equal(await line.take(call(start, 3, signer, more), keys, signal), undefined);
  for (const odd of [{}, { ...call(start, 3), have: 1 }, { ...call(start, 3), said: 5 }]) assert.equal(await line.take(odd as never, keys, signal), undefined);
  assert.equal(line.report(keys[0]!)!.block, 7);
});

test("nothing that a gateway asks can end a member", async (t) => {
  const asks = [[{}], [null], [{ header: "x" }], [{ header: 1, body: {} }], "all of it", { length: 2 }, Array(1000).fill({ header: "x", body: "y" })];
  let calls = 0;
  const server = createServer((request, response) => void request.resume().on("end", () => response.end(JSON.stringify({ start: "x", ask: asks[calls++] ?? [] })))).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const failed: unknown[] = [];
  const note = (e: unknown) => void failed.push(e);
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  const one = member(t, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  await until("the calls after all of them", () => calls > asks.length + 2, 20_000);
  assert.deepEqual(failed, []);
  assert.equal(one.its.asked, 1);
  await one.stop();
});

test("a gateway starts though what its members said last is damaged", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-line-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "members.json");
  for (const text of ["", "{", "null", '{"G":null}', '{"G":{"said":"{}","by":"x","at":1}}']) {
    writeFileSync(file, text);
    assert.equal(openLine(file).last("G"), undefined, text);
  }
});

test("a council is named by keys or addresses", async () => {
  const [a, b] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  const council = await meetCouncil([a, b], 3);
  assert.deepEqual(council, { threshold: 3, members: [{ key: a }, { key: b }] });
  assert(isCouncil(council, { urls: [a, b], threshold: 3 }));
  assert(!isCouncil(council, { urls: [b, a], threshold: 3 }));
  await assert.rejects(meetCouncil([a, a], 3), /the same key/);
  assert(toText(council).length);
});
