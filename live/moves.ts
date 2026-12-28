/** Waits for the first event of an app that a program of ours keeps moving. Those sleep while nobody is there, so this
 * follows as a visitor, which wakes them. Tapline opens nothing for a while around an hour and a half hour.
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
