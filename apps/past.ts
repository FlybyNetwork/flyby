import type { Flyby } from "@flyby/sdk";

type Client = Flyby["client"];

type Asked = Parameters<Client["getEvents"]>[0];
type Answer = Awaited<ReturnType<Client["getEvents"]>>;

/** The newest events `filters` let through, newest first, until `enough` or `most` pages. */
export async function past<T>(
  client: Pick<Client, "getEvents">,
  filters: Asked["filters"],
  read: (event: Answer["events"][number]["event"], block: bigint) => T | undefined,
  enough: (seen: T[]) => boolean,
  most = Infinity,
) {
  const start = { order: "descending", anchor: { kind: "atEnd" } } as const;
  const seen: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Answer = await client.getEvents(cursor ? { filters, cursor } : { filters, start });
    for (const { event, blockHeight } of page.events) {
      const one = read(event, blockHeight);
      if (one) seen.push(one);
    }
    cursor = page.nextCursor;
    // A page can be empty and not the last.
  } while (cursor && --most > 0 && !(seen.length && enough(seen)));
  return seen;
}
