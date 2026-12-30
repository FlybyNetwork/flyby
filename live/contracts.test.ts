import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { at, now } from "./contracts.ts";

test("the README's table says that Tapline's XLM board isn't open yet, and no other file may be missing", async (t) => {
  const contract = (url: string) => StrKey.encodeContract(Buffer.alloc(32, url));
  const hub = contract("hub");
  let missing = "";
  t.mock.method(globalThis, "fetch", async (url: string) => (url === missing ? new Response("", { status: 404 }) : Response.json({ hub, home: contract(url.slice(-12) + url) })));
  const tapline = async () => /\| Tapline \| (.*?) \|/.exec(await now())![1]!;
  const both = await tapline();
  assert.match(both, /^\[C.*\]\(.*\), \[C.*\]\(.*\)$/);
  missing = `${at.tapline}/market-xlm.json`;
  assert.equal(await tapline(), `${both.split(", ")[0]}, XLM: not open yet`);
  for (missing of [`${at.tapline}/market.json`, `${at.exchange}/market.json`, `${at.gateway}/status`]) await assert.rejects(now(), { message: `${missing} says 404` });
});
