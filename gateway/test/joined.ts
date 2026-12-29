import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { Seen } from "../src/member.ts";

/** Leaves the folder as one that has joined the session. */
export function joined(dir: string, status: object) {
  new Seen(join(dir, "seen.db")).close();
  writeFileSync(join(dir, "key.json"), JSON.stringify({ signer: randomBytes(32).toString("hex") }));
  writeFileSync(join(dir, "session.json"), JSON.stringify({ signer: Keypair.random().publicKey(), code: {}, ...status }));
}
