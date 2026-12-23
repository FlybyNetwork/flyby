import "./shell.ts";

const links = [...document.querySelectorAll<HTMLAnchorElement>(".contents a")];
const sections = links.map((a) => document.getElementById(a.hash.slice(1))!);

function mark() {
  const past = sections.findLastIndex((s) => s.getBoundingClientRect().top < innerHeight * 0.3);
  links.forEach((a, i) => (i === past ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
}
addEventListener("scroll", mark, { passive: true });
mark();
