import assert from "node:assert/strict";
import { test } from "node:test";
import { signInFirst } from "./first.ts";
import { NotSignedIn, type SignedIn } from "./signin.ts";

/** A page with one button, and what became of a press on it. */
function page(need: () => Promise<SignedIn>, who?: SignedIn) {
  const button = Object.assign(new EventTarget(), { id: "bid", ariaDisabled: "false", closest: () => button, click: () => void done.push("pressed") });
  const [done, asked]: [string[], (string | undefined)[]] = [[], []];
  const signIn = { who, need: (wanted?: string) => (asked.push(wanted), need()) };
  signInFirst(signIn, button, "button", (id) => `the ${id}`, (id) => done.push(`${id} is off`));
  button.addEventListener("click", () => done.push("heard"));
  const press = async () => {
    button.dispatchEvent(new Event("click"));
    for (let i = 0; i < 10; i++) await null;
  };
  return { button, done, asked, press };
}
const somebody = { address: "G", how: "wallet" } as SignedIn;

test("a press waits for the sign-in and then counts, unless its button is off by then", async () => {
  let enter!: () => void;
  const { button, done, asked, press } = page(() => new Promise((done) => { enter = () => done(somebody); }));
  await press();
  assert.deepEqual([asked, done.includes("pressed")], [["the bid"], false]);
  enter();
  await press();
  assert.equal(done.filter((one) => one === "pressed").length, 1);
  button.ariaDisabled = "true";
  enter();
  for (let i = 0; i < 10; i++) await null;
  assert.equal(done.at(-1), "bid is off");
});

test("nothing is pressed for one who closes the dialog, and nobody signed in is asked", async () => {
  const closed = page(async () => { throw new NotSignedIn(); });
  await closed.press();
  assert.equal(closed.done.includes("pressed"), false);
  const inside = page(async () => somebody, somebody);
  await inside.press();
  assert.deepEqual([inside.asked, inside.done], [[], ["heard"]]);
});
