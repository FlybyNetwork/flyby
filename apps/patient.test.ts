import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { patient } from "./patient.ts";

test("an empty faucet is asked again by itself, with a countdown and in plain words", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const said: string[] = [], why = ["Too many faucet requests; try again later", "This account has no session tokens, which every call needs. Ask flyby.faucet for some first"];
  let isDone = false;
  const money = patient(async () => { if (why.length) throw new Error(why.shift()); return 100; }, (text) => said.push(text)).finally(() => { isDone = true; });
  while (!isDone) {
    await new Promise((next) => setImmediate(next));
    mock.timers.tick(1000);
  }
  mock.timers.reset();
  assert.equal(await money, 100);
  assert.equal(said.length, 42);
  assert.deepEqual(said.slice(0, 2), ["The test faucet is empty right now. Trying again in 20 s", "The test faucet is empty right now. Trying again in 19 s"]);
  assert.doesNotMatch(said.join(), /session tokens|flyby\.faucet/);
});

test("what fails for another reason is not tried again, as it may have been sent", async () => {
  let tries = 0;
  await assert.rejects(patient(async () => { tries++; throw new Error("Stellar may have taken the call"); }, () => {}), /may have taken/);
  assert.equal(tries, 1);
});
