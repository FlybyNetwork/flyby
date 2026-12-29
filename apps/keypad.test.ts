import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { onlyCloses } from "./keypad.ts";

class Field extends EventTarget {
  isOn = true;
  blur() { this.isOn = false; }
}
const press = (field: Field, key: string) => {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key });
  field.dispatchEvent(event);
  return event.defaultPrevented;
};

test("Enter in a field presses nothing: it puts a number pad away, and leaves a keyboard where it is", () => {
  for (const isTouch of [true, false]) {
    Object.assign(globalThis, { matchMedia: () => ({ matches: isTouch }) });
    const fields = [new Field(), new Field()];
    onlyCloses(...(fields as unknown as HTMLInputElement[]));
    for (const field of fields) {
      assert(!press(field, "5") && field.isOn);
      assert(press(field, "Enter"));
      assert.equal(field.isOn, !isTouch);
    }
  }
});

test("no form of an app has a button that a browser presses for a field", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  let count = 0;
  for (const { name } of readdirSync(new URL(".", import.meta.url), { withFileTypes: true }).filter((one) => one.isDirectory())) {
    let page: string;
    try { page = read(`./${name}/index.html`); } catch { continue; }
    const forms = page.match(/<form[\s\S]*?<\/form>/g) ?? [];
    if (!forms.length) continue;
    for (const button of forms.join().match(/<button[^>]*>|<input[^>]*type="(submit|image)"[^>]*>/g) ?? []) assert.match(button, /^<button[^>]* type="button"/, `${name}: ${button}`);
    assert.match(read(`./${name}/src/main.ts`), /\bonlyCloses\(/, name);
    count++;
  }
  assert(count >= 3);
});

test("no app has a number field: a browser leaves a comma out of it, and 1,5 becomes 15", () => {
  let count = 0;
  for (const { name } of readdirSync(new URL(".", import.meta.url), { withFileTypes: true }).filter((one) => one.isDirectory())) {
    let page: string;
    try { page = readFileSync(new URL(`./${name}/index.html`, import.meta.url), "utf8"); } catch { continue; }
    assert.doesNotMatch(page, /type="?number/, name);
    const amounts = page.match(/<input[^>]*inputmode="decimal"/g)?.length ?? 0;
    // Up or down has no form either, and leaves its number pad open.
    if (amounts && name !== "predict") assert.match(readFileSync(new URL(`./${name}/src/main.ts`, import.meta.url), "utf8"), /\bonlyCloses\(/, name);
    count += amounts;
  }
  assert(count >= 6);
});
