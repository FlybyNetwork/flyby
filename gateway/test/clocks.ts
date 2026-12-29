import type { TestContext } from "node:test";

/** Both clocks go by the mocked time from here on: the computer's, and the one that nobody sets. Gives back what sets the first alone. */
export function bothClocks(t: TestContext) {
  let off = 0;
  const now = Date.now;
  t.mock.method(performance, "now", () => now());
  t.mock.method(Date, "now", () => now() + off);
  return (ms: number) => void (off += ms);
}
