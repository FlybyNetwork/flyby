import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { buttons } from "./buttons.ts";
import { buttonsOf } from "./pretend.buttons.ts";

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

test("no page has a button that can never be pressed", () => {
  const main = (app: string) => { try { return readFileSync(new URL(`./${app}/src/main.ts`, import.meta.url), "utf8"); } catch { return ""; } };
  const apps = readdirSync(import.meta.dirname).filter((app) => main(app).includes("= buttons("));
  assert.deepEqual(apps, ["auction", "budget", "coinflip", "dice", "predict", "stream"]);
  // Named in a list, and not only where the page looks it up.
  const isListed = (app: string, id: string) => new RegExp(`(?<!\\w\\()"${id}"`).test(main(app));
  assert.deepEqual(apps.flatMap((app) => buttonsOf(app).filter((id) => !isListed(app, id)).map((id) => `${app}: ${id}`)), []);
});

test("a button that is put away is gone at once, and not after a transition", () => {
  // With no property named, a transition takes in the visibility, and the page would look for the keyboard's place too early.
  const styles = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" }).filter((file) => /^[^/]+\/src\/[^/]+\.css$/.test(file));
  assert(styles.length > 5);
  const rules = styles.flatMap((file) => readFileSync(new URL(file, import.meta.url), "utf8").match(/[^{}]*button[^{}]*\{[^{}]*\btransition:\s*(?:all\b|[\d.])[^{}]*\}/g) ?? []);
  assert.deepEqual(rules, []);
});
