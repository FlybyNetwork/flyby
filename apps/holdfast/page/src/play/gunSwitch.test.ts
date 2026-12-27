import { describe, expect, it } from "vitest";
import { gunSwitch } from "./gunSwitch.ts";

describe("gunSwitch", () => {
  it("switches the first-person gun before the third-person fit, and still when that fit throws", () => {
    const order: string[] = [],
      reported: unknown[] = [];
    const sw = gunSwitch((e) => reported.push(e));
    sw.equip(
      () => order.push("first"),
      () => {
        order.push("third");
        throw new Error("Preview has no supporting surface");
      },
    );
    expect(order).toEqual(["first", "third"]);
    expect(reported.map(String)).toEqual(["Error: Preview has no supporting surface"]);
  });

  it("tries a failed third-person fit once more, then reports again and gives up", () => {
    let tries = 0;
    const reported: unknown[] = [];
    const sw = gunSwitch((e) => reported.push(e));
    sw.equip(
      () => {},
      () => {
        tries++;
        throw new Error("no surface");
      },
    );
    expect(sw.retry()).toBe(true);
    expect(sw.retry()).toBe(false);
    expect(tries).toBe(2);
    expect(reported).toHaveLength(2);
  });

  it("retries nothing after a fit that took, or after a newer switch", () => {
    let failed = 0,
      took = 0;
    const sw = gunSwitch(() => {});
    sw.equip(
      () => {},
      () => {
        took++;
      },
    );
    expect(sw.retry()).toBe(false);
    sw.equip(
      () => {},
      () => {
        failed++;
        throw new Error("x");
      },
    );
    sw.equip(
      () => {},
      () => {
        took++;
      },
    );
    expect(sw.retry()).toBe(false);
    expect([failed, took]).toEqual([1, 2]);
  });
});
