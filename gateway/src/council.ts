// Asks the council, whose members run every block again by themselves, to sign too.

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { type Bundle, type CashOut, Refused } from "./stellar.ts";
import { isSigned } from "./signature.ts";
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
/** Too few signed. They may only have to catch up, or to come. */
export class Behind extends Error {}
/** A member may have to catch up first. */
const ANSWER_MS = 15_000;
/** Once enough have said where they are, the others are given this much longer: one of them may be further. */
const OTHERS_MS = 250;

/** What the operator signs so that a member listens, and a member so that the gateway does: anyone can
 * reach them, and an answer takes time. No message of the hub's begins like this. */
const question = (hash: string) => Buffer.from(`flyby question ${hash}`);
export const hashOf = (body: string) => createHash("sha256").update(body).digest("hex");
export const ASKED_BY = "x-flyby-operator";
export const MEMBER = "x-flyby-member";
export const askedBy = (who: Keypair, body: string) => {
  const hash = hashOf(body);
  return `${hash}.${Buffer.from(who.sign(question(hash))).toString("base64")}`;
};

/** The hash of the question that this key put its name to in the header, so that nobody else's is even read. */
export async function whatIsAsked(header: unknown, key: Uint8Array) {
  const [, hash, signature] = /^([0-9a-f]{64})\.([A-Za-z0-9+/=]{88})$/.exec(String(header)) ?? [];
  if (hash && signature && await isSigned(question(hash), Buffer.from(signature, "base64"), key)) return hash;
}

const MOST_ANSWER = 16_384;
/** What another party says, which may be out to harm us: never more than is worth reading. */
export async function said(answer: Response, most = MOST_ANSWER) {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of answer.body ?? []) {
    size += part.length;
    // Leaving the loop closes the connection.
    if (size > most) throw new Error("says too much");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}

/** The signatures that are needed besides the operator's, in the order the hub wants them. */
export async function askCouncil(
  { threshold, members }: Council, operator: Keypair, claim: Claim, message: Uint8Array, signal?: AbortSignal,
) {
  const missing = threshold - 1;
  const body = toText(claim);
  if (missing > 0 && body.length > MOST_BODY) throw new Refused("It is too large for the council");
  const headers = { [ASKED_BY]: askedBy(operator, body) };
  const signatures: { signer: number; signature: Buffer }[] = [];
  const refusals: string[] = [];
  const enough = new AbortController();
  const until = AbortSignal.any([enough.signal, AbortSignal.timeout(ANSWER_MS), ...(signal ? [signal] : [])]);
  await Promise.all(
    members.map(async ({ url, key }, i) => {
      try {
        const answer = await fetch(new URL("sign", url), { method: "POST", headers, body, signal: until });
        const { signature, error } = await said(answer) as { signature?: string; error?: string };
        if (!signature) throw new Error(String(error).slice(0, 500));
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
    throw new Behind(`Only ${signatures.length + 1} of ${threshold} signatures; ${refusals.join("; ")}`);
  }
  return signatures.sort((a, b) => a.signer - b.signer).slice(0, missing);
}

/** The block that enough of them have come to, if enough of them are at work. */
export async function reachedBy({ threshold, members }: Council) {
  const heights: number[] = [];
  const enough = new AbortController();
  const signal = AbortSignal.any([enough.signal, AbortSignal.timeout(2000)]);
  await Promise.all(members.map(async ({ url }) => {
    try {
      const { state, block } = await said(await fetch(url, { signal })) as { state: string; block: number };
      if (state !== "watching" || !Number.isSafeInteger(block)) return;
      heights.push(block);
      if (heights.length === threshold - 1) setTimeout(() => enough.abort(), OTHERS_MS).unref();
    } catch {}
  }));
  return heights.sort((a, b) => b - a)[threshold - 2];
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
        const { key, hub } = await said(await fetch(url, { signal: AbortSignal.timeout(5000) })) as { key: string; hub?: string };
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
