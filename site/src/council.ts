// Who else signs for a session, by what each member says and signs itself.

import { type CouncilReport, isAtWork, isCouncilReport, openHub, type Status } from "@flyby/sdk";
import { Address, hash, Keypair, scValToNative, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { ANSWER_MS } from "./pulse.ts";

export interface Seat {
  key: string;
  /** The gateway hears from it now, and what it said last fits its key. */
  on: boolean;
  /** How many seconds ago the gateway heard it last. */
  ago?: number;
  report?: CouncilReport;
}
export interface Council {
  threshold: number;
  members: Seat[];
  joining: Seat[];
  /** Whether the hub on Stellar has the same keys and threshold. Nothing if it couldn't be read. */
  isOnHub?: boolean;
  /** The session's clock as it said all this, in milliseconds. Older gateways do not say. */
  time?: number;
}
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

const HUB_MS = 60_000;
const onHub = new Map<string, { at: number; is: Promise<boolean | undefined> }>();
/** The session could name a council of its own making. */
function isOnHub({ network, hub, operator }: Asked, threshold: number, keys: string[]) {
  const what = [network.rpcUrl, hub, operator, threshold, ...keys].join();
  const known = onHub.get(what);
  if (known && Date.now() < known.at + HUB_MS) return known.is;
  const late = new Promise<undefined>((done) => void setTimeout(done, ANSWER_MS));
  const read = openHub(network, hub).operator({ operator }).then(({ result }) => {
    const there = result.unwrap();
    const [, ...signers] = there.signers.map((key) => StrKey.encodeEd25519PublicKey(new Uint8Array(key)));
    return there.threshold === threshold && signers.join() === keys.join();
  }).catch(() => void onHub.delete(what));
  const is = Promise.race([read, late]);
  onHub.set(what, { at: Date.now(), is });
  return is;
}

type Asked = Pick<Status, "network" | "hub" | "operator">;
export async function readCouncil(gateway: string, status: Asked): Promise<Council> {
  const answer = await fetch(`${gateway}/council`, { signal: AbortSignal.timeout(ANSWER_MS) });
  if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
  const { threshold, time, members, joining } = await answer.json() as { threshold: number; time?: number; members: Told[]; joining: Told[] };
  return {
    threshold, time, members: members.map((m) => seatOf(m, status)), joining: joining.map((m) => seatOf(m, status)),
    isOnHub: await isOnHub(status, threshold, members.map(({ key }) => key)),
  };
}

export const NOBODY = "None. The operator signs alone, and nobody checks it";
const many = (n: number, of: number) => (n === of ? (n === 1 ? "it" : "all of them") : `${n} of them`);

/** Whether one has to trust the operator all the same, by whose the members are. `block` is the session's newest. */
export function trustText({ threshold, members, isOnHub, time }: Council, block: number, here = Date.now()) {
  const now = time ?? here;
  if (isOnHub === false) return "The hub on Stellar has other keys than the council that the session names, so don't rely on what it says of its members.";
  if (!members.length) return "The operator signs alone, and nobody checks it.";
  const need = threshold - 1;
  const others = members.filter(({ report }) => report && !report.ours).length;
  // One that has never said whose it is counts as the operator's.
  const ours = members.length - others;
  const atWork = members.filter((m) => works(m, block, now)).length;
  const sign = need === 1 ? "has" : "have";
  const its = (atWork === members.length
    ? `${atWork === 1 ? "1 member checks" : `${atWork} members check`} every block, and ${need} ${sign} to sign with the operator. `
    : `${need} of the council's ${members.length} ${members.length === 1 ? "member" : "members"} ${sign} to sign with the operator. ${atWork || "None"} of them ${atWork > 1 ? "are" : "is"} at work now${
      atWork < need ? ", so nothing is paid or committed until more are" : ""}. `) + (isOnHub ? "" : "Your browser couldn't compare that with the hub on Stellar now. ")
    // Or a session could set its clock back and show what its members said long ago.
    + (Math.abs(now - here) < 300_000 ? "" : `The session's clock and yours are ${Math.round(Math.abs(now - here) / 60_000).toLocaleString("en")} minutes apart. If yours is right, don't rely on this. `);
  if (!others) return `${its}The operator runs ${many(ours, ours)} itself. That finds mistakes and stops a break-in on one machine, but not the operator.`;
  if (ours >= need) return `${its}By their own word, the operator runs ${many(ours, members.length)}, which is enough without ${others === 1 ? "the other. It can't stop a wrong result, but it'd" : "the others. They can't stop a wrong result, but they'd"} say so here.`;
  const least = need - ours;
  return `${its}By their own word, the operator runs ${ours ? many(ours, members.length) : "none of them"}, so nothing is paid or committed unless ${least === 1 ? "at least one other" : `at least ${least} others`} got the same result.`;
}

const ago = (seconds: number) => {
  const [n, unit] = seconds < 90 ? [seconds, "second"] : seconds < 5400 ? [Math.round(seconds / 60), "minute"] : seconds < 129_600 ? [Math.round(seconds / 3600), "hour"] : [Math.round(seconds / 86_400), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
};

/** The session's word that it hears a member now counts only if the member itself dated what it said. */
const isDated = ({ time }: CouncilReport, now: number) => Math.abs(now - time) < 300_000;
export const works = ({ on, report }: Seat, block: number, now = Date.now()) => on && !!report && isDated(report, now) && isAtWork(report, block, { hub: report.hub!, operator: report.operator! });

type Row = [name: string, whose: string, where: string, state: string, signed: string];
const short = (key: string) => `${key.slice(0, 6)}…${key.slice(-4)}`;
/** What a row of the status page says of a member, whatever that one said. `block` is the session's newest. */
export function seatText(seat: Seat, block: number, now = Date.now()): Row {
  try {
    return rowOf(seat, block, now);
  } catch {
    return [short(seat.key), "", "", "What it said can't be shown", ""];
  }
}

function rowOf({ key, on, ago: heard, report }: Seat, block: number, now: number): Row {
  const name = report?.name || short(key);
  if (!report) return [name, "It hasn't said", "", "Not heard since the session last started", ""];
  const whose = report.ours ? `The operator${report.by ? `, ${report.by}` : ""}` : report.by ? `${report.by}, by its own word` : "Not the operator, by its own word";
  const behind = block - report.block;
  const at = `at block ${report.block.toLocaleString("en")}`;
  const hasRefused = report.refused && now - report.refused.time < 86_400_000 ? `. Its engine got something else than it was asked to sign, ${ago(Math.max(0, Math.round((now - report.refused.time) / 1000)))}: ${report.refused.why}` : "";
  const requests = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "request" : "requests"}`;
  const isOpen = (report.open ? `. ${requests(report.open)} it can't decide on yet` : "") + (report.left ? `. ${requests(report.left)} it could neither sign nor call wrong, or had no room for` : "");
  const state = report.state === "stopped" ? `Refuses to sign: ${report.why}`
    : report.state === "stuck" ? `Can sign nothing new: ${report.why}`
    : !on ? `Off${heard === undefined ? "" : `, last heard ${ago(heard)}`}, ${at}${report.why ? `. It last said: ${report.why}` : ""}`
    : !isDated(report, now) ? `Can't tell: it last spoke at ${new Date(report.time).toISOString().slice(0, 16).replace("T", " ")} UTC by its own clock, ${at}`
    : report.state === "waiting" ? "Starting"
    : report.why ? `Waits ${at}: ${report.why}`
    : behind >= 1000 ? `Catching up, ${at}, ${behind.toLocaleString("en")} behind`
    : !report.signs ? `Caught up, ${at}`
    : `On, ${at}`;
  const signed = report.signed ? `${report.signed.what === "results" ? "Results" : report.signed.what === "commit" ? "A commit" : "A withdrawal"}, ${ago(Math.max(0, Math.round((now - report.signed.time) / 1000)))}` : "Nothing yet since it started";
  const isLate = report.from ? `. Signs no results, as it began with block ${report.from.toLocaleString("en")}` : "";
  return [name, whose, report.where ?? "", state + isLate + (report.except ? `. ${report.except}` : "") + hasRefused + isOpen, signed];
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

export const AWAY = "This session doesn't answer now, so nobody can see who is at work.";
export const UNREAD = "This session answers, but not who is at work. This page asks again within a minute.";
let told = 0;
/** Puts the present state of the session's council in each `[data-council]` of a page. */
export async function councilNow(gateway: string, status?: Asked & Pick<Status, "block">) {
  const places = document.querySelectorAll<HTMLElement>("[data-council]");
  if (!places.length) return;
  const mine = ++told;
  const text = status ? await readCouncil(gateway, status).then((its) => trustText(its, status.block), () => UNREAD) : AWAY;
  if (mine !== told) return;
  for (const place of places) place.textContent = text;
}
