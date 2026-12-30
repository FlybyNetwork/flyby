import { type Flyby, oldestKept } from "@flyby/sdk";

type Client = Pick<Flyby["client"], "getEvents">;
type Page = Awaited<ReturnType<Client["getEvents"]>>;
type Asked = Parameters<Client["getEvents"]>[0];

/** The most that the engine gives at once. */
const PER_PAGE = 200;

/** Reads a contract's events: first back to the newest `few`, or through `most` pages, or all from block `after` on or of the last
 * `blocks`, whichever is less, and then only what came since. Oldest first, and the last block's are given again. If a page fails, the next
 * look goes on from it. The engine looks through 1,000 events a page, whoever they are of. `look.upTo` is the block before the last that was
 * read, which can't get any more. If the session has let the block go that it should begin with, the next look begins with the oldest
 * there is, and `gone` is told which weren't seen. */
export function since<T>(client: Client, filters: Asked["filters"], read: (event: Page["events"][number]["event"], block: bigint) => T | undefined, { few = Infinity, most = Infinity, blocks, after, gone }: { few?: number; most?: number; blocks?: bigint; after?: bigint; gone?: (from: bigint, until: bigint) => void }) {
  /** Where the look before this one ended, and where this one will. */
  let [from, until]: (bigint | undefined)[] = [];
  let [cursor, pages, found]: [string | null, number, T[]] = [null, 0, []];
  /** The block of the last event that this look, from `from` on, has read. */
  let last: bigint | undefined;
  async function look() {
    // Before the others, or one that comes meanwhile would be missed.
    if (from === undefined) {
      until ??= (await client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } })).latestIndexedBlockHeight;
      if (blocks !== undefined) from = until > blocks ? until - blocks : 0n;
      // A session that lost its last blocks may not be as far any more.
      if (after !== undefined && after > (from ?? -1n)) from = after < until ? after : until;
    }
    const isFirst = from === undefined;
    const start = isFirst ? { order: "descending", anchor: { kind: "atEnd" } } as const : { order: "ascending", anchor: { kind: "atHeight", blockHeight: from! } } as const;
    do {
      const page: Page = await client.getEvents({ filters, limit: PER_PAGE, ...(cursor ? { cursor } : { start }) }).catch((e) => {
        const oldest = oldestKept(e);
        const isGone = oldest !== undefined && from !== undefined && oldest > from;
        // It may be the place that is no good any more. What was read before a gap is not read again, so it stays.
        if (cursor && (oldest !== undefined || e?.context?.kind === "invalidCursor")) [cursor, pages, found, last] = isGone ? [null, 0, found, last] : [null, 0, [], undefined];
        // The next look goes further than this one, whose end may be gone as well.
        if (oldest !== undefined) until = undefined;
        if (isGone) {
          gone?.(last ?? from!, oldest!);
          [from, last] = [oldest, undefined];
        }
        throw e;
      });
      for (const { event, blockHeight } of page.events) {
        const one = read(event, blockHeight);
        if (one !== undefined) found.push(one);
      }
      last = page.events.at(-1)?.blockHeight ?? last;
      until ??= page.latestIndexedBlockHeight;
      cursor = page.nextCursor;
      pages++;
    } while (cursor && (!isFirst || (found.length < few && pages < most)));
    const all = isFirst ? found.slice(0, few).reverse() : found;
    next.upTo = until! - 1n;
    [from, until, cursor, pages, found, last] = [until, undefined, null, 0, [], undefined];
    return all;
  }
  let looking: Promise<T[]> | undefined;
  const next = () => (looking ??= look().finally(() => { looking = undefined; }));
  next.upTo = undefined as bigint | undefined;
  return next;
}
