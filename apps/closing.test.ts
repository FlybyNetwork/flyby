import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { whenClosing } from "./closing.ts";

test("a session that stops answering is said on top of the page until it is back, and one lost answer is not", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let bar: { textContent: string } | undefined;
  let status: object | undefined = {};
  Object.assign(globalThis, {
    document: {
      createElement: () => ({ textContent: "", style: {}, setAttribute() {}, remove() { bar = undefined; } }),
      body: { prepend: (made: typeof bar) => (bar = made) },
    },
  });
  mock.method(globalThis, "fetch", async () => {
    if (!status) throw new TypeError("Failed to fetch");
    return { json: async () => status };
  });
  const after = async (ms: number) => {
    mock.timers.tick(ms);
    await new Promise(setImmediate);
    return bar?.textContent;
  };
  const heard: boolean[] = [];
  whenClosing({ url: "" }, (isOpen) => heard.push(isOpen));
  assert.equal(await after(0), undefined);
  status = undefined;
  assert.equal(await after(60_000), undefined);
  assert.match((await after(5000))!, /isn't answering/);
  status = {};
  assert.equal(await after(5000), undefined);
  status = { closing: true };
  assert.match((await after(60_000))!, /takes no more deposits.*can't be paid out later/);
  status = { full: true };
  await after(60_000);
  assert.deepEqual(heard, [true, true, false, false], "no answer says nothing");
});
