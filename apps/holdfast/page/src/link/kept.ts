// What Stellar has of an arena, read from Stellar itself and not from the session.
import { type Flyby, openHub, openRpc, readOptions } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/standings/index.js";
import { toBase58 } from "@thruputchain/client";
import { type rpc, scValToNative } from "@stellar/stellar-sdk";

type Session = Pick<Flyby, "status">;
export interface Win {
  name: string;
  /** How many they have with it. */
  wins: number;
}
export interface Kept {
  /** Best first. */
  best: { name: string; wins: number }[];
  /** Tells the commit that brought them from every other. None if they came with no session, or with the one that has them now. */
  commit?: string;
  /** The transaction of that commit, as far back as Stellar's server goes, or only among the last ones. It takes longer than the winners,
   *  and asked for again after an error it goes on from where it was. */
  tx(isNew?: boolean): Promise<string | undefined>;
}

/** Stellar's servers look through 10,000 ledgers for one question. This is about half a day. */
export const BACK = 9000;
const PER_PAGE = 1000;
/** A winner's key and their wins, as stellar/standings/src/lib.rs reads them. */
const WIN = 36;

/** How far the last commit asked for was looked for: from `from` up to `to` it is not there. */
let search: { commit: string; from: number; to: number; tx?: string } | undefined;

/** The rows and the number of their commit come in one answer, so a win that lands meanwhile can't part them. */
export async function readKept({ status }: Session, home: string): Promise<Kept> {
  const { network, hub } = status;
  const read = await openHub(network, hub).record({ app: home, key: new TextEncoder().encode("room") });
  if (!read.result) {
    const { result } = await new Standings({ ...readOptions(network), contractId: home }).standings();
    return { best: result.unwrap().map(({ player, score }) => ({ name: toBase58(player), wins: score })), tx: async () => undefined };
  }
  const { state, delegation, commits } = read.result;
  const { buffer, byteOffset, length } = state;
  const best = Array.from({ length: Math.floor(length / WIN) }, (_, n) => ({
    name: toBase58(state.slice(n * WIN, n * WIN + 32)),
    wins: new DataView(buffer, byteOffset).getUint32(n * WIN + 32),
  }));
  if (!commits) return { best, tx: async () => undefined };
  // Without it the winners are still worth showing.
  const tx = (isNew = false) => txOf(status, home, delegation, commits, isNew).catch((e) => void console.warn("Could not find the commit:", e));
  return { best, commit: `${delegation} ${commits}`, tx };
}

async function txOf({ network, hub, operator }: Session["status"], home: string, delegation: bigint, number: bigint, isNew: boolean) {
  const server = openRpc(network),
    topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: home })],
    ask = { filters: [{ type: "contract" as const, contractIds: [hub], topics }], limit: PER_PAGE };
  const { oldestLedger, latestLedger } = await server.getHealth();
  const commit = `${hub} ${home} ${delegation} ${number}`;
  /** Whether it is within a window that starts there, and which it is. */
  const within = async (startLedger: number) => {
    let page: rpc.Api.GetEventsResponse | undefined;
    // Within a page, oldest first is the only order there is.
    while (!page || page.events.length === PER_PAGE) {
      page = await server.getEvents(page ? { ...ask, cursor: page.cursor } : { ...ask, startLedger });
      const found = page.events.find(({ value }) => {
        const its = scValToNative(value) as { delegation: bigint; number: bigint };
        return its.delegation === delegation && its.number === number;
      });
      if (found) return found.txHash;
    }
  };
  if (isNew) return within(Math.max(oldestLedger, latestLedger - BACK));
  if (search?.commit !== commit) search = { commit, from: latestLedger, to: latestLedger };
  const mine = search;
  // The server may have been behind before.
  if (mine.from < mine.to) mine.tx ??= await within(Math.max(oldestLedger, Math.min(mine.to, latestLedger)));
  while (!mine.tx && mine.from > oldestLedger) {
    const from = Math.max(oldestLedger, mine.from - BACK);
    mine.tx = await within(from);
    mine.from = Math.min(mine.from, from);
  }
  return mine.tx;
}

/** How often Stellar is asked for a win, and for how long. */
export const ASK_MS = 3000,
  GIVE_UP_MS = 60_000;

/** The transaction that brought a win to Stellar, once it is there. */
export async function landed(session: Session, home: string, { name, wins }: Win, isOver: () => boolean) {
  for (let waited = 0; waited < GIVE_UP_MS; waited += ASK_MS) {
    await new Promise((done) => setTimeout(done, ASK_MS));
    if (isOver()) return;
    const kept = await readKept(session, home).catch((e) => void console.warn("Could not read the winners:", e));
    const tx = kept?.best.some((one) => one.name === name && one.wins >= wins) && (await kept.tx(true));
    if (tx) return tx;
  }
}
