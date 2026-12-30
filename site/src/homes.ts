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

const isPage = (text: string) => text.trimStart().startsWith("<");
/** What the status page says of an app: well only if each of its files names its contract, and `null` if it has less open than it could, which is no fault. */
export async function appNow(name: string, at: string, ms: number): Promise<[good: boolean | null, text: string]> {
  const all = await Promise.all((FILES[name] ?? ["app.json"]).map(async (file): Promise<[boolean | null, string]> => {
    try {
      const answer = await fetch(`${at}/${file}`, { cache: "no-store", signal: AbortSignal.timeout(ms) });
      const text = await answer.text();
      // It opens only once its pool is full, and some servers answer with a page of their own instead of 404.
      if (file === "market-xlm.json" && (answer.status === 404 || (answer.ok && isPage(text)))) return [null, "Its page answers. Its XLM board isn't open"];
      if (!answer.ok) return [false, `Its page answers with an error, ${answer.status}`];
      return namesApp(text) ? [true, "Its page answers"] : [false, "Its page doesn't say which contract it's for"];
    } catch {
      return [false, "Its page isn't answering"];
    }
  }));
  return all.find(([good]) => good === false) ?? all.find(([good]) => good === null) ?? all[0]!;
}

function namesApp(text: string) {
  try {
    const app: unknown = JSON.parse(text)?.app;
    return typeof app === "string" && app !== "";
  } catch {
    return false;
  }
}
