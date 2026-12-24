import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { test } from "node:test";
import { isSigned } from "../src/signature.ts";

const require = createRequire(import.meta.resolve("@thruputchain/client"));
const { Point, verifyAsync } = await import(require.resolve("@noble/ed25519"));

const L = 2n ** 252n + 27742317777372353535851937790883648493n;

test("a signature is taken only from its key, for its message, and unchanged", async () => {
  for (let i = 0; i < 20; i++) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    const message = randomBytes(i * 30);
    const signature = sign(null, message, privateKey);
    assert(await isSigned(message, signature, key));
    assert(!await isSigned(Buffer.concat([message, Buffer.of(0)]), signature, key));
    assert(!await isSigned(message, signature, randomBytes(32)));
    assert(!await isSigned(message, signature.subarray(1), key));
    for (const at of [0, 31, 32, 63]) {
      const changed = Buffer.from(signature);
      changed[at]! ^= 1;
      assert(!await isSigned(message, changed, key), `byte ${at}`);
    }
    // The same number, one turn further round: another signature for the same call.
    const s = BigInt(`0x${Buffer.from(signature.subarray(32)).reverse().toString("hex")}`) + L;
    const again = Buffer.concat([signature.subarray(0, 32), Buffer.from(s.toString(16).padStart(64, "0"), "hex").reverse()]);
    assert(!await isSigned(message, again, key));
  }
});

test("keys and points that fit any message are refused", async () => {
  // Every multiple of a point of order eight, in each of its spellings.
  const eighth = Point.fromHex("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a");
  let point = Point.ZERO;
  const spellings: Buffer[] = [];
  for (let i = 0; i < 8; i++, point = point.add(eighth)) {
    assert(point.isSmallOrder());
    const bytes = Buffer.from(point.toBytes());
    spellings.push(bytes);
    const flipped = Buffer.from(bytes);
    flipped[31]! ^= 0x80;
    spellings.push(flipped);
  }
  const p = 2n ** 255n - 19n;
  for (const small of [0n, 1n]) spellings.push(Buffer.from((p + small).toString(16).padStart(64, "0"), "hex").reverse());
  const zero = Buffer.alloc(32);
  let loose = 0;
  for (const key of spellings) for (const r of spellings) {
    const signature = Buffer.concat([r, zero]);
    if (await verifyAsync(signature, Buffer.from("any"), key, { zip215: true })) loose++;
    assert(!await isSigned(Buffer.from("any"), signature, key));
  }
  assert(loose > 100, "None of these would have fooled anyone");
});
