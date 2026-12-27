import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { lately } from "./lately.ts";

test("the seconds before a time are read once each, oldest first, without those that had no price", async () => {
  const kept = new Map([[97, 3n], [98, 4n], [99, 8n], [100, 9n]].map(([second, price]) => [second, BigInt(price!) * 100_000_000n]));
  mock.method(FlybyFeed.v0_1.range, "view", async ({ args }: { args: { from: bigint; seconds: bigint } }) => {
    const found = Array.from({ length: Number(args.seconds) }, (_, i) => kept.get(Number(args.from) + i)).filter((p) => p !== undefined).toSorted((a, b) => Number(a - b));
    return { value: found.length ? { low: found[0], high: found.at(-1) } : null };
  });
  const read = (seconds: number, every?: number) => lately({} as never, {} as never, 100_900, seconds, every);
  assert.deepEqual(await read(5), [{ at: 97_500, price: 3 }, { at: 98_500, price: 4 }, { at: 99_500, price: 8 }]);
  assert.deepEqual(await read(6, 3), [{ at: 98_500, price: 5.5 }]);
});
