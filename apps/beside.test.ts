import assert from "node:assert/strict";
import { test } from "node:test";
import { pressBeside } from "./beside.ts";

test("the press that closes a popover does nothing else, and the next one does", () => {
  let isOpen = true;
  const on: Record<string, ((e: unknown) => void)[]> = {};
  Object.assign(globalThis, {
    document: { querySelector: () => (isOpen ? {} : null) },
    addEventListener: (event: string, does: (e: unknown) => void, isFirst: boolean) => { assert.ok(isFirst); (on[event] ??= []).push(does); },
  });
  pressBeside();
  // The account's menu and the list of apps both ask for it.
  pressBeside();
  assert.equal(on.click!.length, 1);
  const board = { closest: () => null }, within = { closest: (what: string) => (what === ":popover-open" ? {} : null) };
  const button = { closest: (what: string) => (what === "button" ? { popoverTargetElement: {} } : null) };
  /** What of it gets to the app. */
  const press = (target: object, parts = ["pointerdown", "mousedown", "click"]) => parts.filter((type) => {
    let isTaken = false;
    for (const does of on[type] ?? []) does({ type, target, stopImmediatePropagation: () => (isTaken = true), preventDefault() {} });
    // It closes when the finger goes up.
    if (type === "mousedown" && target !== within) isOpen = false;
    return !isTaken;
  });
  const all = ["pointerdown", "mousedown", "click"];
  assert.deepEqual(press(within), all);
  assert.deepEqual(press(board), []);
  assert.deepEqual(press(board), all);
  isOpen = true;
  assert.deepEqual(press(button), all);
  // A swipe beside it, and then a key.
  isOpen = true;
  assert.deepEqual(press(board, ["pointerdown", "pointercancel"]), ["pointercancel"]);
  assert.deepEqual(press(board, ["click"]), ["click"]);
});
