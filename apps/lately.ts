import type { Flyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import type { ContractAddress } from "@thruputchain/client";

/** What a feed kept of the seconds before `at`, a time on the session in milliseconds: the middle of each `every`
 * seconds, oldest first. */
export async function lately(client: Flyby["client"], feed: ContractAddress, at: number, seconds: number, every = 1) {
  const now = Math.floor(at / 1000);
  const starts = Array.from({ length: Math.floor(seconds / every) }, (_, i) => now - (i + 1) * every).reverse();
  const ranges = await Promise.all(starts.map(async (from) => {
    const args = { from: BigInt(from), seconds: BigInt(every) };
    const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args });
    return value && { at: (from + every / 2) * 1000, price: (Number(value.low) + Number(value.high)) / 2e8 };
  }));
  return ranges.filter((r) => !!r);
}
