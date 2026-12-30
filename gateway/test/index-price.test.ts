import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { backed, checked, stellarIndex } from "../src/index-price.ts";
import type { PriceSource } from "../src/prices.ts";
import { reflector } from "../src/reflector.ts";

let stream: ServerResponse | undefined;
let asked = "";
const server = createServer((request, response) => {
  asked = request.url!;
  response.writeHead(200, { "content-type": "text/event-stream" }).write(":connected\n\n");
  stream = response;
});
let api: string;
before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

/** With no trade for thirty seconds it sends the last price it had, unflagged and with its old time. */
const update = (price: string, flags = {}, tradedAgo: number | undefined = 0, sentAgo = 0) => {
  const time = (ago: number) => new Date(Date.now() - sentAgo - ago).toISOString();
  const data = { price, observed_at: Number.isNaN(tradedAgo) ? "" : time(tradedAgo) };
  const all = { data, as_of: time(0), flags: { stale: false, divergence_warning: false, ...flags } };
  return `id: 1\nevent: tip_update\ndata: ${JSON.stringify(all)}\n\n`;
};

async function until(holds: () => boolean) {
  for (let i = 0; !holds(); i++) {
    if (i > 300) throw new Error("That never came");
    await sleep(10);
  }
}

test("Stellar Index's price is used only while it vouches for it and is heard", async (t) => {
  // Long enough that no price below is gone for want of a newer one.
  const source = stellarIndex("crypto:BTC", api, 60_000);
  t.after(source.stop);
  const price = () => source.latest()?.price;
  await until(() => !!stream);
  assert.match(asked, /asset=crypto%3ABTC&quote=fiat%3AUSD/);
  assert.equal(price(), undefined);

  const whole = update("46839.5");
  stream!.write(whole.slice(0, 40));
  await sleep(20);
  stream!.write(whole.slice(40));
  await until(() => price() === 46839.5);

  for (const bad of [
    update("1", { stale: true }),
    update("0"),
    update("1", {}, 104_000),
    update("1", {}, NaN),
    // Fresh when it was sent, which was long ago.
    update("1", {}, 0, 60_000),
    "event: price_withheld\ndata: {}\n\n",
  ]) {
    stream!.write(update("2"));
    await until(() => price() === 2);
    stream!.write(bad);
    await until(() => price() === undefined);
  }

  stream = undefined;
  const quiet = stellarIndex("crypto:BTC", api, 300);
  t.after(quiet.stop);
  await until(() => !!stream);
  stream!.write(update("3"));
  await until(() => quiet.latest()?.price === 3);
  await sleep(350);
  assert.equal(quiet.latest(), undefined);
});

test("a price that Stellar Index warns of can stop another, but not vouch for it", async (t) => {
  stream = undefined;
  const source = stellarIndex("crypto:BTC", api, 60_000);
  t.after(source.stop);
  await until(() => !!stream);
  stream!.write(update("100", { divergence_warning: true }));
  await until(() => !!source.latest());
  const posted = (price: number, oracle?: number) => backed(checked(says(price), source, 0.01), source, says(oracle)).latest()?.price;
  assert.equal(posted(108, 100), undefined);
  assert.equal(posted(100.5, 100), 100.5);
  assert.equal(posted(100.5), undefined);

  stream!.write(update("100"));
  await until(() => posted(100.5) === 100.5);
  assert.equal(posted(108, 100), undefined);
});

test("a stream that only shows it is alive is given up", async (t) => {
  stream = undefined;
  const source = stellarIndex("crypto:BTC", api, 60_000, 300);
  t.after(source.stop);
  await until(() => !!stream);
  let isOver = false;
  stream!.on("close", () => (isOver = true));
  stream!.write(update("3"));
  const pings = setInterval(() => stream!.write(": ping\n\n"), 50);
  t.after(() => clearInterval(pings));
  await until(() => isOver);
});

const says = (price?: number): PriceSource => ({ latest: () => (price ? { price, at: 0 } : undefined), stop: () => {} });

test("a price is held back when the second opinion is too far off, not when there is none", () => {
  const seen = (first?: number, second?: number) => checked(says(first), says(second), 0.01).latest()?.price;
  assert.equal(seen(100, 100.9), 100);
  assert.equal(seen(100, 102), undefined);
  assert.equal(seen(100, 98), undefined);
  assert.equal(seen(100), 100);
  assert.equal(seen(undefined, 100), undefined);
});

test("a price that is held back says for which of its sources", () => {
  const why = (source: PriceSource) => (source.latest(), source.why!());
  const none = { ...says(), why: () => "Too few are heard" };
  assert.match(why(checked(says(100), says(102), 0.01))!, /disagrees/);
  assert.equal(why(checked(none, says(102), 0.01)), "Too few are heard");
  assert.match(why(backed(says(100), says()))!, /No second source/);
  assert.equal(why(backed(none, says(100))), "Too few are heard");
  assert.match(why(backed(checked(says(100), says(102), 0.01), says(102)))!, /disagrees/);
});

test("our own price alone is not believed", () => {
  const seen = (...others: (number | undefined)[]) => backed(says(100), ...others.map(says)).latest()?.price;
  assert.equal(seen(undefined, undefined), undefined);
  assert.equal(seen(99, undefined), 100);
  assert.equal(seen(undefined, 99), 100);
});

test("Reflector's last answer holds through a failure, until it is too old", async (t) => {
  const seconds = (ago: number) => BigInt(Math.floor(Date.now() / 1000) - ago);
  let answer = async () => ({ price: 11_392_143_654_577n, timestamp: seconds(300) });
  let asks = 0;
  const source = reflector("XLM", (symbol) => (asks++, assert.equal(symbol, "XLM"), answer()), 5);
  t.after(source.stop);
  await until(() => source.latest()?.price === 0.11392143654577);

  answer = async () => {
    throw new Error("away");
  };
  let from = asks;
  await until(() => asks > from + 2);
  assert.equal(source.latest()?.price, 0.11392143654577);

  answer = async () => ({ price: 0n, timestamp: seconds(0) });
  from = asks;
  await until(() => asks > from + 2);
  assert.equal(source.latest()?.price, 0.11392143654577);

  answer = async () => ({ price: 11_392_143_654_577n, timestamp: seconds(901) });
  await until(() => !source.latest());
});
