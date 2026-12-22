import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import type { Client } from "@flyby/sdk";

type Page = Awaited<ReturnType<Client["getEvents"]>>;
export type EngineEvent = Page["events"][number];

/** Calls `take` with each new event of the contracts, in order, until stopped. Starts from
 * the next block unless given one. */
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
        const filters = contracts().map((address) => ({ addresses: [address] }));
        if (!filters.length || from === undefined) {
          from = (await client.getChainTip()).blockHeight + 1n;
          await sleep(everyMs);
          continue;
        }
        let cursor: string | null = null;
        let seen: bigint | undefined;
        const events: EngineEvent[] = [];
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
        // Later pages may include blocks newer than `seen`; those come again next time.
        const upTo = seen;
        const ready = events.filter((e) => e.blockHeight <= upTo);
        if (upTo >= from) from = upTo + 1n;
        if (ready.length) take(ready);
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
