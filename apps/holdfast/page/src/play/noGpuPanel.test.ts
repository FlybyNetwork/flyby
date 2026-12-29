import { afterEach, expect, it, vi } from "vitest";
import { noGpuPanel } from "./noGpuPanel.ts";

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

it("names the browsers it runs in to one without WebGPU, and shows no film beside the recorded match", () => {
  vi.stubGlobal("document", { readyState: "complete", createElement: (tag: string) => new El(tag) });
  vi.stubGlobal("navigator", { userAgent: "", platform: "" });
  const kids = (noGpuPanel({ why: "missing", detail: "" }, true) as unknown as El).kids as El[];
  expect(kids.map((kid) => kid.tag)).toEqual(["h2", "p", "p", "button", "p", "p"]);
  expect(kids[2].textContent).toMatch(/Chrome and Edge.*Safari.*Firefox/);
});
