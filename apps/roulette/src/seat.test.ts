import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { body, dialog, Element, press, turns } from "../../pretend.page.ts";
import { localStorage } from "../../pretend.ts";
import { startSignIn } from "../../signin.ts";
import { seated, tappedBefore } from "./seat.ts";

const local = { rpcUrl: "", passphrase: "Standalone Network ; February 2017", friendbot: "" };
const button = new Element();
const signIn = startSignIn({ app: "roulette", name: "Roulette", line: "", network: async () => local, button: button as never });
const said: string[] = [];
const say = (text: string) => void said.push(text);
const tap = { spot: 17, chip: 5 };
afterEach(() => body.replaceChildren());

test("one who closes the dialog bets nothing, and leaves nothing behind", async () => {
  const closed = seated(signIn, tap, () => true, say);
  await press("Close");
  assert.equal(await closed, false);
  assert.deepEqual(Object.keys(localStorage), []);
});

test("a chip goes down after the sign-in if bets are open, and else they are told what to do", async () => {
  const later = seated(signIn, tap, () => false, say);
  await turns();
  await press("Use a Test Account");
  assert.equal(await later, false);
  assert.match(said.pop()!, /tap your number then/);
  assert.equal(await seated(signIn, tap, () => true, say), true);
  assert.equal(dialog(), undefined);
});

test("a chip from before the page started over goes down if bets are open, and else they are told", () => {
  const wanted = () => ({ wanted: () => JSON.stringify(tap) });
  assert.deepEqual(tappedBefore(wanted(), () => true, say), tap);
  assert.deepEqual(said, []);
  assert.equal(tappedBefore(wanted(), () => false, say), undefined);
  assert.equal(said.length, 1);
  assert.equal(tappedBefore({ wanted: () => undefined }, () => false, say), undefined);
  assert.equal(said.length, 1);
});
