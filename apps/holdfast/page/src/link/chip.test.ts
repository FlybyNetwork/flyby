import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("a line goes after ten seconds, and one with a link waits a little for the menu, where it can be pressed", async () => {
  vi.useFakeTimers();
  const menu = { isUp: false };
  class El {
    style = {};
    hidden = false;
    textContent = "";
    link?: El;
    setAttribute() {}
    append(link: El) {
      this.link = link;
      link.remove = () => (this.link = undefined);
    }
    remove() {}
    querySelector() {
      return this.link ?? null;
    }
  }
  const chip = new El();
  let made = 0;
  vi.stubGlobal("document", {
    createElement: () => (made++ ? new El() : chip),
    body: { append() {}, classList: { contains: () => menu.isUp } },
  });
  const { say } = await import("./chip.ts");
  const link = { href: "https://explorer.example/C", text: "See it on Stellar" };
  say("One wins.", link);
  expect(chip.link).toMatchObject({ href: link.href, textContent: link.text });
  vi.advanceTimersByTime(10_000);
  expect(chip.hidden).toBe(true);

  menu.isUp = true;
  say("One wins.", link);
  vi.advanceTimersByTime(20_000);
  expect(chip.hidden).toBe(false);
  vi.advanceTimersByTime(11_000);
  expect(chip.hidden).toBe(true);

  say("Nobody wins.");
  expect([chip.link, chip.hidden]).toEqual([undefined, false]);
  vi.advanceTimersByTime(10_000);
  expect(chip.hidden).toBe(true);
});
