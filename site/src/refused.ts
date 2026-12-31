import type { Status } from "@flyby/sdk";

/** They go one a ledger, so a minute or two is only a queue. */
const SLOW_S = 300;
/** Refused for a reason that is not known, so many are hardly each account's own fault. */
const MANY = 10;

/** What the status page says of withdrawals, and whether that is good. `null` is neither. */
export function cashOutsNow(cashOuts: Status["cashOuts"], link?: Status["link"]): [good: boolean | null, text: string] {
  const { waiting, seconds, held, uncounted, failed, noTrustline = 0, tooLittle = 0, fullOrFrozen = 0, spaced = 0, closed = {} } = cashOuts;
  const turns = spaced && `${spaced.toLocaleString("en")}${waiting ? " more" : ""} ${spaced === 1 ? "waits for up to a day, as its owner has" : "wait for up to a day, as their owners have"} had today's share`;
  const wait = `${waiting.toLocaleString("en")} waiting`, again = `${turns ? `. ${turns}` : ""}${refusedText(cashOuts)}`;
  if (held) return [false, `Paused, as the hub's books have less than the session owes. ${wait}${again}`];
  if (uncounted) return [seconds >= SLOW_S ? false : null, `Waiting for the first count of the hub's books. ${wait}${again}`];
  const shut = (why: "paused" | "limit") => Object.values(closed).filter((c) => c.why === why).map((c) => c.seconds);
  const goOn = (all: number[]) => `They go on by themselves ${inAbout(Math.max(...all))}. ${wait}${again}`;
  if (shut("paused").length) return [false, `Paused by the operator. ${goOn(shut("paused"))}`];
  if (shut("limit").length) return [null, `The operator's limit for today is reached. ${goOn(shut("limit"))}`];
  const odd = failed - noTrustline - tooLittle - fullOrFrozen;
  const isBlind = !!link?.index || (link?.read ?? 0) >= SLOW_S;
  const good = seconds >= SLOW_S || odd >= MANY ? false : odd > 0 || isBlind || spaced ? null : true;
  return [good, waiting ? `${wait}, the first for ${seconds} s${again}` : again.slice(2) || (isBlind ? "It can't tell of new ones" : "None waiting")];
}

/** What it says of the link to Stellar. */
export function linkNow(link: NonNullable<Status["link"]>): [good: boolean | null, text: string] {
  const { waiting, seconds, longest = 0, over = 0, heard, read = 0, reset, index, results } = link;
  // One app's fault, which holds up nobody else.
  const own = recordsRefused(link);
  if (reset) return [false, "Stellar's network has begun again, and this session's hub is gone with all in it"];
  if (heard >= SLOW_S) return [false, `Nothing heard from Stellar for ${heard} s`];
  if (index) return [false, `The session is ${index} s behind in reading its own events, so new commits and withdrawals wait`];
  if (read >= SLOW_S) return [false, `The session hasn't read its own events for ${read} s, so new commits and withdrawals wait`];
  if (seconds >= SLOW_S) return [false, `${waiting.toLocaleString("en")} commits waiting, and none has landed for ${seconds} s`];
  if ((results?.failing ?? 0) >= SLOW_S) return [false, `The session's results haven't reached Stellar for ${results!.failing} s`];
  const isLate = longest >= SLOW_S;
  const text = [
    waiting && `On its way: ${waiting.toLocaleString("en")}`,
    isLate && `One app has waited ${longest} s, while others go on`,
    over && `The commits of ${over === 1 ? "1 app" : `${over.toLocaleString("en")} apps`} wait for up to a day, as ${over === 1 ? "it has" : "they have"} cost today's share of fees`,
    results?.putOff && `The next results are posted ${inAbout(results.putOff)}, as the last ones cost much`,
  ].filter(Boolean).join(". ");
  return [isLate || over || results?.putOff ? null : true, (text || (own ? "All else is saved" : "All saved")) + own];
}

function inAbout(seconds: number) {
  const hours = Math.round(seconds / 3600);
  return hours < 1 ? "within the hour" : `in about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** What the status page says of records that are held back, or whose changes break a rule that their app has on Stellar. The gateway doesn't
 * say why it holds one back. */
export function recordsRefused({ refused, againstRules = 0 }: NonNullable<Status["link"]>) {
  const records = (n: number) => (n === 1 ? "1 record" : `${n.toLocaleString("en")} records`);
  const other = refused - againstRules;
  return [
    other > 0 && `${records(other)} ${other === 1 ? "isn't saved now: its app refuses it, or its commit is" : "aren't saved now: their app refuses them, or their commits are"} over a limit for fees or size`,
    againstRules && `The session's changes to ${records(againstRules)} break a rule of their app, so Stellar keeps the last good state`,
  ].filter(Boolean).map((text) => `. ${text}`).join("");
}

/** What the status page says of withdrawals that Stellar refused. An older gateway does not know why. */
export function refusedText({ failed, noTrustline = 0, tooLittle = 0, fullOrFrozen = 0 }: Status["cashOuts"]) {
  if (!failed) return "";
  const count = (n: number) => n.toLocaleString("en");
  const to = (n: number) => `${count(n)} to ${n === 1 ? "an account" : "accounts"}`;
  const other = failed - noTrustline - tooLittle - fullOrFrozen;
  const why = [
    noTrustline && `${to(noTrustline)} that can't receive the token yet`,
    tooLittle && `${to(tooLittle)} that ${tooLittle === 1 ? "doesn't" : "don't"} exist yet, which takes 1 XLM or more`,
    fullOrFrozen && `${to(fullOrFrozen)} that ${fullOrFrozen === 1 ? "takes" : "take"} no more of the token, being full or frozen`,
    other < failed && other > 0 && `${count(other)} for a reason we don't know yet`,
  ].filter(Boolean);
  return `. ${count(failed)} refused by Stellar and tried again${why.length ? `: ${why.join(", ")}` : ""}`;
}
