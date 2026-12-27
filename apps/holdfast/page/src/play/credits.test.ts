import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { WORKS, creditsList, type Work } from "./credits.ts";
import notices from "virtual:notices";

class Node_ {
  attrs: Record<string, string> = {};
  kids: (Node_ | string)[] = [];
  id = "";
  href = "";
  target = "";
  rel = "";
  className = "";
  textContent = "";
  constructor(readonly tag: string) {}
  parent: Node_ | null = null;
  scrolled = false;
  append(...k: (Node_ | string)[]) {
    for (const n of k) if (typeof n !== "string") n.parent = this;
    this.kids.push(...k);
  }
  all(tag: string): Node_[] {
    return this.kids.flatMap((k) => (typeof k === "string" ? [] : [...(k.tag === tag ? [k] : []), ...k.all(tag)]));
  }
  onclick: unknown;
  closest(sel: string): Node_ | null {
    return this.className === sel.slice(1) ? this : (this.parent?.closest(sel) ?? null);
  }
  querySelector(sel: string): Node_ | null {
    return this.kids
      .flatMap((k) => (typeof k === "string" ? [] : [k]))
      .reduce<Node_ | null>((f, k) => f ?? (k.id === sel.slice(1) ? k : k.querySelector(sel)), null);
  }
  scrollIntoView() {
    this.scrolled = true;
  }
  get text(): string {
    return this.textContent + this.kids.map((k) => (typeof k === "string" ? k : k.text)).join(" ");
  }
}
const make = (tag: string, cls = "", text = "") => {
  const n = new Node_(tag);
  n.className = cls;
  n.textContent = text;
  return n as unknown as HTMLElement;
};
const drawn = (works?: Work[]) => creditsList(make, works) as unknown as Node_;

describe("the Credits panel", () => {
  it("lists every work from the source file, with author, link, licence, use and changes", () => {
    const body = drawn();
    expect(body.all("h3").map((h) => h.text)).toEqual([...WORKS.map((w) => w.title), "Licences"]);
    const shown = body.text;
    const hrefs = body.all("a").map((a) => a.href);
    for (const w of WORKS) {
      for (const words of [w.author, w.licence, w.use, w.changes, w.terms]) if (words) expect(shown).toContain(words);
      for (const url of [w.link, w.licenceLink]) if (url && !url.startsWith("#")) expect(hrefs).toContain(url);
    }
    expect(WORKS.length).toBeGreaterThan(5);
  });

  it("draws one work in full", () => {
    const dot: Work = {
      title: "Red dot",
      author: "Dot Maker",
      link: "https://sketchfab.com/3d-models/dot-1",
      licence: "CC BY 4.0",
      licenceLink: "https://creativecommons.org/licenses/by/4.0/",
      use: "The sight.",
      changes: "Recentred.",
    };
    const body = drawn([dot]);
    expect(body.all("a").map((a) => a.href)).toEqual([dot.link, dot.licenceLink]);
    for (const words of ["Dot Maker", "CC BY 4.0", "The sight.", "Changes: Recentred."])
      expect(body.text).toContain(words);
  });

  it("is the only place credits live: no credits or licences file in public, no credits page, none on the loading screen", () => {
    expect(
      readdirSync("public", { recursive: true })
        .map(String)
        .filter((f) => /credits|licen[cs]e|OFL|copying/i.test(f.split("/").pop()!)),
    ).toEqual([]);
    expect(readFileSync("index.html", "utf8")).not.toMatch(/credits/i);
  });
});
