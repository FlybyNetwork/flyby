/** What each of our apps has its contracts in, at its own address. The others have `app.json`. */
export const FILES: Record<string, string[]> = { tapline: ["market.json", "market-xlm.json"], exchange: ["market.json"], engulf: ["game.json"], holdfast: ["game.json"] };

/** Which app each contract on Stellar belongs to, as the apps say themselves. One that doesn't answer is left out. */
export async function homes(apps: Record<string, string>, hub: string) {
  const found = new Map<string, string>();
  await Promise.all(Object.entries(apps).flatMap(([app, at]) => (FILES[app] ?? ["app.json"]).map(async (file) => {
    const says: object = await fetch(`${at}/${file}`, { cache: "no-store", signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => ({}));
    for (const value of Object.values(says)) if (typeof value === "string" && /^C[A-Z2-7]{55}$/.test(value) && value !== hub) found.set(value, app);
  })));
  return found;
}
