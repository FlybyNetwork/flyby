import { describe, expect, it } from "vitest";
import { earlyFetches } from "./early.ts";

const counted = () => {
  const calls = new Map<string, number>();
  const get =
    (key: string, fail = false) =>
    () => {
      calls.set(key, (calls.get(key) ?? 0) + 1);
      return fail ? Promise.reject(new Error(`${key} is missing`)) : Promise.resolve(`${key} bytes`);
    };
  return { calls, get };
};

describe("earlyFetches", () => {
  it("hands an early fetch to the loader: one fetch, the same promise", async () => {
    const f = earlyFetches<string>(),
      n = counted();
    f.start("a", n.get("a"));
    f.start("a", n.get("a"));
    const p = f.take("a", n.get("a"));
    expect(await p).toBe("a bytes");
    expect(n.calls.get("a")).toBe(1);
  });

  it("fetches what was not started, once a take, and starts nothing already taken", async () => {
    const f = earlyFetches<string>(),
      n = counted();
    expect(await f.take("b", n.get("b"))).toBe("b bytes");
    f.start("b", n.get("b"));
    expect(n.calls.get("b")).toBe(1);
    expect(await f.take("b", n.get("b"))).toBe("b bytes");
    expect(n.calls.get("b")).toBe(2);
  });

  it("drops a failed early fetch: the loader fetches again and its failure is the one seen", async () => {
    const f = earlyFetches<string>(),
      n = counted();
    f.start("c", n.get("c", true));
    await new Promise((done) => setTimeout(done, 0));
    await expect(f.take("c", n.get("c", true))).rejects.toThrow("c is missing");
    expect(n.calls.get("c")).toBe(2);
  });

  it("a take while the early fetch is under way gets its result, failure included", async () => {
    const f = earlyFetches<string>(),
      n = counted();
    f.start("d", n.get("d", true));
    await expect(f.take("d", n.get("d"))).rejects.toThrow("d is missing");
    expect(n.calls.get("d")).toBe(1);
  });
});
