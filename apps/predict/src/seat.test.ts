import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { body, Element, press, turns } from "../../pretend.page.ts";
import { localStorage } from "../../pretend.ts";
import { startSignIn } from "../../signin.ts";
import { carry, CLOSED_MS, ROUND_MS, seated, stands } from "./seat.ts";

const local = { rpcUrl: "", passphrase: "Standalone Network ; February 2017", friendbot: "" };
const signIn = startSignIn({ app: "predict", name: "Up or down", line: "", network: async () => local, button: new Element() as never });
const pressed = { up: true, round: "7", amount: "5" };
let asked: string[] = [];
let ready = false;
const go = () => seated(signIn, pressed, () => ready, async () => asked.push("look"), async () => asked.push("money"));
afterEach(() => body.replaceChildren());

test("one who closes the dialog gets no money and stakes nothing", async () => {
  const closed = go();
  await press("Close");
  assert.equal(await closed, false);
  assert.deepEqual([asked, Object.keys(localStorage)], [[], []]);
});

test("money is asked for after the sign-in, and only by one who has too little", async () => {
  const first = go();
  await turns();
  assert.deepEqual(asked, []);
  await press("Use a Test Account");
  assert.equal(await first, true);
  assert.deepEqual(asked, ["look", "money"]);
  [asked, ready] = [[], true];
  assert.equal(await go(), true);
  assert.deepEqual(asked, []);
});

test("a bet stands only in its own round, and only until staking stops", () => {
  const opens = 7 * ROUND_MS, closes = opens + ROUND_MS - CLOSED_MS;
  assert.deepEqual([opens - 1, opens, closes - 1, closes, opens + ROUND_MS].map((now) => stands(7n, now)), [false, true, true, false, false]);
});

test("one that came too late names its round, and what to press for the next", () => {
  assert.equal(carry("12:30:00", true), "Bets on 12:30:00 have closed. Press Up to bet on the next round.");
  assert.match(carry("12:30:00", false), /Press Down/);
});
