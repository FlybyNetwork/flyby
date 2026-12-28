// The last rounds, read from Stellar itself and not from the session.

import { type Flyby, readOptions } from "@flyby/sdk";
import { Client as Home, type Round } from "@flyby/sdk/bindings/stellar/outgrow/index.js";
import { xlm } from "../../money.ts";

type Network = Flyby["status"]["network"];

/** Newest first. */
export const readRounds = async (network: Network, contractId: string, home: Pick<Home, "rounds"> = new Home({ ...readOptions(network), contractId })): Promise<Round[]> =>
  (await home.rounds()).result;

const time = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** The cells of a round's row on the page. */
export const rowOf = (r: Round, when = time) => [
  String(r.number),
  when.format(Number(r.ended) * 1000),
  r.entries.toLocaleString("en"),
  ...[r.staked, r.given, r.paid, r.left, r.best].map(xlm),
];

export function sumOf([last]: Round[]) {
  if (!last) return "No round has ended yet.";
  const { staked, given, paid } = last.totals;
  return `In all rounds so far, ${xlm(staked)} XLM came in as stakes, and ${xlm(given)} was put in besides. ${xlm(paid)} went out, and ${xlm(last.left)} was left over after the last round.`;
}
