// The Credits panel in the pause menu: every work src/play/credits.json lists.
// The menu imports this module when Credits is first opened, so its text stays off the boot path.
import list from "./credits.json" with { type: "json" };
import NOTICES from "virtual:notices";

/** One credited work, as src/play/credits.json writes it. */
export interface Work {
  title: string;
  author?: string;
  link?: string;
  licence: string;
  licenceLink?: string;
  use: string;
  changes?: string;
  terms?: string;
}

/** Every credited work, bundled into the game. */
export const WORKS: Work[] = list.works;

type Make = (
  tag: "div" | "section" | "p" | "h3" | "h4" | "a" | "pre" | "button",
  cls?: string,
  text?: string,
) => HTMLElement;

const link = (h: Make, href: string, text: string) => {
  if (href.startsWith("#")) {
    const b = h("button", "jump", text);
    b.onclick = () => b.closest(".credits")?.querySelector(href)?.scrollIntoView();
    return b;
  }
  const a = h("a", "", text) as HTMLAnchorElement;
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
};

/** The scrolling list of `works`, one section each, built with the menu's own element maker. */
export function creditsList(h: Make, works: Work[] = WORKS, notices: typeof NOTICES = NOTICES): HTMLElement {
  const body = h("div", "credits");
  for (const w of works) {
    const s = h("section"),
      licence = h("p", "", "Licence: ");
    licence.append(w.licenceLink ? link(h, w.licenceLink, w.licence) : w.licence);
    s.append(h("h3", "", w.title));
    if (w.author) s.append(h("p", "", `by ${w.author}`));
    if (w.link) {
      const p = h("p");
      p.append(link(h, w.link, w.link));
      s.append(p);
    }
    s.append(licence, h("p", "", w.use));
    if (w.changes) s.append(h("p", "", `Changes: ${w.changes}`));
    if (w.terms) s.append(h("p", "", w.terms));
    body.append(s);
  }
  const l = h("section");
  l.id = "licences";
  l.append(h("h3", "", "Licences"), h("p", "", "The licences of the third-party code and fonts in this game."));
  for (const n of notices) {
    const d = h("div", "notice");
    d.id = n.id;
    d.append(h("h4", "", `${n.title} (${n.licence})`), h("pre", "", n.text));
    l.append(d);
  }
  body.append(l);
  return body;
}
