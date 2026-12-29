import type { Status } from "@flyby/sdk";

/** They go one a ledger, so a minute or two is only a queue. */
const SLOW_S = 300;
/** Refused for a reason that is not known, so many are hardly each account's own fault. */
const MANY = 10;

/** What the status page says of cash-outs, and whether that is good. `null` is neither. */
export function cashOutsNow(cashOuts: Status["cashOuts"], link?: Status["link"]): [good: boolean | null, text: string] {
  const { waiting, seconds, held, failed, noTrustline = 0, tooLittle = 0, fullOrFrozen = 0 } = cashOuts;
  const wait = `${waiting.toLocaleString("en")} waiting`, again = refusedText(cashOuts);
  if (held) return [false, `Paused, as the hub's books have less than the session owes. ${wait}${again}`];
  const odd = failed - noTrustline - tooLittle - fullOrFrozen;
  const good = seconds >= SLOW_S || odd >= MANY ? false : odd > 0 || link?.index ? null : true;
  return [good, waiting ? `${wait}, the first for ${seconds} s${again}` : again.slice(2) || (link?.index ? "It can't tell of new ones" : "None waiting")];
}

/** What it says of the link to Stellar. */
export function linkNow({ waiting, seconds, refused, heard, reset, index }: NonNullable<Status["link"]>): [good: boolean, text: string] {
  // One app's fault, which holds up nobody else.
  const own = refused ? `. ${refused === 1 ? "1 record is" : `${refused.toLocaleString("en")} records are`} refused by their own app` : "";
  if (reset) return [false, "Stellar's network has begun again, and this session's hub is gone with all in it"];
  if (heard >= SLOW_S) return [false, `Nothing heard from Stellar for ${heard} s`];
  if (index) return [false, `The session is ${index} s behind in reading its own events, so new commits and cash-outs wait`];
  if (seconds >= SLOW_S) return [false, `${waiting.toLocaleString("en")} commits waiting, and none has landed for ${seconds} s`];
  return [true, waiting ? `On its way: ${waiting.toLocaleString("en")}${own}` : `All saved${own}`];
}

/** What the status page says of cash-outs that Stellar refused. An older gateway does not know why. */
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
