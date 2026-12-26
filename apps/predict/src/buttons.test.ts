import assert from "node:assert/strict";
import { test } from "node:test";
import { gas, NoAnswer, run, type Wallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { address } from "../../pretend.ts";
import { buttons, guesses } from "../../buttons.ts";

/** Presses a button, and gives what the page says then. */
async function press(work: (notice: { textContent: string }) => Promise<string>) {
  const notice = { textContent: "" };
  let click = async (_: object) => {};
  const button = { addEventListener: (_: string, pressed: typeof click) => (click = pressed) };
  Object.assign(globalThis, {
    document: { getElementById: (id: string) => (id === "notice" ? notice : button), querySelectorAll: () => [] },
  });
  buttons(() => [], () => {}).on("stake", "", () => work(notice));
  await click({ preventDefault() {} });
  return notice.textContent;
}

async function call(answer: () => Promise<unknown>) {
  const { push } = FlybyFeed.v0_1;
  await run({ executeAndWait: answer } as unknown as Wallet, push.invocation(address(1), gas(), { price: 1n, seen: 0n, until: 0n }), push);
}

test("a call that nobody answered is not said to have failed, as it may have landed", async () => {
  for (const why of [new TypeError("Failed to fetch"), new Error("Timed out waiting for the receipt")]) {
    assert.match(await press(() => call(() => Promise.reject(why)).then(() => "Done")), /^No answer/);
  }
  assert.match(await press(() => Promise.reject(new NoAnswer("This account has no session tokens"))), /^This account has no session tokens\. Look/);
  assert.match(await press(() => Promise.reject(new NoAnswer("Stellar may have taken the call"))), /^No answer/);
  assert.equal(await press(() => call(async () => ({})).then(() => "5 XLM is on up.")), "5 XLM is on up.");
  // What an event said meanwhile stays.
  assert.equal(await press(async (notice) => (notice.textContent = "A one. The pot is gone.", "")), "A one. The pot is gone.");
  const own = await press(async () => { throw new Error("You do not have that much"); });
  assert.equal(own, "That did not work: You do not have that much");
});

test("the button that was pressed keeps the keyboard's place, and does nothing until the work is done", async () => {
  let click = async (_: object) => {};
  const make = (id: string) => ({ id, disabled: false, ariaDisabled: null, checkVisibility: () => true, addEventListener: (_: string, pressed: typeof click) => (click = pressed) });
  const [out, stake] = [make("out"), make("stake")];
  Object.assign(globalThis, {
    document: {
      activeElement: stake,
      getElementById: (id: string) => (id === "stake" ? stake : {}),
      querySelectorAll: () => [out, stake],
    },
  });
  const states = () => [out, stake].map((b) => [b.disabled, b.ariaDisabled]);
  let staked = 0;
  let done = (_: string) => {};
  const { on, draw } = buttons(() => (staked ? ["out"] : ["out", "stake"]), () => {});
  on("stake", "", () => new Promise((finish) => (staked++, (done = finish))));
  draw();
  assert.deepEqual(states(), [[false, "false"], [false, "false"]]);
  const first = click({ preventDefault() {} });
  assert.deepEqual(states(), [[true, "true"], [false, "true"]]);
  done("");
  await first;
  // Not on offer any more, and still in focus.
  assert.deepEqual(states(), [[false, "false"], [false, "true"]]);
  await click({ preventDefault() {} });
  assert.equal(staked, 1);
});

test("a guess stands until the answer, is taken back if there is none, and the truth is read either way", async () => {
  const told: string[] = [];
  const guess = guesses(), again = async () => void told.push(guess.isOld(guess.mark) ? "read early" : "read");
  await guess.until(async () => void told.push(guess.isOld(guess.mark) ? "open" : "over"), () => told.push("undone"), again);
  assert.deepEqual(told.splice(0), ["open", "read"]);
  await assert.rejects(guess.until(() => Promise.reject(new NoAnswer("lost")), () => told.push("undone"), again), /lost/);
  assert.deepEqual(told, ["undone", "read"]);
});

test("a read that began before the answer is not shown after it, however many calls were on their way", async () => {
  const guess = guesses(), before = guess.mark;
  assert.equal(guess.isOld(before), false);
  guess.begin();
  const during = guess.mark;
  guess.begin();
  guess.end();
  assert.equal(guess.isOld(guess.mark), true);
  guess.end();
  assert.deepEqual([before, during, guess.mark].map(guess.isOld), [true, true, false]);
});
