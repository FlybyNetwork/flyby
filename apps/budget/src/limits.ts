import { PRICE } from "./shop.ts";

const MINUTE_MS = 60_000n;

interface Program { per_minute: bigint; full_at: bigint }

/** How many purchases can be made at this moment, by the limit of each program as `pay` in contract/src/lib.rs counts it and by what is
 * left for all, and in how many milliseconds there's one more. */
export function ready({ programs, left }: { programs: readonly Program[]; left: bigint }, now: number) {
  const most = Number(left / PRICE), nexts: number[] = [];
  let sum = 0;
  for (const { per_minute, full_at } of programs) {
    const wait = BigInt(Math.max(0, Math.ceil(Number(full_at / 1_000_000n) - now)));
    const count = wait < MINUTE_MS ? per_minute * (MINUTE_MS - wait) / (MINUTE_MS * PRICE) : 0n;
    sum += Number(count);
    if ((count + 1n) * PRICE > per_minute) continue;
    const takes = ((count + 1n) * PRICE * MINUTE_MS + per_minute - 1n) / per_minute;
    nexts.push(Number(wait + takes - MINUTE_MS));
  }
  return { count: Math.min(sum, most), next: sum < most && nexts.length ? Math.min(...nexts) : undefined };
}
