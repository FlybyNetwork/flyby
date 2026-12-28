import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMapPicture } from "./mapPicture.ts";

describe("the map picture's list of squares", () => {
  const errors: unknown[] = [],
    heard = (e: unknown) => {
      errors.push(e);
    };
  beforeEach(() => {
    errors.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    process.on("unhandledRejection", heard);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.off("unhandledRejection", heard);
  });
  const answers = (...ok: boolean[]) => {
    const ask = vi.fn(async () => {
      const good = ok.length > 1 ? ok.shift()! : ok[0];
      return { ok: good, status: good ? 200 : 503, json: async () => ({ tiles: [] }) };
    });
    vi.stubGlobal("fetch", ask);
    return ask;
  };
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise((r) => setImmediate(r));
  };

  it("is asked again after a failure, told as one page error, and is ready once", async () => {
    const ask = answers(false, false, true),
      ready = vi.fn();
    loadMapPicture(ready);
    await wait(500);
    expect([ask.mock.calls.length, ready.mock.calls.length, errors.length]).toEqual([1, 0, 1]);
    await wait(10_000);
    expect([ask.mock.calls.length, ready.mock.calls.length, errors.length]).toEqual([3, 1, 1]);
  });
  it("is asked for slowly past the quick retries until it is here, the outage one page error", async () => {
    const ask = answers(false),
      ready = vi.fn();
    loadMapPicture(ready);
    for (let t = 0; t < 60; t++) await wait(1000);
    expect([ask.mock.calls.length, errors.length]).toEqual([9, 1]);
    ask.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ tiles: [] }) }));
    for (let t = 0; t < 60; t++) await wait(1000);
    expect([ask.mock.calls.length, ready.mock.calls.length, errors.length]).toEqual([10, 1, 1]);
  });
});
