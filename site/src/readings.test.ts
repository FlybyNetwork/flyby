import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("the explorer says what the pace means: stopped, resting, slowed to save room or measured", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return url.endsWith("/pulse.ts") ? { ...file, source: `import.meta.env = {}; ${file.source}` } : file;
    },
  });
  const parts = { b: { textContent: "" }, small: { textContent: "" } };
  const box = { querySelector: (part: keyof typeof parts) => parts[part] };
  Object.assign(globalThis, { document: { addEventListener() {}, querySelector: (name: string) => (name.includes("pace") ? box : null) }, matchMedia: () => new EventTarget() });
  const pulse = await import("./pulse.ts");
  let tell!: (s: object) => void;
  t.mock.module(new URL("./pulse.ts", import.meta.url).href, { namedExports: { ...pulse, onBlock() {}, onLedger() {}, onSession: (take: typeof tell) => (tell = take) } });
  (await import("./readings.ts")).showReadings();
  const note = (perSecond: number, freeGb = 100) => {
    tell({ block: 1, perSecond, status: { blockMs: 2, onDemand: true, freeGb } });
    return parts.small.textContent;
  };
  assert.deepEqual([note(0), note(0, 9), note(1.4), note(2, 9), note(84)], ["No new blocks", "No new blocks", "Resting. Any call wakes it", "Slowed down to save room", "Measured here"]);
});
