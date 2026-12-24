import assert from "node:assert/strict";
import { test } from "node:test";
import { gas, run, type Wallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { address } from "../../pretend.ts";
import { buttons } from "../../buttons.ts";

/** Presses a button, and gives what the page says then. */
async function press(work: () => Promise<void>) {
  const notice = { textContent: "" };
  let click = async (_: object) => {};
  const button = { addEventListener: (_: string, pressed: typeof click) => (click = pressed) };
  Object.assign(globalThis, {
    document: { getElementById: (id: string) => (id === "notice" ? notice : button), querySelectorAll: () => [] },
  });
  buttons(() => [], () => {}).on("stake", "", work);
  await click({ preventDefault() {} });
  return notice.textContent;
}

async function call(answer: () => Promise<unknown>) {
  const { push } = FlybyFeed.v0_1;
  await run({ executeAndWait: answer } as unknown as Wallet, push.invocation(address(1), gas(), { price: 1n, seen: 0n, until: 0n }), push);
}

test("a call that nobody answered is not said to have failed, as it may have landed", async () => {
  for (const why of [new TypeError("Failed to fetch"), new Error("Timed out waiting for the receipt")]) {
    assert.match(await press(() => call(() => Promise.reject(why))), /^No answer/);
  }
  assert.equal(await press(() => call(async () => ({}))), "");
  const own = await press(async () => { throw new Error("You do not have that much"); });
  assert.equal(own, "That did not work: You do not have that much");
});
