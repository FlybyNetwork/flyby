// Who else signs for a session, by what each member says and signs itself.

import { type CouncilReport, isAtWork, isCouncilReport, type Status } from "@flyby/sdk";
import { Address, hash, Keypair, scValToNative, TransactionBuilder } from "@stellar/stellar-sdk";
import { ANSWER_MS } from "./pulse.ts";

export interface Seat {
  key: string;
  /** The gateway hears from it now, and what it said last fits its key. */
  on: boolean;
  /** How many seconds ago the gateway heard it last. */
  ago?: number;
  report?: CouncilReport;
}
export interface Council { threshold: number; members: Seat[]; joining: Seat[] }
interface Told { key: string; said?: string; by?: string; on: boolean; ago?: number }

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
/** What it said counts only with its own signature, or the operator could say it in its name. */
export function seatOf({ key, said, by, on, ago }: Told, { hub, operator }: Pick<Status, "hub" | "operator">): Seat {
  const [of, signature] = by?.split(".") ?? [];
  try {
    const bytes = new TextEncoder().encode(said);
    if (!said || !signature || hex(hash(bytes)) !== of) return { key, on: false };
    const good = Keypair.fromPublicKey(key).verify(new TextEncoder().encode(`flyby question ${of}`), Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)));
    const report: CouncilReport = JSON.parse(said);
    const isThis = !report.hub || (report.hub === hub && report.operator === operator);
    return good && isThis && isCouncilReport(report) ? { key, on, ago, report } : { key, on: false };
  } catch {
    return { key, on: false };
  }
}

export async function readCouncil(gateway: string, status: Pick<Status, "hub" | "operator">): Promise<Council> {
  const answer = await fetch(`${gateway}/council`, { signal: AbortSignal.timeout(ANSWER_MS) });
  if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
  const { threshold, members, joining } = await answer.json() as { threshold: number; members: Told[]; joining: Told[] };
  return { threshold, members: members.map((m) => seatOf(m, status)), joining: joining.map((m) => seatOf(m, status)) };
}

export const NOBODY = "None. The operator signs alone, and nobody checks it";
const many = (n: number, of: number) => (n === of ? (n === 1 ? "it" : "all of them") : `${n} of them`);

/** Whether one has to trust the operator all the same, by whose the members are. */
export function trustText({ threshold, members }: Council) {
  if (!members.length) return "The operator signs alone, and nobody checks it.";
  const need = threshold - 1;
  const others = members.filter(({ report }) => report && !report.ours).length;
  // One that has never said whose it is counts as the operator's.
  const ours = members.length - others;
  const idle = members.filter(({ on, report }) => !on || report?.state === "stopped" || report?.state === "stuck").length;
  const its = `${members.length} ${members.length === 1 ? "member checks" : "members check"} every block, ${idle ? `though ${many(idle, members.length)} can't now, ` : ""}and ${need} ${need === 1 ? "has" : "have"} to sign with the operator. `;
  if (!others) return `${its}The operator runs ${many(ours, ours)} itself. That finds mistakes and stops a break-in on one machine, but not the operator.`;
  if (ours >= need) return `${its}The operator runs ${many(ours, members.length)}, which is enough without ${others === 1 ? "the other. It can't stop a wrong result, but it'd" : "the others. They can't stop a wrong result, but they'd"} say so here.`;
  const least = need - ours;
  return `${its}The operator runs ${ours ? many(ours, members.length) : "none of them"}, so nothing is paid or committed unless ${least === 1 ? "at least one other" : `at least ${least} others`} got the same result.`;
}

const ago = (seconds: number) => {
  const [n, unit] = seconds < 90 ? [seconds, "second"] : seconds < 5400 ? [Math.round(seconds / 60), "minute"] : seconds < 129_600 ? [Math.round(seconds / 3600), "hour"] : [Math.round(seconds / 86_400), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
};

/** The session's word that it hears a member now counts only if the member itself dated what it said. */
const isDated = ({ time }: CouncilReport, now: number) => Math.abs(now - time) < 300_000;
export const works = ({ on, report }: Seat, block: number, now = Date.now()) => on && !!report && isDated(report, now) && isAtWork(report, block);

/** What a row of the status page says of a member. `block` is the session's newest. */
export function seatText({ key, on, ago: heard, report }: Seat, block: number, now = Date.now()): [name: string, whose: string, where: string, state: string, signed: string] {
  const name = report?.name || `${key.slice(0, 6)}…${key.slice(-4)}`;
  if (!report) return [name, "It hasn't said", "", "Not heard since the session last started", ""];
  const whose = report.ours ? `The operator${report.by ? `, ${report.by}` : ""}` : report.by ? `${report.by}, by its own word` : "Not the operator, by its own word";
  const behind = block - report.block;
  const at = `at block ${report.block.toLocaleString("en")}`;
  const state = report.state === "stopped" ? `Refuses to sign: ${report.why}`
    : report.state === "stuck" ? `Can sign nothing new: ${report.why}`
    : !on ? `Off${heard === undefined ? "" : `, last heard ${ago(heard)}`}, ${at}`
    : !isDated(report, now) ? `Can't tell: it last spoke at ${new Date(report.time).toISOString().slice(0, 16).replace("T", " ")} UTC by its own clock, ${at}`
    : report.state === "waiting" ? "Starting"
    : report.why ? `Waits ${at}: ${report.why}`
    : !report.signs ? `Catching up, ${at}`
    : behind >= 1000 ? `Catching up, ${at}, ${behind.toLocaleString("en")} behind`
    : `On, ${at}`;
  const signed = report.signed ? `${report.signed.what === "results" ? "Results" : `A ${report.signed.what}`}, ${ago(Math.max(0, Math.round((now - report.signed.time) / 1000)))}` : "Nothing yet since it started";
  return [name, whose, report.where ?? "", state, signed];
}

/** Which of an operator's signers signed a transaction to the hub, 0 being the operator. `envelope` is its XDR in base64. */
export function signersIn(envelope: string, passphrase: string, hub: string): number[] | undefined {
  const tx = TransactionBuilder.fromXdr(envelope, passphrase);
  for (const operation of ("innerTransaction" in tx ? tx.innerTransaction : tx).operations) {
    if (operation.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") continue;
    const { contractAddress, args } = operation.func.invokeContract;
    if (Address.fromScAddress(contractAddress).toString() !== hub) continue;
    const signatures = args.length ? scValToNative(args.at(-1)!) : undefined;
    if (Array.isArray(signatures)) return signatures.map(({ signer }) => signer).filter((n) => Number.isSafeInteger(n));
  }
}

/** Puts the present state of the session's council in each `[data-council]` of a page. */
export async function councilNow(gateway: string, status: Pick<Status, "hub" | "operator">) {
  const places = document.querySelectorAll<HTMLElement>("[data-council]");
  if (!places.length) return;
  const text = trustText(await readCouncil(gateway, status));
  for (const place of places) place.textContent = text;
}
