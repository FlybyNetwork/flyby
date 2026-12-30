// Asks the council, whose members run every block again by themselves, to sign too.

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { CouncilReport } from "@flyby/sdk";
import { type Bundle, type CashOut, Refused, type Results } from "./stellar.ts";
import { isSigned } from "./signature.ts";
import type { Line } from "./line.ts";
import { toText } from "./text.ts";

export interface Council {
  /** How many must sign on Stellar, the operator included. */
  threshold: number;
  /** In the order the hub knows them, from signer 1 on. Each is asked on the line that it keeps open, and at its `url` only while it has none. */
  members: { url?: string; key: string }[];
}

/** What the engine itself sends to Stellar. */
export type Sent = { bundle: Bundle } | { out: CashOut };
/** What a member is asked to agree with. */
export type Claim = Sent | { results: Results };

/** The longest question a member reads. */
export const MOST_BODY = 1_000_000;
/** A member may have to catch up first. */
const ANSWER_MS = 15_000;
/** How much longer the others have once enough have signed, so that not only the quickest are ever seen to sign. */
const OTHERS_MS = 300;

/** What the operator signs so that a member listens, and a member so that the gateway does: anyone can
 * reach them, and an answer takes time. No message of the hub's begins like this. The operator names the
 * member, or one of them could keep the others busy with what it was asked. */
const question = (hash: string, to = "") => Buffer.from(`flyby question ${hash}${to && ` to ${to}`}`);
export const hashOf = (body: string) => createHash("sha256").update(body).digest("hex");
export const ASKED_BY = "x-flyby-operator";
export const MEMBER = "x-flyby-member";
export const askedBy = (who: Keypair, body: string, to?: string) => {
  const hash = hashOf(body);
  return `${hash}.${Buffer.from(who.sign(question(hash, to))).toString("base64")}`;
};

/** The hash of the question that this key put its name to in the header, so that nobody else's is even read. */
export async function whatIsAsked(header: unknown, key: Uint8Array, to?: string) {
  const [, hash, signature] = /^([0-9a-f]{64})\.([A-Za-z0-9+/=]{88})$/.exec(String(header)) ?? [];
  if (hash && signature && await isSigned(question(hash, to), Buffer.from(signature, "base64"), key)) return hash;
}

const MOST_ANSWER = 16_384;
/** 64 bytes in base64. */
const SIGNATURE_CHARACTERS = 88;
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
/** What a member says whose engine came to another state after a block than the session's. */
export const OTHER_STATE = "has another state after block";
/** What a member says whose engine can't come to the session's hashes. */
export const UNLIKE = "began with another first block, so its states can't be compared";

export async function askCouncil(
  { threshold, members }: Council, operator: Keypair, claim: Claim, message: Uint8Array, signal?: AbortSignal, line?: Line,
) {
  const missing = threshold - 1;
  const body = toText(claim);
  if (missing > 0 && body.length > MOST_BODY) throw new Refused("It is too large for the council");
  const signatures: { signer: number; signature: Buffer; ours: boolean }[] = [];
  const refusals: string[] = [];
  const enough = new AbortController();
  let late: NodeJS.Timeout | undefined;
  const until = AbortSignal.any([enough.signal, AbortSignal.timeout(ANSWER_MS), ...(signal ? [signal] : [])]);
  await Promise.all(
    members.map(async ({ url, key }, i) => {
      try {
        const header = askedBy(operator, body, key);
        if (!url && !line) throw new Error("has no address");
        const answer = url && !line?.isOn(key)
          ? await said(await fetch(new URL("sign", url), { method: "POST", headers: { [ASKED_BY]: header }, body, signal: until }))
          : await line!.ask(key, header, body, until);
        const { signature, error } = answer as { signature?: unknown; error?: unknown };
        if (!signature) throw new Error(String(error).slice(0, 500));
        // `Buffer.from` would make as many bytes as any object says it has, and hold everything up meanwhile.
        if (typeof signature !== "string" || signature.length !== SIGNATURE_CHARACTERS) throw new Error("gives no signature");
        const raw = Buffer.from(signature, "base64");
        // A looser check would pass one that Stellar refuses, and the others' with it.
        if (!(await isSigned(message, raw, StrKey.decodeEd25519PublicKey(key)))) throw new Error("signed something else");
        signatures.push({ signer: i + 1, signature: raw, ours: !!line?.last(key)?.ours });
        if (signatures.length >= missing) late ??= setTimeout(() => enough.abort(), OTHERS_MS);
      } catch (e) {
        refusals.push(`${url ?? key}: ${e instanceof Error ? e.message : e}`);
      }
    }),
  );
  clearTimeout(late);
  signal?.throwIfAborted();
  if (signatures.length < missing) {
    throw new Error(`Only ${signatures.length + 1} of ${threshold} signatures; ${refusals.join("; ")}`);
  }
  // One that the operator doesn't run says more, so it goes before one that it does.
  return signatures.sort((a, b) => Number(a.ours) - Number(b.ours) || a.signer - b.signer).slice(0, missing)
    .sort((a, b) => a.signer - b.signer).map(({ signer, signature }) => ({ signer, signature }));
}

/** The block that enough of them have come to, if enough of them are at work. */
export async function reachedBy({ threshold, members }: Council, line?: Line) {
  const heights = await Promise.all(members.map(async ({ url, key }) => {
    try {
      const { state, block } = (line?.report(key) ?? (url && await said(await fetch(url, { signal: AbortSignal.timeout(2000) })))) as { state: string; block: number };
      return state === "watching" && Number.isSafeInteger(block) ? block : undefined;
    } catch {
      return undefined;
    }
  }));
  return heights.filter((h) => h !== undefined).sort((a, b) => b - a)[threshold - 2];
}

/** Whether a member was asked for something that its own engine didn't get, in the last five minutes. */
export const refusedLately = (report: CouncilReport | undefined, now = Date.now()) => !!report?.refused && now - report.refused.time < 300_000;

/** Names a session to its gateway, so that it gives no other one's blocks. */
export const sessionId = ({ hub, operator, port }: { hub: string; operator: number; port: string }) => [hub, operator, port].join(".");

export const place = (url: string) => url.replace(/\/*$/, "/");

/** Members are named by their key if they call the gateway, and else by their address. */
export const isKey = (named: string) => StrKey.isValidEd25519PublicKey(named);

export function isCouncil({ threshold, members }: Council, asked: { urls: string[]; threshold: number }) {
  return threshold === asked.threshold && members.map((m) => m.url ?? m.key).join() === asked.urls.map((one) => (isKey(one) ? one : place(one))).join();
}

/** The fewest signatures the hub takes, the operator's included: any two sets of signers
 * share two members, so an operator needs two of them to have two histories signed. */
export const leastThreshold = (members: number) => Math.min(members + 1, Math.ceil(members / 2) + 2);

export function checkThreshold(members: number, threshold: number) {
  const [least, most] = [leastThreshold(members), members + 1];
  if (!(threshold >= least && threshold <= most)) {
    throw new Error(`The threshold counts the operator, so with ${members} members it is from ${least} to ${most}, not ${threshold}`);
  }
}

/** Asks each for the key it signs with. */
export async function meetCouncil(urls: string[], threshold: number): Promise<Council> {
  checkThreshold(urls.length, threshold);
  const members = await Promise.all(urls.map(async (given): Promise<{ url?: string; key: string; hub?: string }> => {
    if (isKey(given)) return { key: given };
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
    // It would never sign for this one.
    if (hub) throw new Error(`The council member at ${url} watches another session. Start it with an empty folder, without its old key.json, so that it makes a new key`);
  }
  if (new Set(members.map(({ key }) => key)).size < members.length) throw new Error("Two of the council's members have the same key");
  return { threshold, members: members.map(({ url, key }) => ({ ...(url && { url }), key })) };
}
