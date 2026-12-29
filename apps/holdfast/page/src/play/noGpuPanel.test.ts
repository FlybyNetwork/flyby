import { afterEach, expect, it, vi } from "vitest";
import type { Door } from "./frontDoor.ts";
import { noGpuPanel, showNoGpu } from "./noGpuPanel.ts";

class El extends EventTarget {
  kids: (El | string)[] = [];
  textContent = "";
  className = "";
  href = "";
  src = "";
  style = {};
  constructor(readonly tag: string) {
    super();
  }
  setAttribute() {}
  append(...more: (El | string)[]) {
    this.kids.push(...more);
  }
  play = async () => {};
}
afterEach(() => void vi.unstubAllGlobals());

it("shows the reason, a reload where that can help, and the game as a film", async () => {
  vi.stubGlobal("document", { readyState: "complete", createElement: (tag: string) => new El(tag) });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("navigator", { userAgent: "", platform: "" });
  const tags = (panel: HTMLElement) => (panel as unknown as El).kids.map((kid) => (kid as El).tag);
  const lost = noGpuPanel({ why: "device-lost", detail: "gone" });
  await vi.waitFor(() => expect(tags(lost)).toEqual(["h1", "p", "button", "p", "p", "video"]));
  const film = (lost as unknown as El).kids.at(-1) as El;
  expect(film.src).toContain("holdfast.mp4");
  // Loading an insecure page again changes nothing, so it has no button for that.
  const insecure = noGpuPanel({ why: "insecure", detail: "" });
  await vi.waitFor(() => expect(tags(insecure)).toEqual(["h1", "p", "p", "p", "video"]));
});

const copy = vi.hoisted(() => ({ standIns: false }));
vi.mock("virtual:packs", () => ({ default: "", packs: [], get standIns() { return copy.standIns; } }));

it("names the browsers it runs in to one without WebGPU, and shows the film unless the door has it already", async () => {
  vi.stubGlobal("document", { readyState: "complete", createElement: (tag: string) => new El(tag) });
  vi.stubGlobal("navigator", { userAgent: "", platform: "" });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const atDoor = () => (noGpuPanel({ why: "missing", detail: "" }, true) as unknown as El).kids as El[],
    words = ["h2", "p", "p", "button", "p", "p"];
  const kids = atDoor();
  await vi.waitFor(() => expect(kids.map((kid) => kid.tag)).toEqual([...words, "video"]));
  expect(kids[2].textContent).toMatch(/Chrome and Edge.*Safari.*Firefox/);
  copy.standIns = true;
  const inCopy = atDoor();
  await vi.dynamicImportSettled();
  copy.standIns = false;
  expect(inCopy.map((kid) => kid.tag)).toEqual(words);
});

it("stands at the door while the recorded match plays there, and takes the page once Play was pressed", async () => {
  const boot = Object.assign(new El("div"), { classList: { contains: () => true, remove: vi.fn() }, replaceChildren: vi.fn() });
  vi.stubGlobal("document", { readyState: "complete", createElement: (tag: string) => new El(tag), getElementById: (id: string) => (id === "boot" ? boot : null) });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("navigator", { userAgent: "", platform: "" });
  let left = false;
  const door = { isLeft: () => left, fail: vi.fn(), close: vi.fn() };
  const show = () => showNoGpu(door as unknown as Door, { why: "device-lost", detail: "gone" });
  show();
  expect([door.fail, door.close, boot.replaceChildren].map((f) => f.mock.calls.length)).toEqual([1, 0, 0]);
  left = true;
  show();
  expect([door.fail, door.close, boot.replaceChildren].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  const panel = boot.replaceChildren.mock.calls[0]![1] as El;
  await vi.waitFor(() => expect((panel.kids.at(-1) as El).tag).toBe("video"));
});
