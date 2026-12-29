import type { Status } from "@flyby/sdk";

/** They go one a ledger, so a minute or two is only a queue. */
export const SLOW_S = 300;
/** Refused for a reason that is not known, so many are hardly each account's own fault. */
const MANY = 10;

/** What the status page says of cash-outs, and whether that is good. `null` is neither. */
export function cashOutsNow(cashOuts: Status["cashOuts"]): [good: boolean | null, text: string] {
  const { waiting, seconds, held, failed, noTrustline = 0, tooLittle = 0, fullOrFrozen = 0 } = cashOuts;
  const wait = `${waiting.toLocaleString("en")} waiting`, again = refusedText(cashOuts);
  if (held) return [false, `Paused, as the hub's books have less than the session owes. ${wait}${again}`];
  const odd = failed - noTrustline - tooLittle - fullOrFrozen;
  const good = seconds >= SLOW_S || odd >= MANY ? false : odd > 0 ? null : true;
  return [good, waiting ? `${wait}, the first for ${seconds} s${again}` : again.slice(2) || "None waiting"];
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
