// The keys to a visitor's test counter, kept in the tab while it is away, and the search for it after a reload.
import { Keypair } from "@stellar/stellar-sdk";
import type { Trip } from "../../apps/starter/src/trip.ts";

const FLYING = "counter-flying";
/** Stellar takes a hand-over for five minutes after it was signed, also when the page that sent it is gone. */
const VALID_MS = 330_000;
/** So many answers in a row have to say that it is not away. A server of Stellar's may be a ledger behind another. */
export const SURE = 3;
export const EVERY_MS = 2000;

const sleep = (ms: number) => new Promise<undefined>((done) => setTimeout(done, ms));

/** `sent` is when its hand-over was sent, and 0 once that has landed. A wallet's counter has no keys to keep. */
export function keep({ owner, key, contracts }: Pick<Trip, "owner" | "key" | "contracts">, sent: number) {
  if (!(owner instanceof Keypair)) return;
  try {
    sessionStorage.setItem(FLYING, JSON.stringify({ home: contracts.home, sent, stellar: [...owner.rawSecretKey()], engine: [...key] }));
  } catch (e) {
    console.warn("A reload will lose the counter:", e);
  }
}

export function kept(home: string) {
  try {
    const kept = JSON.parse(sessionStorage.getItem(FLYING) ?? "{}");
    if (kept.home !== home) return;
    return { owner: Keypair.fromRawEd25519Seed(Uint8Array.from(kept.stellar)), key: Uint8Array.from(kept.engine), sent: Number(kept.sent) };
  } catch (e) {
    console.warn("No counter to go on with:", e);
  }
}

export function forget() {
  try {
    sessionStorage.removeItem(FLYING);
  } catch {
    // Then there was none.
  }
}

/** Finds out where a counter is, and what it says there. Nothing if that is not known in time. */
export async function seek(found: Pick<Trip, "resume" | "there" | "here">, sent: number, every = EVERY_MS, limit = 60_000) {
  let late = false;
  async function look() {
    for (let gone = 0; !late; await sleep(every)) {
      try {
        const isUp = await found.resume();
        if (isUp) gone = 0;
        // It may still land, or have landed where this server has not looked yet.
        if (!isUp && (++gone < SURE || Date.now() - sent < VALID_MS)) continue;
        const [count, now] = await Promise.all([found.there(), isUp ? found.here() : 0n]);
        return { isUp, count, now };
      } catch (e) {
        console.warn("Could not look for the counter:", e);
      }
    }
  }
  const seen = await Promise.race([look(), sleep(limit)]);
  late = true;
  return seen;
}
