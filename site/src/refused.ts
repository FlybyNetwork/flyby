import type { Status } from "@flyby/sdk";

/** They go one a ledger, so a minute or two is only a queue. */
export const SLOW_S = 300;
/** Refused for a reason that is not known, so many are hardly each account's own fault. */
const MANY = 10;

/** What the status page says of cash-outs, and whether that is good. `null` is neither. */
export function cashOutsNow(cashOuts: Status["cashOuts"]): [good: boolean | null, text: string] {
  const { waiting, seconds, held, failed, noTrustline = 0, tooLittle = 0, closed = {} } = cashOuts;
  const wait = `${waiting.toLocaleString("en")} waiting`, again = refusedText(cashOuts);
  if (held) return [false, `Paused, as the hub's books have less than the session owes. ${wait}${again}`];
  const shut = (why: "paused" | "limit") => Object.values(closed).filter((c) => c.why === why).map((c) => c.seconds);
  const goOn = (all: number[]) => `They go on by themselves ${inAbout(Math.max(...all))}. ${wait}${again}`;
  if (shut("paused").length) return [false, `Paused by the operator. ${goOn(shut("paused"))}`];
  if (shut("limit").length) return [null, `The operator's limit for today is reached. ${goOn(shut("limit"))}`];
  const odd = failed - noTrustline - tooLittle;
  const good = seconds >= SLOW_S || odd >= MANY ? false : odd > 0 ? null : true;
  return [good, waiting ? `${wait}, the first for ${seconds} s${again}` : again.slice(2) || "None waiting"];
}

function inAbout(seconds: number) {
  const hours = Math.round(seconds / 3600);
  return hours < 1 ? "within the hour" : `in about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** What the status page says of records whose own app refuses them, or whose changes break a rule that it has on Stellar. */
export function recordsRefused({ refused, againstRules = 0 }: NonNullable<Status["link"]>) {
  const records = (n: number) => (n === 1 ? "1 record" : `${n.toLocaleString("en")} records`);
  const other = refused - againstRules;
  return [
    other > 0 && `${records(other)} ${other === 1 ? "is" : "are"} refused by their own app`,
    againstRules && `The session's changes to ${records(againstRules)} break a rule of their app, so Stellar keeps the last good state`,
  ].filter(Boolean).map((text) => `. ${text}`).join("");
}

/** What the status page says of cash-outs that Stellar refused. An older gateway does not know why. */
export function refusedText({ failed, noTrustline = 0, tooLittle = 0 }: Status["cashOuts"]) {
  if (!failed) return "";
  const count = (n: number) => n.toLocaleString("en");
  const to = (n: number) => `${count(n)} to ${n === 1 ? "an account" : "accounts"}`;
  const other = failed - noTrustline - tooLittle;
  const why = [
    noTrustline && `${to(noTrustline)} that can't receive the token yet`,
    tooLittle && `${to(tooLittle)} that ${tooLittle === 1 ? "doesn't" : "don't"} exist yet, which takes 1 XLM or more`,
    other < failed && other > 0 && `${count(other)} for a reason we don't know yet`,
  ].filter(Boolean);
  return `. ${count(failed)} refused by Stellar and tried again${why.length ? `: ${why.join(", ")}` : ""}`;
}
