import type { Flyby } from "@flyby/sdk";
import { past } from "../../past.ts";

type Client = Pick<Flyby["client"], "getEvents">;
type Page = Awaited<ReturnType<Client["getEvents"]>>;
type Asked = Parameters<Client["getEvents"]>[0];

/** Reads a contract's events: first back to the newest `few`, or through `most` pages, and then only what came since. Oldest first, and
 * the last block's are given again. If it fails, the next look gives what this one would have. */
export function since<T>(client: Client, filters: Asked["filters"], read: (event: Page["events"][number]["event"]) => T | undefined, few = Infinity, most = Infinity) {
  let from: bigint | undefined;
  return async (): Promise<T[]> => {
    if (from === undefined) {
      // Before the others, or one that comes meanwhile would be missed.
      const now = await client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } });
      const found = await past(client, filters, read, (seen) => seen.length >= few, most);
      from = now.latestIndexedBlockHeight;
      return found.slice(0, few).reverse();
    }
    const found: T[] = [];
    let [cursor, newest]: [string | null, bigint | undefined] = [null, undefined];
    do {
      const page: Page = await client.getEvents(cursor ? { filters, cursor } : { filters, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: from } } });
      for (const { event } of page.events) {
        const one = read(event);
        if (one !== undefined) found.push(one);
      }
      newest ??= page.latestIndexedBlockHeight;
      cursor = page.nextCursor;
    } while (cursor);
    from = newest;
    return found;
  };
}
