// How fast the session and Stellar are going, worked out from what they answer.

import type { Status } from "@flyby/sdk";
import { isSession } from "./last.ts";
import { heard, perSecond, type Reading } from "./pace.ts";
import { still } from "./still.ts";
import { Way } from "./way.ts";

export const GATEWAY: string = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const GAPS = 12;
/** Whoever takes longer than this to answer counts as down. */
export const ANSWER_MS = 4000;
/** Fails when an answer from Stellar takes over ten seconds. Slow ones are still of use. */
export const soon = <T>(answer: Promise<T>) =>
  Promise.race([answer, new Promise<never>((_, fail) => setTimeout(fail, 10_000, new Error("No answer")))]);
/** Stellar closes a ledger every few seconds, so after this long without one it has stopped. */
const STOPPED_MS = 30_000;

export interface Session {
  status: Status;
  block: number;
  /** When it was asked for that, by `Date.now()`. */
  asked: number;
  /** Measured from how fast the height rises; `status.blockMs` is only the target. */
  perSecond?: number;
}

export interface Ledger {
  sequence: number;
  /** When it closed, by this browser's clock. */
  at: number;
  /** Average time between recent ledgers. */
  everyMs?: number;
}

/** `crowded` says that the session does answer, only not to so many calls from one network. */
type Listener<T> = (value: T | undefined, crowded?: boolean) => void;

export const way = new Way();
document.addEventListener("visibilitychange", () => document.hidden && way.forget());
const sessions = new Set<Listener<Session>>();
const ledgers = new Set<Parameters<typeof onLedger>[0]>();
let readings: Reading[] = [];
let latest: Session | undefined;
let every = 2000;
let running = false;

/** `undefined` means the session does not answer, or not to this page. */
export function onSession(take: Listener<Session>, everyMs = 2000) {
  sessions.add(take);
  every = Math.min(every, everyMs);
  if (!running) {
    running = true;
    void readSession();
  }
}

/** Follows Stellar's ledgers, asking the Stellar node itself. `undefined` means it does not answer, or `stands` still. */
export function onLedger(take: (value: Ledger | undefined, stands?: boolean) => void) {
  ledgers.add(take);
  if (ledgers.size === 1) void readLedgers();
}

/** The height right now, taking the measured pace to hold since the last reading. */
export function blockNow(now = performance.now()) {
  const last = readings.at(-1);
  if (!last) return;
  const since = Math.min(now - last.at, every * 2);
  return last.block + ((latest?.perSecond ?? 0) * since) / 1000;
}

/** A page left open must not keep the session making blocks, each of which stays on its disk. */
const LEFT_MS = 120_000;
let touched = performance.now();
// Coming back to it is a touch too.
for (const kind of ["pointermove", "pointerdown", "wheel", "scroll", "keydown", "visibilitychange"]) {
  document.addEventListener(kind, () => (touched = performance.now()), { capture: true, passive: true });
}

/** The height for reading, at every frame. It never steps back when the measured pace was a little too high. */
export function onBlock(take: (block: string) => void, paused = () => still.matches) {
  let shown = 0;
  let told = 0;
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (still.isPaused && shown) return;
    // Who wants no motion sees a new number now and then.
    if (paused() && now - told < 2000) return;
    const block = Math.floor(blockNow(now) ?? 0);
    if (!block || (block <= shown && block > shown - 1000)) return;
    [shown, told] = [block, now];
    take(block.toLocaleString("en"));
  };
  requestAnimationFrame(frame);
}

/** What to say of a session that cannot be shown. */
export const outOfReach = (crowded?: boolean) => (crowded ? "Too many calls from your network. Trying again" : "The session isn't answering");

/** The session slows to 1 or 2 blocks a second when nobody uses it. */
export const isResting = (s: Session) => s.perSecond !== undefined && s.perSecond < 3;

/** The operator is warned below this too. */
export const LOW_GB = 10;
/** From here on the session runs slowly. */
export const LOW_MEMORY = 0.35;
/** It is slow to save room, and no call makes it quicker. */
export const isLow = ({ freeGb, memory = 0 }: Status) => freeGb < LOW_GB || memory > LOW_MEMORY;

export function paceText(s: Session) {
  if (s.perSecond === undefined) return "Measuring";
  return s.perSecond < 10 ? s.perSecond.toFixed(1) : s.perSecond.toFixed(0);
}

export const isTestnet = (s: Pick<Status, "network">) => s.network.passphrase.startsWith("Test");

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const seen = async () => {
  while (document.hidden) await wait(500);
};

async function readSession() {
  for (;;) {
    await seen();
    try {
      const answered = way.asked();
      const asked = Date.now();
      const answer = await fetch(`${GATEWAY}/status${performance.now() - touched < LEFT_MS ? "?shown" : ""}`, { signal: AbortSignal.timeout(ANSWER_MS) });
      // It answers, only not to so many calls from one place. The last figures stand meanwhile.
      if (answer.status === 429) {
        way.forget();
        if (!latest) for (const take of sessions) take(latest, true);
        await wait(every);
        continue;
      }
      if (!answer.ok) throw new Error(String(answer.status));
      answered();
      const status = (await answer.json()) as Status;
      const at = performance.now();
      readings = heard(latest && isSession(latest.status, status) ? readings : [], { at, block: status.block });
      latest = {
        status,
        block: status.block,
        asked,
        perSecond: perSecond(readings) ?? (readings.length > 1 ? latest?.perSecond : undefined),
      };
    } catch {
      way.forget();
      latest = undefined;
      readings = [];
    }
    for (const take of sessions) take(latest);
    await wait(every);
  }
}

async function readLedgers() {
  const closes: { sequence: number; time: number }[] = [];
  let skew = Infinity;
  let movedAt = 0;
  let told: number | undefined;
  let rpcUrl: string | undefined;
  for (;;) {
    await seen();
    // Stellar goes on when the session does not.
    rpcUrl = latest?.status.network.rpcUrl ?? rpcUrl;
    if (!rpcUrl) {
      await wait(200);
      continue;
    }
    let stands = false;
    try {
      const answer = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
        signal: AbortSignal.timeout(ANSWER_MS),
      });
      const { result, error } = (await answer.json()) as {
        result: { latestLedger: number; latestLedgerCloseTime: string };
        error?: { message?: string };
      };
      // What it says instead once its newest ledger is over 30 seconds old, also to a page that was opened only then. Its other errors can have the same code.
      stands = answer.ok && /^latency \(.+\) since last known ledger closed is too high/.test(error?.message ?? "");
      const [sequence, time] = [result.latestLedger, Number(result.latestLedgerCloseTime) * 1000];
      // The two clocks differ, and an answer cannot come before the ledger it names.
      skew = Math.min(skew, performance.now() - time);
      const last = closes.at(-1);
      if (last?.sequence !== sequence) {
        closes.push({ sequence, time });
        if (closes.length > GAPS) closes.shift();
        movedAt = performance.now();
      } else if (performance.now() - movedAt > STOPPED_MS) {
        stands = true;
        throw new Error("No new ledgers");
      }
      if (told !== sequence) {
        told = sequence;
        const first = closes[0]!;
        const everyMs = sequence > first.sequence ? (time - first.time) / (sequence - first.sequence) : undefined;
        for (const take of ledgers) take({ sequence, at: time + skew, everyMs });
      }
    } catch {
      told = undefined;
      for (const take of ledgers) take(undefined, stands);
    }
    await wait(1000);
  }
}
