// What Stellar has of an arena, read from Stellar itself and not from the session.
import { type Flyby, readOptions } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/standings/index.js";
import { toBase58 } from "@thruputchain/client";
import { type Commit, newestCommit } from "../../../../commits.ts";
import type { Win } from "./link.ts";

type Session = Pick<Flyby, "status">;
export interface Kept {
  /** Best first. */
  best: { name: string; wins: number }[];
  /** The newest commit, if there was one lately. It may take longer to find than the winners. */
  commit: Promise<Commit | undefined>;
}

export async function readKept({ status }: Session, home: string): Promise<Kept> {
  const read = await new Standings({ ...readOptions(status.network), contractId: home }).standings();
  const best = read.result.unwrap().map(({ player, score }) => ({ name: toBase58(player), wins: score }));
  const { latestLedger } = read.simulation as { latestLedger: number };
  // Without it the winners are still worth showing.
  const commit = newestCommit(status, home, latestLedger, undefined, BACK).catch((e) => void console.warn("Could not find the commit:", e));
  return { best, commit };
}

/** How often Stellar is asked for a win, and for how long. */
export const ASK_MS = 3000,
  GIVE_UP_MS = 60_000;
/** A ledger's time is from before what it holds. No two rounds end this close together. */
const EARLY_MS = 10_000;
/** Stellar's servers look through 10,000 ledgers for one question. This is about half a day. */
const BACK = 9000;

/** The transaction that brought a win to Stellar, once it is there. */
export async function landed(session: Session, home: string, { name, wins, ended }: Win, isOver: () => boolean) {
  for (let waited = 0; waited < GIVE_UP_MS; waited += ASK_MS) {
    await new Promise((done) => setTimeout(done, ASK_MS));
    if (isOver()) return;
    const kept = await readKept(session, home).catch((e) => void console.warn("Could not read the winners:", e));
    const isThere = kept?.best.some((one) => one.name === name && one.wins >= wins);
    // Another of the network's servers may answer for the commits, and be behind: it would give the round before.
    const commit = isThere ? await kept?.commit : undefined;
    if (commit && commit.at.getTime() > ended - EARLY_MS) return commit.tx;
  }
}
