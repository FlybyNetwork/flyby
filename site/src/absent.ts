/** Leads each link to its app. One to an app that wasn't started leads nowhere and says so, as does the page of them all. In a sentence it leads to ours. */
export function lead(page: Pick<Document, "querySelector" | "querySelectorAll">, apps: Record<string, string>) {
  const absent = new Set<string>();
  // The explorer's list has only what is asked for on this session, which nobody can do in our own Dice.
  const draws = page.querySelector("#draws td");
  if (draws && !apps.dice) draws.textContent = "None since you opened this page. Rolls in Dice would show here, but this start left it out.";
  for (const a of page.querySelectorAll<HTMLAnchorElement>("[data-app]")) {
    // Nothing follows a button, a heading or a "Try Budget" after a sentence.
    const isAlone = a.matches("footer a, .app") || !a.nextSibling;
    const address = apps[a.dataset.app!] ?? (isAlone ? undefined : `https://${a.dataset.app}.flyby.network`);
    if (address) {
      a.href = address;
      continue;
    }
    if (a.closest("footer")) absent.add(a.textContent!);
    a.role = "link";
    a.ariaDisabled = "true";
    a.style.cssText = "opacity: 0.6; cursor: default; text-decoration: none";
    // A card has its name in bold, and a link around a picture has none.
    const name = a.querySelector("strong") ?? a;
    if (name.textContent!.trim()) name.append(" (not started)");
  }
  const lede = page.querySelector("main.projects .lede");
  if (absent.size && lede) lede.textContent = `${Object.keys(apps).length ? "Open one and try it with test money. " : ""}This start left out ${new Intl.ListFormat("en-GB").format(absent)}. A plain npm start has them all.`;
}
