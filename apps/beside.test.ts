import assert from "node:assert/strict";
import { test } from "node:test";
import { pressBeside } from "./beside.ts";

test("the press that closes a popover does nothing else, and the next one does", () => {
  let isOpen = true;
  const asked = new Set<string>();
  const on: Record<string, ((e: unknown) => void)[]> = {};
  Object.assign(globalThis, {
    document: { querySelector: (of: string) => (asked.add(of), isOpen ? {} : null), querySelectorAll: () => [{ hidePopover: () => void (isOpen = false) }] },
    addEventListener: (event: string, does: (e: unknown) => void, isFirst: unknown) => { assert.ok(isFirst); (on[event] ??= []).push(does); },
    removeEventListener: (event: string) => void delete on[event],
  });
  pressBeside();
  // The account's menu and the list of apps both ask for it.
  pressBeside();
  assert.equal(on.click!.length, 1);
  const board = { closest: () => null }, within = { closest: (what: string) => (what === ":popover-open" ? {} : null) };
  const button = { closest: (what: string) => (what === "button" ? { popoverTargetElement: {} } : null) };
  /** What of it gets to the app. */
  const press = (target: object, parts = ["pointerdown", "mousedown", "click"], detail = 1) => parts.filter((type) => {
    let isTaken = false, isPrevented = false;
    for (const does of on[type] ?? []) does({ type, target, detail, stopImmediatePropagation: () => (isTaken = true), preventDefault: () => (isPrevented = true) });
    // A slider or a number field changes at the press, by the browser's own doing.
    assert.equal(isPrevented, isTaken);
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
  // A key between the press and its end, and a keyboard's click meanwhile.
  isOpen = true;
  assert.deepEqual(press(board, ["pointerdown", "keydown", "mousedown"]), ["keydown"]);
  assert.deepEqual(press(button, ["click"], 0), ["click"]);
  assert.deepEqual(press(board, ["click"]), []);
  // A finger, whose touch is listened to only while something is open.
  const toggle = (newState: string) => on.toggle![0]!({ newState, target: { matches: () => true } });
  assert.equal(on.touchstart, undefined);
  isOpen = true;
  toggle("open");
  assert.deepEqual(press(board, ["pointerdown", "touchstart"]), []);
  assert.equal(isOpen, false);
  isOpen = true;
  assert.deepEqual(press(within, ["pointerdown", "touchstart"]), ["pointerdown", "touchstart"]);
  isOpen = false;
  toggle("closed");
  assert.equal(on.touchstart, undefined);
  isOpen = true;
  assert.deepEqual(press(board, ["pointerdown", "auxclick"]), []);
  assert.equal(isOpen, false, "the middle button closes it, and opens no link");
  // Only of these: beside a player's card another name is one press away, and so is a move beside a panel.
  assert.deepEqual([...asked], [":is(#apps-list, #sign-menu, #fine):popover-open"]);
  // A swipe beside it.
  isOpen = true;
  isOpen = true;
  assert.deepEqual(press(board, ["pointerdown", "pointercancel"]), ["pointercancel"]);
  assert.deepEqual(press(board, ["click"]), ["click"]);
});
