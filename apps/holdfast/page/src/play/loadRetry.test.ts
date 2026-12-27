import { describe, expect, it } from "vitest";
import { loadRetry } from "./loadRetry.ts";

describe("a failed part load asked again", () => {
  it("in a 10-second outage at 60 frames a second: five retries a second apart, the first failure and the last reported", () => {
    const r = loadRetry();
    const reports: string[] = [];
    let retries = 0;
    const told = r.failed(0);
    if (told) reports.push(`${told} at 0`);
    for (let t = 0; t < 10_000; t += 1000 / 60)
      if (r.due(t)) {
        retries++;
        const k = r.failed(t);
        if (k) reports.push(`${k} at retry ${retries}`);
      }
    expect({ reports, retries }).toEqual({ reports: ["first at 0", "last at retry 5"], retries: 5 });
  });
  it("shared by several loads, tells its first and its last failure once each, and asks no more until a clear", () => {
    const r = loadRetry(1000, 1);
    expect([r.failed(0), r.failed(0), r.due(1000)]).toEqual(["first", false, true]);
    expect([r.failed(1500), r.failed(1500), r.wait, r.due(9000)]).toEqual(["last", false, Infinity, false]);
    r.clear();
    expect([r.wait, r.failed(9000)]).toEqual([1000, "first"]);
  });
  it("given a slow wait, goes on at that pace past its quick retries until it lands, the outage told once", () => {
    const r = loadRetry(1000, 2, 15_000),
      asks: number[] = [];
    expect(r.failed(0)).toBe("first");
    for (let t = 0; t <= 50_000; t += 500)
      if (r.due(t)) {
        asks.push(t);
        expect(r.failed(t)).toBe(false);
      }
    expect(asks).toEqual([1000, 2000, 17_000, 32_000, 47_000]);
    r.clear();
    expect([r.failed(60_000), r.due(61_000)]).toEqual(["first", true]);
  });
  it("waits a second after each failure, and a landed load or a new ask starts a fresh run", () => {
    const r = loadRetry();
    expect(r.due(5000)).toBe(false);
    r.failed(0);
    expect([r.due(999), r.due(1000), r.due(1001)]).toEqual([false, true, false]);
    r.clear();
    expect(r.failed(2000)).toBe("first");
  });
});
