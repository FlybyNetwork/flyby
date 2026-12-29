/** What each of our apps has its contracts in, at its own address. The others have `app.json`. */
export const FILES: Record<string, string[]> = { tapline: ["market.json", "market-xlm.json"], exchange: ["market.json"], outgrow: ["game.json"], holdfast: ["game.json"] };

/** Tells which app each contract on Stellar, and the one it has on the session, belongs to, as soon as that app says so itself. One that doesn't answer is left out. */
export async function homes(apps: Record<string, string>, hub: string, found: (address: string, app: string) => void) {
  await Promise.all(Object.entries(apps).flatMap(([app, at]) => (FILES[app] ?? ["app.json"]).map(async (file) => {
    const says: { app?: unknown } = await fetch(`${at}/${file}`, { cache: "no-store", signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => ({}));
    if (typeof says.app === "string") found(says.app, app);
    for (const value of Object.values(says)) if (typeof value === "string" && /^C[A-Z2-7]{55}$/.test(value) && value !== hub) found(value, app);
  })));
}
