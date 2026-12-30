import type { ContractAddress } from "@thruputchain/client";
import type { Client } from "@flyby/sdk";
import { FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";

/** Blocks less far ahead of this clock are nothing to wait for. */
const MOST_MS = 100;
const LOOK_MS = 100;
/** How often the engine is asked for its last block while nothing is wrong: a clock can jump ahead and back between two looks at it. */
const READ_MS = 3000;
/** No app of ours takes a bet at a price that looks older than this: Tapline's `STALE` is 0.5 seconds, and that of Up or down 0.7. */
export const OLDEST_MS = 2000;

/** The time of the last block, in milliseconds. */
export async function lastTime(client: Pick<Client, "getChainTip" | "getBlockByHeight">) {
  const { blockHeight } = await client.getChainTip();
  const last = await client.getBlockByHeight({ blockHeight });
  return last ? Number(BigInt(last.blockTimepoint) / 1_000_000n) : undefined;
}

/** When the newest price of a feed landed, by the time of its block in milliseconds. */
export async function landed(client: Client, feed: ContractAddress) {
  const { value } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
  return value ? Number(value.at / 1_000_000n) : undefined;
}

/** When the first price from `at` or later landed, both in milliseconds. */
export async function firstFrom(client: Client, feed: ContractAddress, at: number) {
  const { value } = await FlybyMoments.v0_1.first.view({ client, address: feed, args: { at: BigInt(at) * 1_000_000n } });
  return value ? Number(value.quote.at / 1_000_000n) : undefined;
}

/** Whether each of the feeds has a price from a block after `since`. */
export const allTook = async (client: Client, feeds: ContractAddress[], since: number) =>
  (await Promise.all(feeds.map((feed) => landed(client, feed)))).every((at) => at !== undefined && at > since);

/** The time of blocks never goes back. If this computer's clock is set back, it stands still until the clock is there again: the feeds take
 * no price meanwhile, and no contract can see that the one it has is old. So whoever knows better must not call until each feed has a new one,
 * or the old one looks old. `read` gives the time of the last block in milliseconds, and `isTaken` whether each feed has a price from after a
 * time in blocks. */
export async function catchUp(read: () => Promise<number | undefined>, isTaken: (since: number) => Promise<boolean>, onError: (error: unknown) => void) {
  /** No block is from later than this. Not known until the engine has said it once. */
  let last: number | undefined;
  // The clock may have been set back before this gateway began, and be there again only just now.
  let waits = true, isBusy = false, readAt = -Infinity;
  /** Whether the engine has said it since the wait began. */
  let isRead = false;
  const ms = () => {
    if (last === undefined) return waits ? LOOK_MS : 0;
    const left = last - Date.now(), was = waits;
    waits = left > (was ? -OLDEST_MS : MOST_MS);
    if (waits && !was) isRead = false;
    return waits ? Math.max(left, LOOK_MS) : 0;
  };
  const look = async () => {
    if (!ms() && last !== undefined) last = Math.max(last, Date.now());
    if (isBusy || (!waits && last !== undefined && performance.now() - readAt < READ_MS)) return;
    isBusy = true;
    try {
      if (waits && isRead && last! <= Date.now()) {
        if (await isTaken(last!)) waits = last! > Date.now();
        return;
      }
      const at = await read();
      if (at === undefined) return;
      [last, isRead, readAt] = [at, true, performance.now()];
    } finally {
      isBusy = false;
    }
  };
  await look().catch(onError);
  const looking = setInterval(() => void look().catch(onError), LOOK_MS);
  return {
    /** For how long nobody may call at the least, or 0. */
    ms,
    stop: () => clearInterval(looking),
  };
}
