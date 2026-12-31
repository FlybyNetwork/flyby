/** Leads each link to its app. One to an app that wasn't started leads nowhere and says so, as does the page of them all. In a sentence it leads to ours. */
export function lead(page: Pick<Document, "querySelector" | "querySelectorAll">, apps: Record<string, string>) {
  const absent = new Set<string>();
  for (const a of page.querySelectorAll<HTMLAnchorElement>("[data-app]")) {
    const address = apps[a.dataset.app!] ?? (a.matches("footer a, h2 a, .app, .button") ? undefined : `https://${a.dataset.app}.flyby.network`);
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
  if (absent.size && lede) lede.textContent = `Open one and try it with test money. This start left out ${new Intl.ListFormat("en-GB").format(absent)}. A plain npm start has them all.`;
}
