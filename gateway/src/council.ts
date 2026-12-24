// Asks the council, whose members run every block again by themselves, to sign too.

import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import type { Bundle, CashOut } from "./stellar.ts";
import { toText } from "./text.ts";

export interface Council {
  /** How many must sign on Stellar, the operator included. */
  threshold: number;
  /** In the order the hub knows them, from signer 1 on. */
  members: { url: string; key: string }[];
}

/** What a member is asked to agree with. */
export type Claim = { bundle: Bundle } | { out: CashOut };

/** A member may have to catch up first. */
const ANSWER_MS = 15_000;

/** The signatures that are needed besides the operator's, in the order the hub wants them. */
export async function askCouncil({ threshold, members }: Council, claim: Claim, message: Uint8Array, signal?: AbortSignal) {
  const missing = threshold - 1;
  const body = toText(claim);
  const signatures: { signer: number; signature: Buffer }[] = [];
  const refusals: string[] = [];
  const enough = new AbortController();
  const until = AbortSignal.any([enough.signal, AbortSignal.timeout(ANSWER_MS), ...(signal ? [signal] : [])]);
  await Promise.all(
    members.map(async ({ url, key }, i) => {
      try {
        const answer = await fetch(new URL("sign", url), { method: "POST", body, signal: until });
        const { signature, error } = await answer.json() as { signature?: string; error?: string };
        if (!signature) throw new Error(error);
        const raw = Buffer.from(signature, "base64");
        if (!Keypair.fromPublicKey(key).verify(message, raw)) throw new Error("signed something else");
        signatures.push({ signer: i + 1, signature: raw });
        if (signatures.length >= missing) enough.abort();
      } catch (e) {
        refusals.push(`${url}: ${e instanceof Error ? e.message : e}`);
      }
    }),
  );
  signal?.throwIfAborted();
  if (signatures.length < missing) {
    throw new Error(`Only ${signatures.length + 1} of ${threshold} signatures; ${refusals.join("; ")}`);
  }
  return signatures.sort((a, b) => a.signer - b.signer).slice(0, missing);
}

/** Asks each for the key it signs with, which the hub then keeps for good. */
export async function meetCouncil(urls: string[], threshold: number): Promise<Council> {
  if (!(threshold >= 1 && threshold <= urls.length + 1)) {
    throw new Error(`${threshold} signatures cannot come from ${urls.length + 1} signers`);
  }
  const members = await Promise.all(urls.map(async (given) => {
    const url = given.replace(/\/*$/, "/");
    for (let tries = 60; ; tries--) {
      try {
        const { key } = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json() as { key: string };
        Keypair.fromPublicKey(key);
        return { url, key };
      } catch (e) {
        if (tries <= 0) throw new Error(`The council member at ${url} does not answer`, { cause: e });
        await sleep(1000);
      }
    }
  }));
  return { threshold, members };
}
