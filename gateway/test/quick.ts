import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Our built hub, except that its days have 5 ledgers and not 17,280. */
export function quickHub() {
  const real = readFileSync(new URL("../../contracts/stellar/flyby_hub.wasm", import.meta.url));
  // i32.const, and the number in as many bytes.
  const [day, five] = [Buffer.from([0x41, 0x80, 0x87, 0x01]), Buffer.from([0x41, 0x85, 0x80, 0x00])];
  const quick = Buffer.from(real);
  for (let at = -1; (at = real.indexOf(day, at + 1)) >= 0; ) five.copy(quick, at);
  assert(!quick.equals(real), "the wait is in the built hub");
  return { real, quick };
}
