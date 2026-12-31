import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { at, now } from "./contracts.ts";

test("the README's table says that Tapline's XLM board isn't open yet, and no other file may be missing", async (t) => {
  const contract = (url: string) => StrKey.encodeContract(Buffer.alloc(32, url));
  const hub = contract("hub");
  let missing = "", nothing = () => new Response("", { status: 404 });
  t.mock.method(globalThis, "fetch", async (url: string) => (url === missing ? nothing() : Response.json({ hub, operator: 1, home: contract(url.slice(-12) + url) })));
  const tapline = async () => /\| Tapline \| (.*?) \|/.exec(await now())![1]!;
  const both = await tapline();
  assert.match(both, /^\[C.*\]\(.*\), \[C.*\]\(.*\)$/);
  missing = `${at.tapline}/market-xlm.json`;
  assert.equal(await tapline(), `${both.split(", ")[0]}, XLM: not open yet`);
  for (missing of [`${at.tapline}/market.json`, `${at.exchange}/market.json`, `${at.gateway}/status`]) await assert.rejects(now(), { message: `${missing} says 404` });
  nothing = () => new Response("null");
  for (missing of [`${at.tapline}/market.json`, `${at.dice}/app.json`, `${at.flyby}/counter.json`]) await assert.rejects(now(), { message: `${missing} says null` });
});

test("the README's table takes no app that is still on another session", async (t) => {
  const contract = (url: string) => StrKey.encodeContract(Buffer.alloc(32, url));
  let other = {};
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json({ hub: contract("hub"), operator: 2, home: contract(url.slice(-12) + url), ...(url === `${at.dice}/app.json` && other) }));
  await now();
  for (other of [{ operator: 1 }, { hub: contract("old") }]) await assert.rejects(now(), { message: new RegExp(`^${at.dice}/app.json is on another session`) });
});
