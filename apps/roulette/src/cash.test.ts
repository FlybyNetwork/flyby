// The panel under "Cash out": what it offers, and what it says of dollars that are to come back.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { document, Element, turns } from "../../pretend.page.ts";
import { NoAnswer, NotTaken } from "@flyby/sdk";
import { Told } from "../../money.ts";
import "../../pretend.ts";
import { DOLLAR } from "./table.ts";

mock.module("../../signin.ts", { namedExports: { pageOf: () => "" } });
mock.module("../../trust.ts", { namedExports: { payable: async () => {} } });
const { startCash } = await import("./cash.ts");

const SUM = 990n * DOLLAR;

/** The panel of somebody whose account on Stellar has 990 dollars, and who has none at the table. Reads and deposits wait for an answer. */
async function open() {
  const elements: Record<string, Element> = {};
  const $ = (id: string) => (elements[id] ??= Object.assign(new Element(), {
    hidden: id === "out", focus() { Object.assign(document, { activeElement: this }); }, click() { (this as unknown as Element).press(); },
    contains: (one: unknown) => ["send", "bring", "stay"].some((inside) => !!one && elements[inside] === one),
  }));
  Object.assign(document, { getElementById: $, activeElement: null });
  type Answer<T> = { done: (it: T) => void; failed: (why: Error) => void };
  const [reads, deposits]: [Answer<bigint>[], Answer<boolean>[]] = [[], []];
  const me = {
    comingBack: 0n,
    there: () => new Promise<bigint>((done, failed) => reads.push({ done, failed })),
    bringBack: (_who: object, { all }: { all: (sum: bigint) => void }) => (all(SUM), new Promise<boolean>((done, failed) => deposits.push({ done, failed }))),
  };
  const said: string[] = [];
  let change = () => {};
  const signIn = { who: { address: "GABCDEFGHIJKLMNOP", how: "wallet" } as object | undefined, onChange(then: () => void) { change = then; } };
  const show = startCash({ status: { network: { passphrase: "Test" } } } as never, me as never, signIn as never, (text) => said.push(text), () => {}, () => {});
  /** The oldest read that still waits, or the newest. */
  const answer = async (sum: bigint | Error, which: "shift" | "pop" = "shift") => {
    const read = reads[which]()!;
    if (sum instanceof Error) read.failed(sum);
    else read.done(sum);
    await turns();
  };
  await answer(SUM);
  show(0n);
  /** Another account, or none, is signed in. */
  const swap = (who?: object) => { signIn.who = who; change(); show(0n); };
  return { $, me, signIn, said, reads, deposits, show, answer, swap, press: async (id: string) => ($(id).press(), await turns()) };
}

test("a read that Stellar answers late does not bring back what has come to the table meanwhile", async (t) => {
  const { $, said, reads, deposits, answer, press } = await open();
  assert.deepEqual([$("cash").hidden, $("cash").textContent, $("sum").textContent], [false, "Bring back", "Bring dollars back"]);
  await press("cash");
  // That read stays open while the deposit is done.
  await press("bring");
  const now = Date.now() + 25_000;
  t.mock.method(Date, "now", () => now);
  deposits[0]!.done(true);
  await turns();
  assert.deepEqual([said, $("out").hidden], [["$990.00 is back at the table."], true]);
  await answer(SUM);
  assert.equal($("cash").hidden, true);
  assert.equal(reads.length, 0, "nor is it read at once, as a server that is behind would show it again");
});

test("a deposit that is still on its way goes on by itself, and ten seconds after a failure once more", async (t) => {
  const { $, me, said, show } = await open();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const went: (object | undefined)[] = [];
  let ends = async () => { throw new Error("no answer"); };
  // Without its pause it would never stop.
  me.bringBack = (async (_who: object, { prepare }: { prepare?: object }) => (went.push(prepare) > 9 ? new Promise(() => {}) : ends())) as never;
  me.comingBack = SUM;
  show(0n);
  await turns();
  assert.deepEqual([went, said, $("cash").hidden], [[undefined], ["Your $990.00 is still on its way from Stellar."], true]);
  now += 9_000;
  show(0n);
  await turns();
  assert.equal(went.length, 1);
  now += 2_000;
  ends = (async () => {
    me.comingBack = 0n;
    return true;
  }) as never;
  show(0n);
  await turns();
  assert.deepEqual([went.length, said.at(-1)], [2, "$990.00 is back at the table."]);
  now += 60_000;
  show(990n * DOLLAR);
  await turns();
  assert.equal(went.length, 2);
});

test("one that can't be sent any more says so, and the dollars are offered again", async () => {
  const { $, me, said, show, reads, answer } = await open();
  me.bringBack = (async () => {
    me.comingBack = 0n;
    throw new Told("The deposit you approved wasn't sent in time, so nothing was taken.");
  }) as never;
  me.comingBack = SUM;
  show(0n);
  await turns();
  assert.equal(said.at(-1), "The deposit you approved wasn't sent in time, so nothing was taken.");
  await answer(SUM);
  assert.deepEqual([reads.length, $("cash").hidden, $("cash").textContent], [0, false, "Bring back"]);
});

test("nobody is asked to approve it once they have closed the panel", async () => {
  for (const isClosed of [true, false]) {
    const { $, me, said, press } = await open();
    let ready = () => {};
    let approved = 0;
    me.bringBack = (async (_who: object, { all, asks }: { all: (sum: bigint) => void; asks: () => void }) => {
      all(SUM);
      await new Promise<void>((done) => { ready = done; });
      asks();
      approved++;
      return true;
    }) as never;
    await press("cash");
    await press("bring");
    if (isClosed) await press("stay");
    ready();
    await turns();
    assert.deepEqual([approved, said.at(-1), $("bring").ariaDisabled], isClosed
      ? [0, "Nothing was sent, as you closed this before it was ready.", "false"] : [1, "$990.00 is back at the table.", "false"]);
  }
});

test("a cash-out that failed says whether anything was sent", async () => {
  const refused = Object.assign(new Error("Transaction failed (abort)"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  for (const [why, says] of [
    [new Told("There is nothing left to cash out."), /^There is nothing left to cash out\.$/],
    [new Told("The session refused the cash-out, so nothing was sent.", { cause: refused }), /^The session refused the cash-out, so nothing was sent\.$/],
    [refused, /^The cash-out was refused\. Your balance is untouched\.$/],
    [new NotTaken("full"), /nothing was sent|wasn't sent|didn't take/],
    [new NoAnswer("lost"), /^No answer to the cash-out\. Your balance will show/],
  ] as const) {
    const { me, said, press, signIn } = await open();
    Object.assign(signIn, { need: async () => signIn.who });
    Object.assign(me, { funds: async () => ({ held: SUM }), cashOutDollars: async () => { throw why; } });
    await press("cash");
    await press("send");
    assert.match(said.at(-1)!, says, why.message);
  }
});

test("a slow read is waited for, and not started anew each time", async (t) => {
  const { $, reads, show, answer, press } = await open();
  await press("cash");
  await press("stay");
  await answer(0n);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (let i = 0; i < 4; i++) {
    now += 25_000;
    show(0n);
  }
  assert.equal(reads.length, 1);
  await answer(SUM);
  assert.equal($("cash").hidden, false);
});

test("a tab that waited for another one says what became of it", async () => {
  for (const [there, says, isOpen] of [
    [SUM, "Your other tab didn't bring it back, so nothing came. You can try again here.", true],
    [0n, "Your other tab brought it back.", false],
    [new Error("no answer"), "Your other tab is done. Your balance shows whether it brought anything.", true],
  ] as const) {
    const { $, said, deposits, answer, press } = await open();
    await press("cash");
    await press("bring");
    deposits[0]!.done(false);
    await turns();
    await answer(there, "pop");
    assert.deepEqual([said, !$("out").hidden, $("step").textContent], [[says], isOpen, ""]);
    assert.equal($("bring").ariaDisabled, "false");
  }
});

test("the panel closes once there is nothing to bring or to cash out, and the keyboard goes to the notice", async () => {
  const { $, me, show, answer, press } = await open();
  await press("cash");
  await answer(SUM);
  assert.equal(document.activeElement, $("bring"));
  // Another tab's deposit was approved.
  me.comingBack = SUM;
  me.bringBack = () => new Promise(() => {});
  show(0n);
  assert.deepEqual([$("out").hidden, $("cash").hidden], [true, true]);
  assert.equal(document.activeElement, $("notice"));
  assert.notEqual($("sum").textContent, "Cash out $0.00");
});

test("the account on Stellar is looked at again while there is nothing here or there, and not all the time", async (t) => {
  const { $, reads, show, answer, press } = await open();
  await press("cash");
  await press("stay");
  await answer(0n);
  assert.deepEqual([$("cash").hidden, reads.length], [true, 0]);
  const now = Date.now();
  show(0n);
  assert.equal(reads.length, 0);
  t.mock.method(Date, "now", () => now + 31_000);
  show(0n);
  show(0n);
  assert.equal(reads.length, 1);
  await answer(new Error("no answer"));
  assert.deepEqual([$("cash").hidden, reads.length], [true, 0]);
  t.mock.method(Date, "now", () => now + 62_000);
  show(0n);
  await answer(SUM);
  assert.deepEqual([$("cash").hidden, $("cash").textContent], [false, "Bring back"]);
  // One who has dollars here is not looked at again.
  t.mock.method(Date, "now", () => now + 93_000);
  show(DOLLAR);
  assert.equal(reads.length, 0);
});

test("after five minutes a page with nothing here or there asks Stellar no more", async (t) => {
  const { reads, show, answer, press } = await open();
  await press("cash");
  await press("stay");
  await answer(0n);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 4 * 60_000);
  show(0n);
  assert.equal(reads.length, 1);
  await answer(0n);
  t.mock.method(Date, "now", () => now + 6 * 60_000);
  show(0n);
  assert.equal(reads.length, 0);
});

test("nothing of the account before is offered to another one", async () => {
  const { $, answer, swap, press } = await open();
  await press("cash");
  swap();
  assert.deepEqual([$("cash").hidden, $("out").hidden], [true, true]);
  await answer(SUM);
  swap({ address: "GZYXWVUTSRQPONMLK", how: "wallet" });
  assert.equal($("cash").hidden, true);
  await answer(new Error("no answer"));
  assert.equal($("cash").hidden, true);
});
