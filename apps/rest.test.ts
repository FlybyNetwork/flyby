import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { watchRest } from "./rest.ts";

test("a program sleeps only when the session says it rests, and says when something is open", async (t) => {
  let answer: string | undefined = '{"resting":true}';
  let asked = "";
  const server = createServer((req, res) => {
    asked = req.url!;
    if (answer === undefined) req.destroy();
    else res.end(answer);
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => server.close());
  let open = false;
  const rest = watchRest(`http://127.0.0.1:${(server.address() as { port: number }).port}`, () => open);
  t.after(rest.stop);
  assert.equal(rest.rests(), false);
  await sleep(700);
  assert.deepEqual([rest.rests(), asked], [true, "/status"]);
  open = true;
  await sleep(700);
  assert.equal(asked, "/status?open");
  answer = "{}";
  await sleep(700);
  assert.equal(rest.rests(), false);
  answer = '{"resting":true}';
  await sleep(700);
  assert.equal(rest.rests(), true);
  answer = '{"feeds":[{"name":"XLM/USD","unsettled":true},{"name":"BTC/USD"}]}';
  await sleep(700);
  assert.deepEqual([rest.isUnsettled("XLM/USD"), rest.isUnsettled("BTC/USD")], [true, false]);
  answer = '{"resting":true}';
  await sleep(700);
  // One that cannot be asked is not known to rest.
  answer = undefined;
  await sleep(700);
  assert.deepEqual([rest.rests(), rest.isUnsettled("XLM/USD")], [false, false]);
});
