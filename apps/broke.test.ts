import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { broke } from "./broke.ts";

test("a record is asked for until it is home, however late, or until Stellar says that it breaks its terms", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const isRefused of [true, false]) {
    let [asked, isHome, said] = [0, false, undefined as boolean | undefined];
    void broke(async () => {
      if (++asked === 2) throw new Error("Stellar is busy");
      return { over: isHome };
    }, async () => !isRefused || asked < 20).then((it) => { said = it; });
    const pass = async (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        await turn();
        t.mock.timers.tick(1000);
      }
      await turn();
    };
    await pass(55);
    assert.deepEqual([asked, said], [12, undefined]);
    // Then more slowly, for an hour here.
    await pass(3600);
    assert.deepEqual([asked, said], isRefused ? [20, true] : [72, undefined]);
    isHome = true;
    await pass(60);
    assert.deepEqual([asked, said], isRefused ? [20, true] : [73, false]);
    await pass(120);
    assert.equal(asked, isRefused ? 20 : 73);
  }
});
