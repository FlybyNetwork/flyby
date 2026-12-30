/** Two clocks may differ by this much. A time that is later than now by more would look fresh for as long as it is ahead. */
const AHEAD_MS = 300_000;

/** Waits until the program of an app says that all its jobs went well a moment ago: apps/alive.ts, and Budget's shop in a file of its own. */
export async function lives(what: string, page: string, file = "alive.json", within = 180_000) {
  for (const end = Date.now() + within; ; await new Promise((done) => setTimeout(done, Math.min(2000, within)))) {
    let why = `${page}/${file} gives no answer that says so`;
    try {
      const answer = await fetch(`${page}/${file}`, { signal: AbortSignal.timeout(20_000) });
      if (!answer.ok) why = `${page}/${file} answers ${answer.status}`;
      else {
        const { at = 0, starts } = (await answer.json()) as { at?: number; starts?: boolean };
        const isAhead = at - Date.now() >= AHEAD_MS;
        if (!starts && !isAhead && Date.now() - at < 60_000) return console.log("ok", what, "does its jobs");
        why = isAhead ? `what it tells of ${new Date(at).toISOString()} is later than now, so a clock is or was wrong` : starts ? `no job of it went well since its start at ${new Date(at).toISOString()}` : `the last time that all its jobs went well was ${at ? new Date(at).toISOString() : "before its start"}`;
      }
    } catch {
      // A page that is being put up, or a connection that broke off.
    }
    if (Date.now() > end) throw new Error(`${what}: ${why}`);
  }
}

/** Waits for the first event of an app that a program of ours keeps moving. Those sleep while nobody is there, so this
 * follows as a visitor, which wakes them.
 * `why` may know why nothing comes, although the program runs. */
export async function moves(gateway: string, what: string, page: string, file = "market.json", within = 180_000, why?: (app: string) => Promise<string | undefined>) {
  const market = await fetch(`${page}/${file}`, { signal: AbortSignal.timeout(20_000) });
  if (!market.ok) throw new Error(`${page}/${file}: ${market.status}`);
  const { app } = (await market.json()) as { app: string };
  const events = await fetch(`${gateway}/events?contract=${app}`, { signal: AbortSignal.timeout(within) });
  try {
    for await (const chunk of events.body!) if (/^data:/m.test(Buffer.from(chunk).toString())) return console.log("ok", what);
  } catch {
    // Said below.
  }
  const known = await why?.(app).catch(console.warn);
  if (known) throw new Error(`${what}: ${known}`);
  throw new Error(`${what} has done nothing for ${within / 1000} seconds`);
}
