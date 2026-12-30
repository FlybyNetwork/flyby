import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Our built hub, except that its days have 5 ledgers and not 17,280, or as many as given. */
export function quickHub(ledgers = 5) {
  const real = readFileSync(new URL("../../contracts/stellar/flyby_hub.wasm", import.meta.url));
  // i32.const, and the number in as many bytes.
  const written = (n: number) => Buffer.from([0x41, (n & 0x7f) | 0x80, ((n >> 7) & 0x7f) | 0x80, n >> 14]);
  const [day, short] = [written(17_280), written(ledgers)];
  const quick = Buffer.from(real);
  for (let at = -1; (at = real.indexOf(day, at + 1)) >= 0; ) short.copy(quick, at);
  assert(!quick.equals(real), "the wait is in the built hub");
  return { real, quick };
}
