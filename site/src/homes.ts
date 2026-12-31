import type { Good } from "./headline.ts";
import { isSession, type Place } from "./last.ts";

type Session = Pick<Place, "hub" | "operator">;

/** What each of our apps has its contracts in, at its own address. The others have `app.json`. */
export const FILES: Record<string, string[]> = { tapline: ["market.json", "market-xlm.json"], exchange: ["market.json"], outgrow: ["game.json"], holdfast: ["game.json"] };

/** Tells which app each contract on Stellar, and the one it has on the session, belongs to, as soon as that app says so itself.
 * Returns those that are left to be asked again, as not all of their files name this session, and whether any names another one. */
export async function homes(apps: Record<string, string>, session: Session, found: (address: string, app: string) => void) {
  const left: Record<string, string> = {};
  let isBehind = false;
  await Promise.all(Object.entries(apps).flatMap(([app, at]) => (FILES[app] ?? ["app.json"]).map(async (file) => {
    const says: Partial<Session> & { app?: unknown } = await fetch(`${at}/${file}`, { cache: "no-store", signal: AbortSignal.timeout(5000) }).then(async (r) => (await r.json()) ?? {}).catch(() => ({}));
    if (typeof says.app === "string") found(says.app, app);
    for (const value of Object.values(says)) if (typeof value === "string" && /^C[A-Z2-7]{55}$/.test(value) && value !== says.hub) found(value, app);
    if (isSession(says, session)) return;
    left[app] = at;
    if (says.hub) isBehind = true;
  })));
  return { left, isBehind };
}

const isPage = (text: string) => text.trimStart().startsWith("<");
/** The worst of an app's files is what counts for it. */
const WORST: Good[] = [false, "behind", undefined, "stopped", null, true];
/** What the status page says of an app, by the files that name its contracts. Its page itself can't be read from another site. */
export async function appNow(name: string, at: string, ms: number, session: Session | undefined): Promise<[good: Good, text: string]> {
  const all = await Promise.all((FILES[name] ?? ["app.json"]).map(async (file): Promise<[Good, string]> => {
    try {
      const answer = await fetch(`${at}/${file}`, { cache: "no-store", signal: AbortSignal.timeout(ms) });
      const text = await answer.text();
      // It opens only once its pool is full, and some servers answer with a page of their own instead of 404.
      if (file === "market-xlm.json" && (answer.status === 404 || (answer.ok && isPage(text)))) return [null, `${WELL}. Its XLM board isn't open`];
      return answer.ok ? told(text, session) : [false, `Its site answers with an error, ${answer.status}`];
    } catch {
      return [false, "Its site isn't answering this page"];
    }
  }));
  return WORST.flatMap((good) => all.filter((one) => one[0] === good))[0]!;
}

const WELL = "Its site answers and names this session";
function told(text: string, session: Session | undefined): [Good, string] {
  let says: Partial<Session> & { app?: unknown; stopped?: boolean } | null = null;
  try {
    says = JSON.parse(text);
  } catch {
    // Then it names nothing.
  }
  if (typeof says?.app !== "string" || !says.app) return [false, "Its site doesn't name its contract"];
  if (!session) return [undefined, "Its site answers. For which session is unknown until the session answers"];
  if (!isSession(says, session)) return ["behind", "It still names an earlier session, so it can't be used on this one yet"];
  return says.stopped ? ["stopped", `${WELL}. It takes nothing new right now`] : [true, WELL];
}
