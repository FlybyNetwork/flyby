// Changes who sits on a session's council while it runs: the operator proposes, whoever has to sign approves by a line of
// text that people send each other, and a day later the hub takes the new keys.

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { type CouncilReport, friendbot, isAtWork, NETWORKS, openHub, openRpc, type StellarNetwork } from "@flyby/sdk";
import { type Council, isKey, leastThreshold, place } from "./council.ts";
import { holdFolder } from "./node.ts";
import { asOwner } from "./operator.ts";
import { isSigned } from "./signature.ts";
import { signersMessage } from "./stellar.ts";
import { load, save } from "./text.ts";

/** What is proposed. It goes from one person to another as a line of text. */
interface Proposal { hub: string; passphrase: string; operator: number; number: string; threshold: number; signers: string[]; names: Record<string, string> }
type Step = "change" | "accept";
/** One person's answer. */
interface Approval { key: string; change?: string; accept?: string }
/** The operator's file of it. `council` is what session.json says of it afterwards. */
interface Change { proposal: Proposal; council: Council; approvals: Approval[]; from?: number }

const FILE = "change.json";
/** For how many ledgers announced keys can take over, as in stellar/hub/src/lib.rs. */
const OPEN = 103_680;
const toLine = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
function fromLine<T>(line: string): T {
  try {
    return JSON.parse(Buffer.from(line.trim(), "base64url").toString());
  } catch {
    throw new Error("That line isn't whole. Copy all of it, without a break");
  }
}
const raw = (key: string) => Buffer.from(StrKey.decodeEd25519PublicKey(key));
const secret = (hex: string) => Keypair.fromRawEd25519Seed(Buffer.from(hex, "hex"));
const messageOf = ({ operator, number, threshold, signers }: Proposal, hub: ReturnType<typeof openHub>, step: Step) =>
  signersMessage(hub, step, operator, { number: BigInt(number), threshold, signers: signers.map(raw) });
const presentOn = async (hub: ReturnType<typeof openHub>, operator: number) => {
  const { signers, threshold } = (await hub.operator({ operator })).result.unwrap();
  return { signers: signers.map((key) => StrKey.encodeEd25519PublicKey(Buffer.from(key))), threshold };
};
type Announced = { number: bigint; signers: Uint8Array[]; threshold: number };
const isNumbered = ({ number }: Proposal, last: Announced) => String(last.number) === number;
/** Two that were proposed before either was announced have the same number. */
const isIt = ({ signers, threshold }: Proposal, last: Announced) =>
  last.threshold === threshold && last.signers.map((key) => StrKey.encodeEd25519PublicKey(Buffer.from(key))).join() === signers.join();
const netOf = (passphrase: string): StellarNetwork => {
  const net = Object.values(NETWORKS).find((net) => net.passphrase === passphrase);
  if (!net) throw new Error("That is for a network we don't know");
  return net;
};

/** The keys that a proposal in the session's folder brings in. */
export async function joiningIn(dir: string, members: string[]) {
  const text = await readFile(join(dir, FILE), "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  const change: Change | undefined = text && JSON.parse(text);
  return change?.council.members.map(({ key }) => key).filter((key) => !members.includes(key)) ?? [];
}

const isAsNow = (its: { signers: string[]; threshold: number }, present: { signers: string[]; threshold: number }) =>
  its.signers.join() === present.signers.join() && its.threshold === present.threshold;

/** In plain words what a proposal does. */
function told({ signers, threshold, names }: Proposal, present: { signers: string[]; threshold: number }) {
  // A line break in a name could hide who leaves from the one who is asked.
  const name = (key: string) => (names[key] ? `${String(names[key]).replace(/\p{C}/gu, "").slice(0, 130)} (${key})` : key);
  if (isAsNow({ signers, threshold }, present)) return "  the council stays as it is, and the change that was announced is cancelled";
  const list = (what: string, keys: string[]) => keys.map((key) => `  ${what}  ${name(key)}`);
  return [
    ...list("joins ", signers.filter((key) => !present.signers.includes(key))),
    ...list("leaves", present.signers.filter((key) => !signers.includes(key))),
    `  Then ${threshold} of ${signers.length} have to sign, the operator among them. Now it's ${present.threshold} of ${present.signers.length}`,
  ].join("\n");
}

/** A member's answer to a proposal, once the person who runs it agrees. Gives an exit code. */
export async function approve(dir: string, line: string, yes: boolean, rpcUrl?: string) {
  const proposal = fromLine<Proposal>(line);
  const [keyFile, sessionFile] = [join(dir, "key.json"), join(dir, "session.json")];
  if (!existsSync(keyFile) || !existsSync(sessionFile)) throw new Error(`There is no member in ${dir} that has seen its session. Name its folder with --dir`);
  const session = load(sessionFile);
  if (session.hub !== proposal.hub || session.operator !== proposal.operator) throw new Error("That line is about another session than this member watches");
  const hub = openHub({ ...netOf(proposal.passphrase), ...(rpcUrl && { rpcUrl }) }, proposal.hub);
  const present = await presentOn(hub, proposal.operator);
  if (proposal.signers[0] !== present.signers[0]) throw new Error("That line would change the operator's own key too. This command doesn't sign that");
  // A signature for a later change would keep until its number comes.
  const last = (await hub.signer_change({ operator: proposal.operator })).result ?? undefined;
  if (proposal.number !== String((last?.number ?? 0n) + 1n) && !(last && isNumbered(proposal, last) && isIt(proposal, last))) throw new Error("That line is not for the hub's next change. Ask the operator for a new one");
  console.error(`The operator wants to change who signs for this session:\n${told(proposal, present)}`);
  if (!yes) {
    const ask = createInterface({ input: process.stdin, output: process.stderr });
    const answer = await ask.question("Say yes only if its operator told you about this in person, or in a way you trust. Yes or no? ");
    ask.close();
    if (!/^y(es)?$/i.test(answer.trim())) return console.error("Not signed"), 1;
  }
  const signer = secret(load(keyFile).signer);
  const key = signer.publicKey();
  const sign = (step: Step) => Buffer.from(signer.sign(messageOf(proposal, hub, step))).toString("base64");
  const mine: Approval = {
    key,
    ...(present.signers.includes(key) && { change: sign("change") }),
    ...(proposal.signers.includes(key) && { accept: sign("accept") }),
  };
  if (!mine.change && !mine.accept) throw new Error("This member's key isn't in that change");
  console.error("Signed. Send this line back to the operator:");
  console.log(toLine(mine));
  return 0;
}

function openChange(dir: string): Change {
  const file = join(dir, FILE);
  if (!existsSync(file)) throw new Error("Nothing is proposed. Begin with propose");
  return JSON.parse(readFileSync(file, "utf8"));
}
const saved = (dir: string) => load(join(dir, "session.json")) as { hub: string; operator: number; council?: Council; progress: { block: bigint } };

/** Begins a change. `add` names members by key, or by key@address if the gateway is to ask them there. */
export async function propose(dir: string, net: StellarNetwork, { add, drop, threshold, instead }: { add: string[]; drop: string[]; threshold?: number; instead?: boolean }) {
  const { hub: id, operator, council } = saved(dir);
  const now = council?.members ?? [];
  const named = add.map((one) => {
    const [key = "", ...url] = one.split("@");
    if (!isKey(key)) throw new Error(`${key} isn't a member's key`);
    return { key, ...(url.length && { url: place(url.join("@")) }) };
  });
  for (const key of drop) if (!now.some((m) => m.key === key)) throw new Error(`${key} isn't on the council`);
  // The one who joins takes the seat of the one who leaves, so that the others keep their numbers.
  const joins = named.filter(({ key }) => !now.some((m) => m.key === key));
  const members = now.flatMap((m) => (drop.includes(m.key) ? joins.shift() ?? [] : { ...m, ...named.find(({ key }) => key === m.key) })).concat(joins);
  const least = members.length ? leastThreshold(members.length) : 1;
  const hub = openHub(net, id);
  const present = await presentOn(hub, operator);
  // Whoever asked for more signatures than the hub does goes on asking for them.
  const isStricter = now.length > 0 && present.threshold > leastThreshold(now.length);
  const wanted = threshold ?? (isStricter && members.length ? Math.min(members.length + 1, Math.max(least, present.threshold)) : least);
  if (!Number.isSafeInteger(wanted) || wanted < least || wanted > members.length + 1) throw new Error(`With ${members.length} members, from ${least} to ${members.length + 1} have to sign`);
  const { signer } = load(join(dir, "keys.json"));
  const own = secret(signer);
  const signers = [own.publicKey(), ...members.map(({ key }) => key)];
  if (new Set(signers).size < signers.length) throw new Error("Two of them have the same key, or one has the operator's own");
  const last = (await hub.signer_change({ operator })).result ?? undefined;
  if (existsSync(join(dir, FILE))) {
    const open = openChange(dir);
    const isSame = open.proposal.signers.join() === signers.join() && open.proposal.threshold === wanted;
    const isAnother = !!last && isNumbered(open.proposal, last) && !isIt(open.proposal, last);
    const from = last && isNumbered(open.proposal, last) ? last.from ?? undefined : undefined;
    const isOver = from ? (await openRpc(net).getLatestLedger()).sequence >= from + OPEN : BigInt(open.proposal.number) <= (last?.number ?? 0n);
    if (isSame && !isOver && !isAnother) {
      // Where a member is asked is between it and the gateway, so nobody has to sign again.
      save(join(dir, FILE), { ...open, council: { threshold: wanted, members } });
      return { text: told(open.proposal, present), line: toLine(open.proposal), ...missing(open, present) };
    }
    if (from && !isOver && !instead) throw new Error("The hub has announced another change already. Go on with gather and finish, or add --instead to begin again: then everybody has to agree again, and the day starts over. With --instead alone the council stays as it is, and the announced change is cancelled");
  }
  // The hub takes the present ones as the word to cancel what was announced.
  if (isAsNow({ signers, threshold: wanted }, present) && (!instead || last?.from == null)) throw new Error("The council is like that already. To change only where a member is asked, stop the gateway and change its url in session.json");
  const names = Object.fromEntries([...members, ...now].flatMap(({ key }) => {
    const { name, by } = lastWord(dir, key)?.report ?? {};
    return name || by ? [[key, [name, by].filter(Boolean).join(", ")]] : [];
  }));
  const proposal: Proposal = {
    hub: id, passphrase: net.passphrase, operator, number: String((last?.number ?? 0n) + 1n), threshold: wanted,
    signers, names,
  };
  const sign = (step: Step) => Buffer.from(own.sign(messageOf(proposal, hub, step))).toString("base64");
  const change: Change = { proposal, council: { threshold: wanted, members }, approvals: [{ key: own.publicKey(), change: sign("change"), accept: sign("accept") }] };
  save(join(dir, FILE), change);
  return { text: told(proposal, present), line: toLine(proposal), ...missing(change, present) };
}

const missing = ({ proposal, approvals }: Change, present: { signers: string[]; threshold: number }) => ({
  /** How many more of the present signers have to agree before it can be announced, and who can. */
  more: Math.max(0, present.threshold - approvals.filter((a) => a.change && present.signers.includes(a.key)).length),
  can: present.signers.filter((key) => !approvals.some((a) => a.key === key && a.change)),
  /** Whose word is missing for the new keys to take over. All of them have to agree. */
  accept: isAsNow(proposal, present) ? [] : proposal.signers.filter((key) => !approvals.some((a) => a.key === key && a.accept)),
});

/** What a member told this session last, and when, with the time at which the gateway wrote that down. */
function lastWord(dir: string, key: string): { report: CouncilReport; at: number; written: number } | undefined {
  const file = join(dir, "members.json");
  if (!existsSync(file)) return;
  const told = (load(file) as Record<string, { said: string; at: number }>)[key];
  return told && { report: JSON.parse(told.said), at: told.at, written: statSync(file).mtimeMs };
}

/** Takes the lines that came back, and announces the change once enough of the present signers agree. */
export async function gather(dir: string, net: StellarNetwork, lines: string[], keyFile = join(dir, "keys.json")) {
  const change = openChange(dir);
  const { proposal } = change;
  const { operator } = proposal;
  const reader = openHub(net, proposal.hub);
  const present = await presentOn(reader, operator);
  for (const line of lines) {
    const approval = fromLine<Approval>(line);
    if (!approval.change && !approval.accept) throw new Error(`The line from ${approval.key} has no signature in it`);
    for (const step of ["change", "accept"] as const) {
      if (approval[step] && !(await isSigned(messageOf(proposal, reader, step), Buffer.from(approval[step], "base64"), raw(approval.key)))) {
        throw new Error(`The line from ${approval.key} is for something else than what is proposed now`);
      }
    }
    const before = change.approvals.find(({ key }) => key === approval.key);
    change.approvals = [...change.approvals.filter((one) => one !== before), { ...before, ...approval }];
  }
  save(join(dir, FILE), change);
  if (!change.from) {
    const last = (await reader.signer_change({ operator })).result ?? undefined;
    if (last && isNumbered(proposal, last) && !isIt(proposal, last)) {
      throw new Error(`The hub has announced another change than the one proposed here. To go on with that one, put the ${FILE} it was announced with into ${dir}. Or begin again with propose --instead, and the day starts over`);
    }
    // It was announced, and we were stopped before that was written down.
    if (last && isNumbered(proposal, last)) change.from = last.from ?? undefined;
    else if (!missing(change, present).more) {
      // Better now than after a day of waiting.
      for (const key of proposal.signers.filter((key) => !present.signers.includes(key))) {
        const { state, why } = lastWord(dir, key)?.report ?? {};
        if (state === "stuck" || state === "stopped") throw new Error(`${key} can't join, as it signs nothing new: ${why}`);
      }
      const signatures = inOrder(change.approvals, present.signers, "change").slice(0, present.threshold);
      const { owner } = (await reader.operator({ operator })).result.unwrap();
      const key = existsSync(keyFile) ? secret(load(keyFile).owner) : undefined;
      if (key?.publicKey() !== owner) {
        throw new Error(`Enough have agreed, and that is saved. Only the operator's owner can announce it, ${owner}, whose key isn't in ${keyFile}. Name its file with --key. If that is on another machine, copy ${join(dir, FILE)} to an empty folder there, run gather --dir <that folder> --key <its file>, and then gather once more here`);
      }
      const signed = await asOwner(net, proposal.hub, key);
      change.from = await signed.send(signed.hub.change_signers({ operator, signers: proposal.signers.map(raw), threshold: proposal.threshold, signatures }));
    }
    if (change.from && isAsNow(proposal, present)) {
      rmSync(join(dir, FILE));
      return { from: undefined, latest: 0, more: 0, can: [], accept: [], isCancelled: true };
    }
    save(join(dir, FILE), change);
  }
  const { sequence: latest } = await openRpc(net).getLatestLedger();
  return { from: change.from, latest, ...missing(change, present), isCancelled: false };
}

/** Neither of the gateway's own accounts may send it, or the gateway takes that for another copy of itself. */
async function asStranger(net: StellarNetwork, id: string) {
  const sender = Keypair.random();
  await friendbot(net, sender.publicKey());
  return openHub(net, id, sender);
}

function inOrder(approvals: Approval[], signers: string[], step: Step) {
  return signers.flatMap((key, signer) => {
    const signature = approvals.find((a) => a.key === key)?.[step];
    return signature ? [{ signer, signature: Buffer.from(signature, "base64") }] : [];
  });
}

/** Puts the new keys in place, on the hub and in session.json. The gateway has to be stopped, as it would go on with the old ones.
 * Stopped halfway, the same command goes on from there. */
export async function finish(dir: string, net: StellarNetwork, anyway = false) {
  const letGo = holdFolder(dir);
  try {
    const change = openChange(dir);
    const { proposal, council, approvals } = change;
    const { operator, signers, threshold } = proposal;
    const hub = openHub(net, proposal.hub);
    const present = await presentOn(hub, operator);
    const session = saved(dir);
    if (present.signers.join() !== signers.join() || present.threshold !== threshold) {
      const { accept } = missing(change, present);
      if (accept.length) throw new Error(`These have not agreed yet: ${accept.join(", ")}`);
      const { sequence } = await openRpc(net).getLatestLedger();
      if (!change.from) throw new Error("The hub hasn't heard of the change yet. Begin with propose, and bring the answers with gather");
      if (sequence < change.from) throw new Error(`The new keys can take over from ledger ${change.from}. It's ${sequence} now, and a ledger takes about five seconds`);
      for (const { key } of council.members.filter((m) => !present.signers.includes(m.key))) {
        const { report, at = 0, written = 0 } = lastWord(dir, key) ?? {};
        if (!anyway && report?.from) throw new Error(`${key} began with the state of block ${report.from}, so it can't sign results. Have it begin with the first block, or add --anyway`);
        // The gateway wrote that down as it stopped.
        const silent = Math.round((written - at) / 1000);
        if (!anyway && !(report && silent < 60 && isAtWork({ ...report, signs: true }, Number(session.progress.block), session))) {
          throw new Error(`${key} is not ready: it was ${report ? `${report.state} at block ${report.block} of ${session.progress.block}${report.why ? ` (${report.why})` : ""}, last heard ${silent} seconds before the gateway stopped` : "never heard here"}. Start the gateway again and wait, or add --anyway`);
        }
      }
      (await (await (await asStranger(net, proposal.hub)).accept_signers({ operator, signatures: inOrder(approvals, signers, "accept") })).signAndSend()).result.unwrap();
    }
    if (council.members.length) session.council = council;
    else delete session.council;
    save(join(dir, "session.json"), session);
    rmSync(join(dir, FILE));
  } finally {
    letGo();
  }
}
