import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";

const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
interface Told { isRequest: boolean; topics: { app: Uint8Array }; fields: { tag: bigint; count: bigint; value?: Uint8Array }; block: number }
let take: (events: Told[]) => Promise<void>;
const checked: bigint[][] = [];
mock.module("@flyby/sdk", { namedExports: { ...sdk,
  openFlyby: async () => ({ status: { random: "11111111111111111111111111111111" }, follow: (options: { take: typeof take }) => { take = options.take; } }),
  checkRandom: async (asked: Told, answered: Told) => (checked.push([asked.fields.count, answered.fields.count]), answered.fields.value![0] === 1),
} });
mock.method(FlybyRandom.v0_1.key, "view", async () => ({ value: new Uint8Array(64) }));
mock.method(RandomRequestEvent, "decode", ((e: Told) => (e.isRequest ? e : undefined)) as never);
mock.method(RandomEvent, "decode", ((e: Told) => (e.isRequest ? undefined : e)) as never);
mock.module("./pulse.ts", { namedExports: { GATEWAY: "" } });
mock.module("./entries.ts", { namedExports: { row: (texts: string[]) => ({ texts }), short: (text: string) => text } });
const { showDraws } = await import("./draws.ts");

test("a value is checked against its own request, and one whose request was not seen is left out", async () => {
  const lines: { texts: string[] }[] = [];
  await showDraws({ children: lines, replaceChildren() {}, prepend: (line: typeof lines[number]) => lines.unshift(line) } as never);
  const app = new Uint8Array(32);
  const asks = (count: bigint) => ({ isRequest: true, topics: { app }, fields: { tag: 7n, count }, block: 1 });
  const gives = (count: bigint, first = 1) => ({ isRequest: false, topics: { app }, fields: { tag: 7n, count, value: new Uint8Array(32).fill(first) }, block: 2 });
  await take([gives(1n)]);
  // The line was down for the second answer and the third request.
  await take([asks(2n), gives(3n)]);
  assert.deepEqual([checked, lines.length], [[], 0], "it says nothing of a value it can't check");
  await take([asks(4n), gives(4n), asks(5n), gives(5n, 2)]);
  assert.deepEqual(checked, [[4n, 4n], [5n, 5n]]);
  assert.deepEqual(lines.map(({ texts }) => texts[2]), ["Not the value it should have", "Fits its request and the key"]);
});
