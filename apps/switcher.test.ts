import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)) });

test("arrow keys go round the list, and no key in it is the app's", async () => {
  const page = { activeElement: undefined as unknown };
  const rows = ["first", "second", "last"].map((name) => ({ name, focus() { page.activeElement = this; } }));
  const list = { querySelectorAll: () => rows, hidePopover() { hidden++; } } as unknown as HTMLElement;
  let hidden = 0, left = () => {};
  const beside: string[] = [];
  const on: Record<string, (_: unknown) => void> = {};
  Object.assign(globalThis, {
    document: Object.assign(page, { getElementById: (id: string) => (id === "apps-list" ? list : null), addEventListener: (event: string, does: (_: unknown) => void) => { on[event] = does; } }),
    addEventListener: (event: string, does: () => void) => { if (event === "pagehide") left = does; else beside.push(event); },
  });
  await import("./switcher.ts");
  assert.deepEqual(beside.slice(0, 3), ["pointerdown", "mousedown", "click"], "a press beside the list does nothing else");
  const press = (key: string) => {
    const did: string[] = [];
    list.onkeydown!({ key, stopPropagation: () => did.push("kept"), preventDefault: () => did.push("ours") } as unknown as KeyboardEvent);
    return [(page.activeElement as { name: string }).name, ...did];
  };
  rows[0]!.focus();
  assert.deepEqual(press("ArrowDown"), ["second", "kept", "ours"]);
  assert.deepEqual([press("ArrowDown")[0], press("ArrowDown")[0], press("ArrowUp")[0]], ["last", "first", "last"]);
  assert.deepEqual(press(" "), ["last", "kept"]);
  // After a press on the row of the app itself, which has the focus nowhere in particular.
  Object.assign(page, { activeElement: list });
  assert.equal(press("ArrowDown")[0], "first");
  Object.assign(page, { activeElement: list });
  assert.equal(press("ArrowUp")[0], "last");
  const button = { name: "button", focus: rows[0]!.focus };
  on.click!({ target: { closest: () => null } });
  assert.equal(page.activeElement, rows[2]);
  on.click!({ target: { closest: (what: string) => (what === "[data-apps]" ? button : null) } });
  assert.equal(page.activeElement, button, "for Escape to go back to");
  on.focusin!({ target: { closest: () => button } });
  assert.equal(hidden, 0);
  on.focusin!({ target: { closest: () => null } });
  assert.equal(hidden, 1, "the keyboard went on to the page");
  // Whoever comes back finds it closed.
  left();
  assert.equal(hidden, 2);
});
