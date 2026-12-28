import type { Flyby } from "@flyby/sdk";

type Client = Pick<Flyby["client"], "getEvents">;
type Page = Awaited<ReturnType<Client["getEvents"]>>;
type Asked = Parameters<Client["getEvents"]>[0];

/** The most that the engine gives at once. */
const PER_PAGE = 200;

/** Reads a contract's events: first back to the newest `few`, or through `most` pages, or all of the last `blocks`, and then only what
 * came since. Oldest first, and the last block's are given again. If a page fails, the next look goes on from it. */
export function since<T>(client: Client, filters: Asked["filters"], read: (event: Page["events"][number]["event"], block: bigint) => T | undefined, { few = Infinity, most = Infinity, blocks }: { few?: number; most?: number; blocks?: bigint }) {
  /** Where the look before this one ended, and where this one will. */
  let [from, until]: (bigint | undefined)[] = [];
  let [cursor, pages, found]: [string | null, number, T[]] = [null, 0, []];
  async function look() {
    // Before the others, or one that comes meanwhile would be missed.
    if (from === undefined) {
      until ??= (await client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } })).latestIndexedBlockHeight;
      if (blocks !== undefined) from = until > blocks ? until - blocks : 0n;
    }
    const isFirst = from === undefined;
    const start = isFirst ? { order: "descending", anchor: { kind: "atEnd" } } as const : { order: "ascending", anchor: { kind: "atHeight", blockHeight: from! } } as const;
    do {
      const page: Page = await client.getEvents({ filters, limit: PER_PAGE, ...(cursor ? { cursor } : { start }) }).catch((e) => {
        // It may be the place that is no good any more.
        if (cursor && e?.context?.kind === "invalidCursor") [cursor, pages, found] = [null, 0, []];
        throw e;
      });
      for (const { event, blockHeight } of page.events) {
        const one = read(event, blockHeight);
        if (one !== undefined) found.push(one);
      }
      until ??= page.latestIndexedBlockHeight;
      cursor = page.nextCursor;
      pages++;
    } while (cursor && (!isFirst || (found.length < few && pages < most)));
    const all = isFirst ? found.slice(0, few).reverse() : found;
    [from, until, cursor, pages, found] = [until, undefined, null, 0, []];
    return all;
  }
  let looking: Promise<T[]> | undefined;
  return () => (looking ??= look().finally(() => { looking = undefined; }));
}
