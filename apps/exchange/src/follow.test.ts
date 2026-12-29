import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { follower } from "./follow.ts";

const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");

test("each answer to a press comes into view, until they scroll or press something else", (t) => {
  const page = new EventTarget();
  const heard = t.mock.method(page, "addEventListener");
  Object.assign(globalThis, { innerHeight: 600 });
  let shown = 0, top = 700;
  const answer = follower({ scrollIntoView: () => { shown++; top = 500; }, getBoundingClientRect: () => ({ top, bottom: top + 80 }) } as unknown as HTMLElement, "#send", page);
  for (const { arguments: [kind, , how] } of heard.mock.calls) assert.equal((how as AddEventListenerOptions).capture, true, `${kind} in a part that scrolls by itself doesn't bubble`);
  /** `inside` is what the target is in. */
  const does = (kind: string, ...inside: string[]) => {
    const target = { closest: (of: string) => (of.split(", ").some((one) => inside.includes(one)) ? {} : null) };
    page.dispatchEvent(Object.defineProperty(new Event(kind), "target", { value: target }));
    const before = shown;
    answer.show();
    answer.show();
    return shown - before;
  };
  assert.equal(does("wheel", "main"), 0, "nothing was pressed yet");
  assert.equal(does("click", "main", "#send"), 2);
  assert.equal(does("click", "dialog"), 2, "the sign-in belongs to the press");
  assert.equal(does("touchmove", "main"), 0);
  assert.equal(does("click", "main", "#send"), 2);
  assert.equal(does("click", "main"), 0);
  assert.equal(does("click", "main", "#send"), 2);
  assert.equal(does("focusin", "main", "#send"), 2, "the sign-in gives the focus back");
  assert.equal(does("focusin", "main"), 0);
  for (const kind of ["keydown", "wheel"]) {
    assert.equal(does("click", "main", "#send"), 2);
    assert.equal(does(kind, "main", "#send"), 0);
  }
  answer.begin();
  assert.equal(does("wheel", "dialog"), 2);
  page.dispatchEvent(new Event("scroll"));
  assert.equal(does("wheel", "dialog"), 2, "its own scroll leaves it in view");
  top = -300;
  page.dispatchEvent(new Event("scroll"));
  assert.equal(does("wheel", "dialog"), 0, "scrolled away by the scrollbar");
  top = 900;
  answer.begin();
  page.dispatchEvent(new Event("scroll"));
  assert.equal(does("wheel", "dialog"), 2, "it wasn't in view yet");
});

test("whatever writes the answer to a press brings it into view", () => {
  const writers = main.split(/\n(?=(?:async )?function )/).filter((one) => /\$\("(notice|detail)"\)\.textContent = /.test(one));
  assert.equal(writers.length, 3);
  for (const one of writers) {
    const body = one.slice(0, one.indexOf("\n}"));
    assert(body.lastIndexOf("inView.show();") > body.lastIndexOf(".textContent = "), body.slice(0, 60));
  }
});
