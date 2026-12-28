import assert from "node:assert/strict";
import { mock, test } from "node:test";

class NotSignedIn extends Error {}
mock.module("../../signin.ts", { namedExports: { NotSignedIn } });
const { cameBack, logInFirst } = await import("./enter.ts");

test("whoever signs in is told to tap again, whoever closes the dialog is told nothing", async () => {
  const said: string[] = [];
  const say = (text: string) => void said.push(text);
  await logInFirst({ need: async () => { throw new NotSignedIn(); } }, say);
  assert.deepEqual(said, []);
  await logInFirst({ need: async () => ({}) as never }, say);
  cameBack({ wanted: () => undefined }, say);
  assert.equal(said.length, 1);
  cameBack({ wanted: () => "a square" }, say);
  assert.equal(said[1], said[0]);
  assert.match(said[0]!, /Tap a square/);
  await assert.rejects(logInFirst({ need: async () => { throw new TypeError("broken"); } }, say), TypeError);
});
