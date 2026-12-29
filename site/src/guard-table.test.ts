import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import * as sdk from "@flyby/sdk";

/** As much of an element as the table asks of one. */
class Part {
  textContent = "";
  href = "";
  hidden = false;
  children: Part[] = [];
  parts = new Map<string, Part>();
  querySelector(of: string) { return this.parts.get(of) ?? this.parts.set(of, new Part()).get(of)!; }
  appendChild(child: Part) { return this.children.push(child), child; }
  append(...children: Part[]) { this.children.push(...children); }
  replaceChildren(...children: Part[]) { this.children = children; }
}
const page = new Part();
const part = (id: string) => page.querySelector(id);
let isShownAgain = () => {};
let found = async () => Response.json({ guard: "GUARD", worth: "TX" });
Object.assign(globalThis, {
  document: { hidden: false, getElementById: part, createElement: () => new Part(), addEventListener: (_: string, heard: () => void) => (isShownAgain = heard) },
  matchMedia: () => new EventTarget(),
  setInterval() {},
  fetch: () => found(),
});
/** Half a minute into a minute. */
const NOW = 1_800_000_030;
mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW * 1000 });

/** What was asked of the guard, each to be answered by the test. */
const asks: { asset: string; answer: (result: () => object) => void; fail: () => void }[] = [];
class Guard {
  look = ({ asset }: { asset: string }) => new Promise((done, failed) => {
    asks.push({ asset, answer: (result) => done({ get result() { return result(); } }), fail: () => failed(new Error("Nobody answers")) });
  });
}
mock.module("@flyby/sdk", { namedExports: { ...sdk } });
mock.module("@flyby/sdk/bindings/stellar/guard/index.js", { namedExports: { Client: Guard } });
// The page's own limit on an answer counts here. Only Vite fills in `import.meta.env`.
registerHooks({ load(url, context, next) {
  const file = next(url, context);
  return url.endsWith("/src/pulse.ts") ? { ...file, source: Buffer.from(file.source as Uint8Array).toString().replace("import.meta.env", "({})") } : file;
} });
const PRICE = 6512345678904n;
const { askGuard, tell } = await import("./guard-table.ts");

const says = (dollars: number) => () => {
  const price = BigInt(dollars) * 10n ** 14n;
  const answers = ["Flyby", "Reflector", "RedStone", "Chainlink"].map((tag) => ({ source: { kind: { tag }, address: tag }, last: { price, timestamp: 1n }, state: { tag: "Counted" } }));
  return { median: price, answers };
};
const shown = () => (part("guard-table").hidden ? part("guard-note").textContent : ["tfoot th", "tfoot td"].map((of) => part("guard-table").querySelector(of).textContent).join(" "));
/** Lets the guard be asked again, and returns that question. */
const again = async () => {
  isShownAgain();
  await settled();
  return asks.pop()!;
};

test("an answer that comes after another feed was picked is not shown", async () => {
  void askGuard("BTC", "USD");
  await settled();
  void askGuard("XLM", "USD");
  await settled();
  const [bitcoin, lumen] = asks.splice(0);
  assert.deepEqual([bitcoin!.asset, lumen!.asset], ["BTC", "XLM"]);
  bitcoin!.answer(says(50_000));
  await settled();
  assert.equal(shown(), "Asking the guard");
  lumen!.answer(says(2));
  await settled();
  assert.equal(shown(), "XLM price $2.00000");
  assert.equal(part("guard-table").querySelector("caption").textContent, "XLM/USD");
  // Nor does the first feed go on being asked for.
  assert.equal((await again()).asset, "XLM");
  assert.equal(asks.length, 0);
});

test("a call that fails in the guard is not told as one that Stellar did not answer", async () => {
  void askGuard("BTC", "USD");
  await settled();
  asks.pop()!.answer(() => { throw new Error("Budget, ExceededLimit"); });
  await settled();
  assert.match(shown(), /^The guard's call failed/);
  (await again()).fail();
  await settled();
  assert.match(shown(), /^Stellar isn't answering/);
  (await again()).answer(says(50_000));
  await settled();
  assert.equal(shown(), "BTC price $50,000.00");
});

test("ours has the second of the same price on Stellar, whatever its digits", async () => {
  // As fractions, with 8 decimals and with 14, these two are not the same number.
  const last = PRICE * 10n ** 6n;
  assert.notEqual(Number(last) / 1e14, Number(PRICE) / 1e8);
  const ours = { source: { kind: { tag: "Flyby" }, address: "Flyby" }, last: { price: last, timestamp: BigInt(NOW - 30) }, state: { tag: "Counted" } };
  const from = () => part("guard-table").querySelector("tbody").children[0]!.children[2]!.textContent;
  tell({ price: last + 1n, seconds: NOW - 2 });
  (await again()).answer(() => ({ median: last, answers: [ours] }));
  await settled();
  assert.equal(from(), "30 seconds ago");
  tell({ price: last, seconds: NOW - 2 });
  (await again()).answer(() => ({ median: last, answers: [ours] }));
  await settled();
  assert.equal(from(), "2 seconds ago");
});

test("a call that is never answered ends after ten seconds, and the next one is shown", async () => {
  await again();
  mock.timers.tick(9900);
  await settled();
  assert.doesNotMatch(shown(), /isn't answering/);
  mock.timers.tick(100);
  await settled();
  assert.match(shown(), /^Stellar isn't answering/);
  // Nor is the guard's address answered, and the known one goes on.
  found = () => new Promise(() => {});
  isShownAgain();
  await settled();
  assert.equal(asks.length, 0);
  mock.timers.tick(10_000);
  await settled();
  asks.pop()!.answer(says(50_000));
  await settled();
  assert.equal(shown(), "BTC price $50,000.00");
});
