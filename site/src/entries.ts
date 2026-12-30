// The hub's events as people read them, for the home page and the explorer.

import type { Status } from "@flyby/sdk";
import { txPage } from "../../apps/explorer.ts";
import { homes } from "./homes.ts";
import type { Entry } from "./ledger.ts";
import { isTestnet } from "./pulse.ts";
import { APPS } from "./shell.ts";

export const NAMES: Record<string, string> = {
  operator_registered: "Operator joined",
  signers_changing: "New keys announced",
  signers_changed: "New keys in use",
  delegated: "Locked",
  deposited: "Tokens in",
  committed: "Committed",
  action_ran: "Contract called",
  undelegation_requested: "Release asked for",
  rolled_back: "Taken back",
  cashed_out: "Tokens out",
  results_posted: "Results posted",
  closing_requested: "Sign of life wanted",
  operator_closed: "Operator closed",
  player_left: "Left with tokens",
};
const UNIT = 10_000_000;

/** Names for the contracts and tokens in Stellar's events. */
export const known = new Map<string, string>();
/** Only testnet has a block explorer. */
let isPublic = false;

export async function ownContracts() {
  return (await (await fetch("/counter.json", { cache: "no-store" })).json()) as { hub: string; operator: number; home: string; app: string };
}

export async function learnNames(status: Pick<Status, "network" | "tokens">) {
  isPublic = isTestnet(status);
  for (const { stellar, symbol } of status.tokens) known.set(stellar, symbol);
  const contracts = await ownContracts();
  known.set(contracts.home, "The counter on this site");
  await fetch("/oracle.json").then(async (r) => known.set(((await r.json()) as { home: string }).home, "The price oracle")).catch(() => {});
  return contracts;
}

/** Our own apps go by the names that the foot of the page has. Returns those to ask again. */
export function learnApps(session: Pick<Status, "hub" | "operator">, learned: () => void, apps = APPS) {
  return homes(apps, session, (address, app) => {
    known.set(address, document.querySelector(`footer [data-app="${app}"]`)!.textContent!);
    learned();
  });
}

export const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
export const nameOf = (e: Entry) => (e.fields.released ? "Released" : e.fields.calledOff ? "Keys kept" : (NAMES[e.name] ?? e.name));
/** A link to a block explorer, or plain text on a network that has none. */
export function link(page: string, text: string) {
  if (!isPublic) return document.createTextNode(text);
  const a = document.createElement("a");
  Object.assign(a, { href: page, target: "_blank", rel: "noreferrer", textContent: text });
  return a;
}
export const txLink = (tx: string) => link(txPage(tx), `${tx.slice(0, 8)}…`);

export function aboutLink(e: Entry) {
  if (!e.about) return document.createTextNode("");
  const a = document.createElement("a");
  a.href = `/explorer/?contract=${e.about}#lookup`;
  a.textContent = known.get(e.about) ?? short(e.about);
  a.title = e.about;
  return a;
}

export const tokens = (n: bigint) => (Number(n) / UNIT).toLocaleString("en", { maximumFractionDigits: 7 });

export function detail(e: Entry) {
  const { fields: f } = e;
  const amount = () => `${tokens(f.amount as bigint)} ${known.get(e.about ?? "") ?? ""}`;
  switch (e.name) {
    case "delegated":
      return `Record ${f.arrival}`;
    case "committed":
      return `Record ${f.delegation}, save ${f.number}`;
    case "undelegation_requested":
    case "rolled_back":
      return `Record ${f.delegation}`;
    case "deposited":
      return amount();
    case "cashed_out":
      return `${amount()} to ${short(String(f.to))}`;
    case "signers_changing":
      return f.calledOff ? "The change is called off" : f.replaced ? "A later change took its place" : `They can take over from ledger ${f.from}`;
    case "signers_changed":
      return "The list announced before counts from now on";
    case "action_ran":
      return f.ok ? "It worked" : "It refused";
    default:
      return "";
  }
}

/** Shows these rows, made only if they are new: a link that somebody is on must stay. */
export function showRows(table: HTMLElement, rows: { id: string; make: () => HTMLElement }[]) {
  const wanted = new Set(rows.map(({ id }) => id));
  const there = new Map<string, HTMLElement>();
  for (const line of [...table.children] as HTMLElement[]) {
    if (wanted.has(line.dataset.id!)) there.set(line.dataset.id!, line);
    else line.remove();
  }
  rows.forEach(({ id, make }, i) => {
    let line = there.get(id);
    if (!line) {
      line = make();
      line.dataset.id = id;
    }
    if (table.children[i] !== line) table.insertBefore(line, table.children[i] ?? null);
  });
}

export function row(cells: (string | Node)[]) {
  const line = document.createElement("tr");
  for (const value of cells) {
    const cell = document.createElement("td");
    cell.append(value);
    line.append(cell);
  }
  return line;
}
