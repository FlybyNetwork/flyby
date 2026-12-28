import { expect, it, vi } from "vitest";

const names = vi.hoisted(() => ({ tell: (_: { name: string; isPicked: boolean }) => {}, cards: 0 }));
vi.mock("../../../../names.ts", () => ({
  ownName: (told: typeof names.tell) => (names.tell = told),
  nameCard: () => names.cards++,
}));
const { nameLine } = await import("./nameLine.ts");

class El extends EventTarget {
  kids: (El | string)[] = [];
  textContent = "";
  className = "";
  setAttribute() {}
  replaceChildren(...kids: (El | string)[]) {
    this.kids = kids;
  }
  get text() {
    return this.kids.map((kid) => (typeof kid === "string" ? kid : `[${kid.textContent}]`)).join("");
  }
}

it("says what others call the player, and opens the account's menu, or a guest's card, to change it", () => {
  vi.stubGlobal("document", { createElement: () => new El() });
  const line = new El(),
    signIn = { who: undefined as object | undefined, openName: vi.fn() };
  nameLine(line as never, signIn as never);
  expect(line.text).toBe("");
  const press = () => (line.kids.at(-1) as El).dispatchEvent(new Event("click"));
  names.tell({ name: "Cold Mesh 8", isPicked: false });
  expect(line.text).toBe("You play as [Cold Mesh 8][Change]");
  press();
  expect([names.cards, signIn.openName.mock.calls.length]).toEqual([1, 0]);
  // Somebody has signed in, who never picked a name.
  signIn.who = {};
  names.tell({ name: "Cold Mesh 8", isPicked: false });
  expect(line.text).toBe("You play as [Cold Mesh 8][Pick a name]");
  press();
  expect([names.cards, signIn.openName.mock.calls.length]).toEqual([1, 1]);
  names.tell({ name: "Ash", isPicked: true });
  expect(line.text).toBe("You play as [Ash][Change]");
  vi.unstubAllGlobals();
});
