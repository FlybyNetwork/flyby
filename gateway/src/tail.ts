import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import type { Client } from "@flyby/sdk";

type Page = Awaited<ReturnType<Client["getEvents"]>>;
export type EngineEvent = Page["events"][number];

/** The engine's limits for one query: 5 filters of 5 contracts each. */
const PER_FILTER = 5;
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

/** Calls `take` with each new event that fits a filter, each contract's in order, until
 * stopped. Starts from the next block unless given one. `filters` hears up to which block
 * the events were told, as it is asked before each read. */
export function tail(
  client: Client,
  filters: (told: bigint) => Filter[],
  everyMs: number,
  take: (events: EngineEvent[], behind: boolean) => void,
  onError: (error: unknown) => void,
  start?: bigint,
) {
  const stop = new AbortController();
  const done = (async () => {
    // Whoever calls has what this returns before `filters` asks for it.
    await undefined;
    let from = start;
    while (!stop.signal.aborted) {
      try {
        // First, as whoever `filters` names may be told that nothing from now on is missed.
        from ??= (await client.getChainTip()).blockHeight + 1n;
        const wanted = filters(from - 1n);
        if (!wanted.length) {
          from = (await client.getChainTip()).blockHeight + 1n;
          await sleep(everyMs);
          continue;
        }
        const { events, upTo, tip } = await readEvents(client, wanted, from);
        if (upTo >= from) from = upTo + 1n;
        if (events.length) take(events, upTo < tip);
      } catch (e) {
        onError(e);
        await sleep(200);
      }
      await sleep(everyMs);
    }
  })();
  return async () => {
    stop.abort();
    await done;
  };
}
