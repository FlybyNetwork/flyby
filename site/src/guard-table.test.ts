import assert from "node:assert/strict";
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
Object.assign(globalThis, {
  document: { hidden: false, getElementById: part, createElement: () => new Part(), addEventListener: (_: string, heard: () => void) => (isShownAgain = heard) },
  setInterval() {},
  fetch: async () => Response.json({ guard: "GUARD", worth: "TX" }),
});
mock.timers.enable({ apis: ["setTimeout"] });

/** What was asked of the guard, each to be answered by the test. */
const asks: { asset: string; answer: (result: () => object) => void; fail: () => void }[] = [];
class Guard {
  look = ({ asset }: { asset: string }) => new Promise((done, failed) => {
    asks.push({ asset, answer: (result) => done({ get result() { return result(); } }), fail: () => failed(new Error("Nobody answers")) });
  });
}
mock.module("@flyby/sdk", { namedExports: { ...sdk } });
mock.module("@flyby/sdk/bindings/stellar/guard/index.js", { namedExports: { Client: Guard } });
mock.module(new URL("./pulse.ts", import.meta.url).href, { namedExports: { soon: (answer: Promise<unknown>) => answer } });
const { askGuard } = await import("./guard-table.ts");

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
