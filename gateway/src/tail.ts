import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import type { Client } from "@flyby/sdk";

type Page = Awaited<ReturnType<Client["getEvents"]>>;
export type EngineEvent = Page["events"][number];

/** The engine's limits for one query: 5 filters of 5 contracts each. */
export const PER_FILTER = 5;
const FILTERS = 5;
const PER_PAGE = 200;
/** One read stops at the end of a block after this many, whoever makes more meanwhile. */
const MOST_AT_ONCE = 5000;

export function groups<T>(items: T[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}

export type Filter = Parameters<Client["getEvents"]>[0]["filters"][number];
export const allOf = (contracts: ContractAddress[]): Filter[] =>
  groups(contracts, PER_FILTER).map((addresses) => ({ addresses }));

/** How many seconds ago the chain made the first block, of those looked at, that isn't in the engine's index of events.
 * Until it is, nobody hears of a cash-out in it, so nothing else says that one waits. */
export function indexLag(client: Pick<Client, "getEvents" | "getChainTip">) {
  let missing: { height: bigint; at: number }[] = [];
  return {
    async look() {
      const { blockHeight: height } = await client.getChainTip();
      if (height > (missing.at(-1)?.height ?? -1n)) missing.push({ height, at: performance.now() });
      const filters = allOf([new Uint8Array(32) as ContractAddress]);
      const start = { order: "ascending", anchor: { kind: "atHeight", blockHeight: 0n } } as const;
      const { latestIndexedBlockHeight } = await client.getEvents({ filters, start, limit: 1 });
      missing = missing.filter((seen) => seen.height > latestIndexedBlockHeight);
    },
    seconds: () => (missing[0] ? Math.floor((performance.now() - missing[0].at) / 1000) : 0),
  };
}

/** Every event that fits a filter, in whole blocks from `from` up to and including `upTo`,
 * which is before the newest one, `tip`, if there are very many. */
export async function readEvents(client: Client, wanted: Filter[], from: bigint) {
  const parts = await Promise.all(
    groups(wanted, FILTERS).map(async (filters) => {
      const events: EngineEvent[] = [];
      let seen: bigint | undefined;
      let tip: bigint | undefined;
      let cursor: string | null = null;
      do {
        const page: Page = await client.getEvents(
          cursor
            ? { filters, limit: PER_PAGE, cursor }
            : {
                filters,
                limit: PER_PAGE,
                start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: from } },
              },
        );
        events.push(...page.events);
        seen = tip ??= page.latestIndexedBlockHeight;
        cursor = page.nextCursor;
        const last = events.at(-1)?.blockHeight ?? 0n;
        // More of the block `last` may follow, but none of one before it.
        if (last > tip) break;
        if (cursor && events.length >= MOST_AT_ONCE && last > events[0]!.blockHeight) {
          seen = last - 1n;
          break;
        }
      } while (cursor);
      return { events, seen: seen ?? from - 1n, tip: tip ?? from - 1n };
    }),
  );
  const least = (all: bigint[]) => all.reduce((a, b) => (a < b ? a : b));
  const upTo = least(parts.map((p) => p.seen));
  // Later pages may include newer blocks; those come again next time.
  const events = parts.flatMap((p) => p.events).filter((e) => e.blockHeight <= upTo);
  if (parts.length > 1) events.sort((a, b) => Number(a.blockHeight - b.blockHeight));
  return { events, upTo, tip: least(parts.map((p) => p.tip)) };
}

/** While nobody wants an event, only the newest block is asked for, this often. */
export const UNWANTED_MS = 20;

/** Waits for more than was read: the `newest` block was asked for `age` milliseconds ago. */
export type Rest = (age: number, newest: bigint, isWanted: boolean) => Promise<unknown>;

/** Rests until the next block is nearly due and then looks for it often, which finds it as soon as
 * looking all the time would. A block that stays out is looked for every `lateMs`. */
export const byBlock = (blockMs: number, lateMs: number) => (age: number) =>
  age < 0.7 * blockMs ? 0.7 * blockMs - age : age < 2 * blockMs ? 1 : lateMs;

/** Calls `take` with each new event that fits a filter, each contract's in order, until
 * stopped. Starts from the next block unless given one. `filters` hears up to which block
 * the events were told, as it is asked before each read. `rest` is what to do between
 * reads, or for how many milliseconds to do nothing. */
export function tail(
  client: Client,
  filters: (told: bigint) => Filter[],
  rest: number | Rest,
  take: (events: EngineEvent[], behind: boolean) => void,
  onError: (error: unknown) => void,
  start?: bigint,
) {
  const stop = new AbortController();
  const done = (async () => {
    // Whoever calls has what this returns before `filters` asks for it.
    await undefined;
    let from = start;
    let newest = -1n;
    let found = Number.NEGATIVE_INFINITY;
    while (!stop.signal.aborted) {
      try {
        // First, as whoever `filters` names may be told that nothing from now on is missed.
        from ??= (await client.getChainTip()).blockHeight + 1n;
        const wanted = filters(from - 1n);
        if (!wanted.length) {
          const asked = performance.now();
          const { blockHeight } = await client.getChainTip();
          from = blockHeight + 1n;
          await (typeof rest === "number" ? sleep(UNWANTED_MS) : rest(performance.now() - asked, blockHeight, false));
          continue;
        }
        const asked = performance.now();
        const { events, upTo, tip } = await readEvents(client, wanted, from);
        // One that is behind has blocks to read, however new the newest is.
        if (tip > newest && upTo === tip) [newest, found] = [tip, asked];
        if (upTo >= from) from = upTo + 1n;
        if (events.length) take(events, upTo < tip);
      } catch (e) {
        onError(e);
        await sleep(200);
      }
      await (typeof rest === "number" ? sleep(rest) : rest(performance.now() - found, from ? from - 1n : -1n, true));
    }
  })();
  return async () => {
    stop.abort();
    await done;
  };
}
