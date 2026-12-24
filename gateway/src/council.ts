// Asks the council, whose members run every block again by themselves, to sign too.

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { type Bundle, type CashOut, Refused } from "./stellar.ts";
import { toText } from "./text.ts";

export interface Council {
  /** How many must sign on Stellar, the operator included. */
  threshold: number;
  /** In the order the hub knows them, from signer 1 on. */
  members: { url: string; key: string }[];
}

/** What a member is asked to agree with. */
export type Claim = { bundle: Bundle } | { out: CashOut };

/** The longest question a member reads. */
export const MOST_BODY = 1_000_000;
/** A member may have to catch up first. */
const ANSWER_MS = 15_000;

/** What the operator signs so that a member listens: anyone can reach it, and looking into a
 * question takes time. No message of the hub's begins like this. */
export const question = (body: string) => Buffer.from(`flyby question ${createHash("sha256").update(body).digest("hex")}`);
export const ASKED_BY = "x-flyby-operator";

/** The signatures that are needed besides the operator's, in the order the hub wants them. */
export async function askCouncil(
  { threshold, members }: Council, operator: Keypair, claim: Claim, message: Uint8Array, signal?: AbortSignal,
) {
  const missing = threshold - 1;
  const body = toText(claim);
  if (missing > 0 && body.length > MOST_BODY) throw new Refused("It is too large for the council");
  const headers = { [ASKED_BY]: Buffer.from(operator.sign(question(body))).toString("base64") };
  const signatures: { signer: number; signature: Buffer }[] = [];
  const refusals: string[] = [];
  const enough = new AbortController();
  const until = AbortSignal.any([enough.signal, AbortSignal.timeout(ANSWER_MS), ...(signal ? [signal] : [])]);
  await Promise.all(
    members.map(async ({ url, key }, i) => {
      try {
        const answer = await fetch(new URL("sign", url), { method: "POST", headers, body, signal: until });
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

/** The block that enough of them have come to, if enough of them are at work. */
export async function reachedBy({ threshold, members }: Council) {
  const heights = await Promise.all(members.map(async ({ url }) => {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(2000) });
      const { state, block } = await answer.json() as { state: string; block: number };
      return state === "watching" ? block : undefined;
    } catch {
      return undefined;
    }
  }));
  return heights.filter((h) => h !== undefined).sort((a, b) => b - a)[threshold - 2];
}

const place = (url: string) => url.replace(/\/*$/, "/");

export function isCouncil({ threshold, members }: Council, asked: { urls: string[]; threshold: number }) {
  return threshold === asked.threshold && members.map((m) => m.url).join() === asked.urls.map(place).join();
}

/** The fewest signatures the hub takes, the operator's included: any two sets of signers
 * share two members, so an operator needs two of them to have two histories signed. */
export const leastThreshold = (members: number) => Math.min(members + 1, Math.ceil(members / 2) + 2);

/** Asks each for the key it signs with, which the hub then keeps for good. */
export async function meetCouncil(urls: string[], threshold: number): Promise<Council> {
  const [least, most] = [leastThreshold(urls.length), urls.length + 1];
  if (!(threshold >= least && threshold <= most)) {
    throw new Error(`The threshold counts the operator, so with ${urls.length} members it is from ${least} to ${most}, not ${threshold}`);
  }
  const members = await Promise.all(urls.map(async (given) => {
    const url = place(given);
    for (let tries = 60; ; tries--) {
      try {
        const { key, hub } = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json() as { key: string; hub?: string };
        Keypair.fromPublicKey(key);
        return { url, key, hub };
      } catch (e) {
        if (tries <= 0) throw new Error(`The council member at ${url} does not answer`, { cause: e });
        await sleep(1000);
      }
    }
  }));
  for (const { url, hub } of members) {
    // It would never sign for this one, and the hub keeps its signers for good.
    if (hub) throw new Error(`The council member at ${url} watches another session. Start it with an empty folder; it may keep its key.json`);
  }
  return { threshold, members: members.map(({ url, key }) => ({ url, key })) };
}
