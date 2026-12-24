import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import type { Client } from "@flyby/sdk";

type Page = Awaited<ReturnType<Client["getEvents"]>>;
export type EngineEvent = Page["events"][number];

/** The engine's limits for one query: 5 filters of 5 contracts each. */
const PER_FILTER = 5;
const PER_QUERY = 25;

export function groups<T>(items: T[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}

/** Every event of the contracts from block `from` up to and including `upTo`. */
export async function readEvents(client: Client, contracts: ContractAddress[], from: bigint) {
  const parts = await Promise.all(
    groups(contracts, PER_QUERY).map(async (group) => {
      const filters = groups(group, PER_FILTER).map((addresses) => ({ addresses }));
      const events: EngineEvent[] = [];
      let seen: bigint | undefined;
      let cursor: string | null = null;
      do {
        const page: Page = await client.getEvents(
          cursor
            ? { filters, cursor }
            : {
                filters,
                start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: from } },
              },
        );
        events.push(...page.events);
        seen ??= page.latestIndexedBlockHeight;
        cursor = page.nextCursor;
      } while (cursor);
      return { events, seen: seen ?? from - 1n };
    }),
  );
  const upTo = parts.map((p) => p.seen).reduce((a, b) => (a < b ? a : b));
  // Later pages may include newer blocks; those come again next time.
  const events = parts.flatMap((p) => p.events).filter((e) => e.blockHeight <= upTo);
  if (parts.length > 1) events.sort((a, b) => Number(a.blockHeight - b.blockHeight));
  return { events, upTo };
}

/** Calls `take` with each new event of the contracts, each contract's in order, until
 * stopped. Starts from the next block unless given one. */
export function tail(
  client: Client,
  contracts: () => ContractAddress[],
  everyMs: number,
  take: (events: EngineEvent[]) => void,
  onError: (error: unknown) => void,
  start?: bigint,
) {
  const stop = new AbortController();
  const done = (async () => {
    let from = start;
    while (!stop.signal.aborted) {
      try {
        // First, as whoever `contracts` names may be told that nothing from now on is missed.
        from ??= (await client.getChainTip()).blockHeight + 1n;
        const wanted = contracts();
        if (!wanted.length) {
          from = (await client.getChainTip()).blockHeight + 1n;
          await sleep(everyMs);
          continue;
        }
        const { events, upTo } = await readEvents(client, wanted, from);
        if (upTo >= from) from = upTo + 1n;
        if (events.length) take(events);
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
