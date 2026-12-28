import assert from "node:assert/strict";
import { test } from "node:test";
import { buttons } from "./buttons.ts";

test("a page that fails to draw itself leaves its buttons working", async (t) => {
  let press = async (_event: object) => {};
  const button = { id: "go", ariaDisabled: "false", addEventListener: (_: string, heard: typeof press) => { press = heard; }, checkVisibility: () => true, setAttribute() {}, removeAttribute() {} };
  const notice = { textContent: "" };
  Object.assign(globalThis, { document: { activeElement: null, getElementById: (id: string) => (id === "go" ? button : notice), querySelectorAll: () => [button] } });
  t.mock.method(console, "error", () => {});
  const { on, draw } = buttons(() => ["go"], () => { throw new Error("It cannot be drawn"); });
  let done = 0;
  on("go", "Working", async () => `Done ${++done}`);
  draw();
  await press({ preventDefault() {} });
  await press({ preventDefault() {} });
  assert.deepEqual([done, notice.textContent, button.ariaDisabled], [2, "Done 2", "false"]);
});
