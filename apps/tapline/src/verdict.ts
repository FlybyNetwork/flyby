// What Stellar made of a market's reports: whether its contract there took over the latest totals or refused them.

import { type Flyby, openHub, openRpc } from "@flyby/sdk";
import { type rpc, scValToNative } from "@stellar/stellar-sdk";
import { sequenceOf } from "./proof.ts";

/** How far back the first look goes, in ledgers: about eleven hours. A keeper whose totals were refused sends new ones each hour at least. */
const BACK = 8000;

export interface Verdict {
  /** The hub counts the reports of a market, and runs none after a later one. */
  number?: string;
  /** Whether the totals were taken over. Undefined as long as Stellar said nothing. */
  ok?: boolean;
  /** Where the next look goes on. */
  cursor?: string;
}

/** The latest answer of Stellar's to the reports of the market whose contract is `home`. Without a newer one, `last` stands: silence is no answer. */
export async function verdictOf(
  { network, hub, operator }: Pick<Flyby["status"], "network" | "hub" | "operator">, home: string, last: Verdict = {},
  server: Pick<rpc.Server, "getEvents" | "getHealth"> = openRpc(network),
): Promise<Verdict> {
  const topics = [openHub(network, hub).spec.eventTopicFilter("ActionRan", { operator, app: home })];
  const filters = [{ type: "contract" as const, contractIds: [hub], topics }];
  let verdict = last;
  let { cursor } = last;
  for (;;) {
    let page;
    try {
      page = await server.getEvents(cursor ? { filters, cursor, limit: 100 } : { filters, startLedger: await start(server), limit: 100 });
    } catch (e) {
      // Stellar names one error for a place it no longer has and for one that a slower server of its has yet to reach.
      if (!cursor || sequenceOf(cursor) >= (await server.getHealth()).oldestLedger) throw e;
      cursor = undefined;
      continue;
    }
    for (const { value } of page.events) {
      const { number, ok } = scValToNative(value) as { number: bigint; ok: boolean };
      if (number > BigInt(verdict.number ?? -1)) verdict = { number: String(number), ok };
    }
    const isEnd = page.cursor === cursor || (!page.events.length && page.latestLedger <= sequenceOf(page.cursor));
    cursor = page.cursor;
    if (isEnd) return { ...verdict, cursor };
  }
}

async function start(server: Pick<rpc.Server, "getHealth">) {
  const { latestLedger, oldestLedger } = await server.getHealth();
  // The oldest is let go of any moment.
  return Math.max(1, oldestLedger + 2, latestLedger - BACK);
}
